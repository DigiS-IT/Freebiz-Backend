import { Request, Response, NextFunction } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  AppError,
  appDateKey,
  appTodayUtcDate,
  calculateDistance,
  formatDistance,
  getDiscountTier,
  normalizeSecondaryContact,
  normalizeServiceName,
  paginate,
} from "../utils/helpers";
import { AuthRequest } from "../middlewares/auth.middleware";
import { findNearbyServices } from "../utils/geo";
import { getSlotCapacityForDate } from "../utils/slot-schedule";
import { submitRequest } from "./service-approval.controller";
import {
  buildActivePublicServiceConditions,
  buildActivePublicServiceWhere,
} from "../constants/service-categories";

function extractProviderCategories(serviceProvider: any): string[] {
  const seen = new Set<string>();
  const names: string[] = [];

  if (Array.isArray(serviceProvider?.serviceCategories)) {
    const sorted = [...serviceProvider.serviceCategories].sort(
      (a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    );
    for (const cat of sorted) {
      const name = typeof cat?.name === "string" ? cat.name.trim() : "";
      if (name && !seen.has(name.toLowerCase())) {
        seen.add(name.toLowerCase());
        names.push(name);
      }
    }
  }

  const primaryName =
    typeof serviceProvider?.serviceCategory?.name === "string"
      ? serviceProvider.serviceCategory.name.trim()
      : "";
  if (primaryName && !seen.has(primaryName.toLowerCase())) {
    names.push(primaryName);
  }

  return names;
}

function toOptionalFloat(val: unknown): number | undefined {
  if (val === undefined || val === null || val === "") return undefined;
  const parsed = parseFloat(String(val));
  return Number.isNaN(parsed) ? undefined : parsed;
}

function toNullableFloat(val: unknown): number | null {
  if (val === undefined || val === null || val === "") return null;
  const parsed = parseFloat(String(val));
  return Number.isNaN(parsed) ? null : parsed;
}

// ============================================
// GET SERVICES FOR CUSTOMER (With Location)
// ============================================

export const getServices = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const {
      serviceType,
      category,
      minDiscount,
      maxDiscount,
      maxDistance,
      city,
      latitude,
      longitude,
      search,
      page = "1",
      limit = "20",
    } = req.query;

    // Normalize values coming from mobile clients. Older app versions may send
    // lowercase service types or use "DEAL" for discounted services.
    const requestedType = String(serviceType ?? "").trim().toUpperCase();
    const normalizedType =
      requestedType === "DEAL" || requestedType === "DISCOUNT"
        ? "DISCOUNTED"
        : requestedType;

    // Build where clause. Keep each group in AND so adding search/city filters
    // cannot replace the availability/date conditions above it.
    const now = new Date();
    const todayKey = appDateKey(now);
    const todayDate = appTodayUtcDate(now);

    const where: Prisma.ServiceWhereInput = {};
    const excludedProviderId = (
      req as Request & { excludeServiceProviderId?: string }
    ).excludeServiceProviderId;
    if (excludedProviderId) {
      where.serviceProviderId = { not: excludedProviderId };
    }

    // Filter out expired/inactive services, expired slots, and expired subscriptions
    const andFilters: Prisma.ServiceWhereInput[] =
      buildActivePublicServiceConditions(todayDate);

    // Filter by service type
    if (normalizedType === "FREE") {
      where.serviceType = "FREE";
    } else if (normalizedType === "DISCOUNTED") {
      where.serviceType = "DISCOUNTED";

      // Filter by discount percentage range
      if (minDiscount !== undefined || maxDiscount !== undefined) {
        where.discountPercentage = {};
        if (minDiscount !== undefined) {
          where.discountPercentage.gte = parseFloat(minDiscount as string);
        }
        if (maxDiscount !== undefined) {
          where.discountPercentage.lte = parseFloat(maxDiscount as string);
        }
      }
    }

    // Filter by city
    // Radius search is based on coordinates and may legitimately include a
    // nearby provider whose city label differs. Use city only for city-only
    // discovery requests (where the customer has no coordinates).
    const hasCoordinates = latitude !== undefined && longitude !== undefined;
    if (city && !hasCoordinates) {
      const selectedCity = String(city).trim();
      if (selectedCity) {
        const normalizedCity = selectedCity.toLowerCase();
        const cityNames =
          normalizedCity === "bangalore" || normalizedCity === "bengaluru"
            ? [
                "Bengaluru",
                "Bangalore",
                "Bangalore (Bengaluru)",
                "Bengaluru (Bangalore)",
              ]
            : [selectedCity];
        andFilters.push({
          OR: cityNames.map((name) => ({
            city: { contains: name, mode: "insensitive" as const },
          })),
        });
      }
    }

    // Filter by service category (matches multi-category relation or primary category)
    if (category && String(category).trim() && String(category).trim().toUpperCase() !== "ALL") {
      const categoryTerm = String(category).trim();
      andFilters.push({
        serviceProvider: {
          OR: [
            {
              serviceCategories: {
                some: {
                  isActive: true,
                  name: { equals: categoryTerm, mode: "insensitive" },
                },
              },
            },
            {
              serviceCategory: {
                isActive: true,
                name: { equals: categoryTerm, mode: "insensitive" },
              },
            },
          ],
        },
      });
    }

    // Search by SP name or location
    if (search && String(search).trim()) {
      const searchTerm = String(search).trim();
      andFilters.push({
        OR: [
        {
          serviceProvider: {
              businessName: { contains: searchTerm, mode: "insensitive" },
          },
        },
          { address: { contains: searchTerm, mode: "insensitive" } },
          { city: { contains: searchTerm, mode: "insensitive" } },
        ],
      });
    }

    where.AND = andFilters;

    let serviceIds: string[] | null = null;
    let distanceMap: Record<
      string,
      { distance: number; distanceText: string }
    > = {};

    if (hasCoordinates) {
      const userLat = Number(latitude);
      const userLng = Number(longitude);
      if (
        !Number.isFinite(userLat) ||
        !Number.isFinite(userLng) ||
        userLat < -90 ||
        userLat > 90 ||
        userLng < -180 ||
        userLng > 180
      ) {
        throw new AppError(
          "A valid latitude and longitude are required for nearby services",
          400,
        );
      }

      const requestedDistance =
        maxDistance === undefined ? 5000 : Number(maxDistance);
      if (!Number.isFinite(requestedDistance) || requestedDistance <= 0) {
        throw new AppError(
          "maxDistance must be a positive number of meters",
          400,
        );
      }
      const maxDistMeters = Math.min(requestedDistance, 5000);
      const nearby = await findNearbyServices(
        userLat,
        userLng,
        maxDistMeters,
        excludedProviderId,
      );

      serviceIds = nearby.services.map((service) => service.id);
      nearby.services.forEach((service) => {
        const distanceKm = Number(service.distance) / 1000;
        distanceMap[service.id] = {
          distance: distanceKm,
          distanceText:
            distanceKm < 0.05
              ? "At your location"
              : distanceKm < 1
                ? `${Math.round(distanceKm * 1000)} m`
                : `${distanceKm.toFixed(1)} km`,
        };
      });
      // An empty nearby result must stay empty; never broaden it to city-wide.
      where.id = { in: serviceIds };
    }

    const { skip, take } = paginate(
      parseInt(page as string),
      parseInt(limit as string),
    );

    // Get services with slot info
    const todayStartUtc = todayDate;
    const services = await prisma.service.findMany({
      where,
      include: {
        serviceProvider: {
          select: {
            businessName: true,
            isDisabled: true,
            serviceCategory: {
              select: { id: true, name: true, sortOrder: true },
            },
            serviceCategories: {
              where: { isActive: true },
              orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
              select: { id: true, name: true, sortOrder: true },
            },
            subscriptions: {
              where: {
                status: "ACTIVE",
                startDate: { lte: todayDate },
                endDate: { gte: todayDate },
              },
              orderBy: { endDate: "desc" },
              take: 1,
              select: { startDate: true, endDate: true },
            },
          },
        },
        media: {
          orderBy: { order: "asc" },
          select: { id: true, mediaUrl: true, mediaType: true, order: true },
        },
        subServices: {
          where: {
            AND: buildActivePublicServiceConditions(todayDate),
          },
          include: {
            media: {
              orderBy: { order: "asc" },
              select: {
                id: true,
                mediaUrl: true,
                mediaType: true,
                order: true,
              },
            },
            slots: {
              where: {
                isActive: true,
                isDeleted: false,
                startDate: { lte: todayStartUtc },
                endDate: { gte: todayStartUtc },
              },
              select: {
                startDate: true,
                endDate: true,
                dailyCount: true,
              },
            },
          },
        },
        slots: {
          where: {
            isActive: true,
            isDeleted: false,
            startDate: { lte: todayStartUtc },
            endDate: { gte: todayStartUtc },
          },
          select: {
            startDate: true,
            endDate: true,
            dailyCount: true,
            perPersonMaxRegistration: true,
            _count: {
              select: {
                bookings: {
                  where: {
                    bookingDate: { gte: todayStartUtc },
                    status: { not: "CANCELLED" },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take,
    });

    // Filter out disabled SPs and calculate distances
    let filteredServices = services
      .filter((s: any) => !s.serviceProvider.isDisabled)
      .map((s: any) => {
        let distance = null;
        let distanceText = null;

        if (distanceMap[s.id]) {
          distance = distanceMap[s.id].distance;
          distanceText = distanceMap[s.id].distanceText;
        } else if (hasCoordinates) {
          distance = calculateDistance(
            parseFloat(latitude as string),
            parseFloat(longitude as string),
            s.latitude,
            s.longitude,
          );
          // The PostGIS ID filter above is authoritative; this value is display-only.
          distanceText =
            distance < 0.05 ? "At your location" : formatDistance(distance);
        } else {
          distanceText = s.city || "Nearby";
        }

        // Calculate available slots for today
        const todaySlot = s.slots.find(
          (slot: any) =>
            todayKey >= slot.startDate.toISOString().split("T")[0] &&
            todayKey <= slot.endDate.toISOString().split("T")[0],
        );

        const bookedToday = todaySlot?._count.bookings || 0;
        const dailyCount = todaySlot?.dailyCount || 0;
        const availableToday = Math.max(0, dailyCount - bookedToday);
        const activeSub = s.serviceProvider.subscriptions?.[0] || null;
        const slotDates = s.slots.map((slot: any) => ({
          startDate: slot.startDate,
          endDate: slot.endDate,
          dailyCount: slot.dailyCount,
        }));

        return {
          id: s.id,
          businessName: s.serviceProvider.businessName,
          serviceCategories: extractProviderCategories(s.serviceProvider),
          serviceCategory: extractProviderCategories(s.serviceProvider)[0] || null,
          serviceType: s.serviceType,
          serviceName: s.serviceName || null,
          serviceDetail: s.serviceDetail,
          contactNumber: s.contactNumber,
          secondaryContact: s.secondaryContact || null,
          address: s.address,
          city: s.city,
          latitude: s.latitude,
          longitude: s.longitude,
          specialInstructions: s.specialInstructions,
          termsAndConditions: s.termsAndConditions,
          startDate: s.startDate,
          endDate: s.endDate,
          ...(activeSub && {
            providerStartDate: activeSub.startDate,
            providerEndDate: activeSub.endDate,
          }),
          // Discount info
          actualPrice: s.actualPrice,
          discountedPrice: s.discountedPrice,
          discountPercentage: s.discountPercentage,
          discountTier: s.discountPercentage
            ? getDiscountTier(s.discountPercentage)
            : null,
          // Media
          thumbnailUrl: s.media[0]?.mediaUrl || null,
          media: s.media || [],
          images: (s.media || []).map((m: any) => m.mediaUrl).filter(Boolean),
          // Distance
          distance,
          distanceText,
          // Availability (default to available when no slots are configured yet)
          hasActiveSlot: true,
          availableToday: s.slots.length > 0 ? availableToday : 50,
          perPersonMaxRegistration:
            (s.slots[0] as any)?.perPersonMaxRegistration ?? 1,
          slotDates,
          // Sub-services (free services linked under discount service)
          subServices: s.subServices
            ? s.subServices.map((sub: any) => ({
                id: sub.id,
                serviceType: sub.serviceType,
                serviceName: sub.serviceName || null,
                serviceDetail: sub.serviceDetail,
                contactNumber: sub.contactNumber,
                secondaryContact: sub.secondaryContact || null,
                address: sub.address,
                city: sub.city,
                latitude: sub.latitude,
                longitude: sub.longitude,
                specialInstructions: sub.specialInstructions,
                termsAndConditions: sub.termsAndConditions,
                startDate: sub.startDate,
                endDate: sub.endDate,
                ...(activeSub && {
                  providerStartDate: activeSub.startDate,
                  providerEndDate: activeSub.endDate,
                }),
                hasActiveSlot: true,
                slotDates:
                  sub.slots && sub.slots.length > 0
                    ? sub.slots.map((slot: any) => ({
                        startDate: slot.startDate,
                        endDate: slot.endDate,
                        dailyCount: slot.dailyCount,
                      }))
                    : slotDates,
                isActive: sub.isActive,
                thumbnailUrl: sub.media?.[0]?.mediaUrl || null,
                media: sub.media || [],
                images: (sub.media || [])
                  .map((m: any) => m.mediaUrl)
                  .filter(Boolean),
              }))
            : [],
        };
      })
      .filter((s: any) => s !== null);

    // Sort by distance if coordinates provided
    if (hasCoordinates) {
      filteredServices.sort(
        (a: any, b: any) => (a.distance || Infinity) - (b.distance || Infinity),
      );
    }

    const total = await prisma.service.count({ where });

    res.status(200).json({
      success: true,
      data: {
        serverTime: now.toISOString(),
        services: filteredServices,
        pagination: {
          page: parseInt(page as string),
          limit: take,
          total,
          pages: Math.ceil(total / take),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/** List active services from other providers near this provider's registered location. */
export const getNearbyServicesForProvider = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const serviceProviderId = req.user?.serviceProviderId;
    if (!serviceProviderId) {
      throw new AppError("Service provider profile not found", 404);
    }

    const profile = await prisma.serviceProviderProfile.findUnique({
      where: { id: serviceProviderId },
      select: { latitude: true, longitude: true, isDisabled: true },
    });
    if (!profile || profile.isDisabled) {
      throw new AppError("Service provider profile is unavailable", 403);
    }
    if (profile.latitude == null || profile.longitude == null) {
      throw new AppError(
        "Add your business location to see nearby services",
        400,
      );
    }

    req.query = {
      ...req.query,
      latitude: String(profile.latitude),
      longitude: String(profile.longitude),
      maxDistance: "5000",
      page: "1",
      limit: "100",
    };
    (
      req as AuthRequest & { excludeServiceProviderId?: string }
    ).excludeServiceProviderId = serviceProviderId;
    return getServices(req, res, next);
  } catch (error) {
    next(error);
  }
};

// ============================================
// GET SERVICE DETAIL FOR BOOKING
// ============================================

export const getServiceById = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const now = new Date();
    const today = appDateKey(now);
    const todayStartUtc = appTodayUtcDate(now);

    const service = await prisma.service.findUnique({
      where: { id },
      include: {
        serviceProvider: {
          select: {
            id: true,
            businessName: true,
            isDisabled: true,
            serviceCategory: {
              select: { id: true, name: true, sortOrder: true },
            },
            serviceCategories: {
              where: { isActive: true },
              orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
              select: { id: true, name: true, sortOrder: true },
            },
            subscriptions: {
              select: { status: true, startDate: true, endDate: true },
            },
          },
        },
        _count: {
          select: {
            slots: { where: { isDeleted: false } },
          },
        },
        media: {
          orderBy: { order: "asc" },
        },
        slots: {
          where: {
            isActive: true,
            isDeleted: false,
            endDate: { gte: todayStartUtc },
          },
          orderBy: { startDate: "asc" },
        },
        subServices: {
          where: {
            AND: buildActivePublicServiceConditions(todayStartUtc),
          },
          include: {
            media: {
              where: { mediaType: "PHOTO" },
              orderBy: { order: "asc" },
              select: {
                id: true,
                mediaUrl: true,
                mediaType: true,
                order: true,
              },
            },
          },
        },
      },
    });

    if (!service || !service.isActive || service.isDeleted) {
      throw new AppError(
        "This service is no longer valid. Please select another service.",
        404,
      );
    }

    if (service.serviceProvider.isDisabled) {
      throw new AppError("This service is currently unavailable", 400);
    }

    const subs = service.serviceProvider.subscriptions || [];
    const hasActiveSub =
      subs.length === 0 ||
      subs.some(
        (sub) =>
          sub.status === "ACTIVE" &&
          sub.startDate <= todayStartUtc &&
          sub.endDate >= todayStartUtc,
      );
    const isServiceOutsideDates =
      (service.startDate != null && service.startDate > todayStartUtc) ||
      (service.endDate != null && service.endDate < todayStartUtc);
    const hasOnlyExpiredSlots =
      (service as any)._count?.slots > 0 && service.slots.length === 0;

    if (!hasActiveSub || isServiceOutsideDates || hasOnlyExpiredSlots) {
      throw new AppError(
        "This service is no longer valid. Please select another service.",
        404,
      );
    }

    // Build available dates map
    const availableDates: Record<string, number> = {};
    const availableTimeSlots: Record<string, { startTime: string; endTime: string; availableCount: number }[]> = {};
    if (service.slots.length > 0) {
      const nextDate = new Date(`${today}T00:00:00.000Z`);
      for (let day = 0; day < 90; day++) {
        const date = nextDate.toISOString().slice(0, 10);
        availableDates[date] = 0;
        nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      }
    }

    for (const slot of service.slots) {
      const slotAny = slot as any;
      const start = new Date(slot.startDate);
      const end = new Date(slot.endDate);
      const todayUtc = Date.parse(`${today}T00:00:00.000Z`);
      const current = new Date(Math.max(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()),
        todayUtc,
      ));
      const slotEndUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
      const endUtc = Math.min(slotEndUtc, todayUtc + 89 * 86_400_000);
      const bookedRows = await (prisma.booking as any).groupBy({
        by: ['bookingDate', 'bookingTimeStart'],
        where: {
          slotId: slot.id,
          bookingDate: { gte: current, lte: new Date(endUtc) },
          status: { not: 'CANCELLED' },
        },
        _sum: { registrationCount: true },
      });
      const bookedByDate = new Map<string, number>();
      const bookedByTime = new Map<string, number>();
      for (const row of (bookedRows as any[])) {
        const date = (row.bookingDate as Date).toISOString().slice(0, 10);
        const reserved = (row._sum?.registrationCount ?? 0) as number;
        bookedByDate.set(date, (bookedByDate.get(date) ?? 0) + reserved);
        const key = `${date}|${row.bookingTimeStart ?? ''}`;
        bookedByTime.set(key, (bookedByTime.get(key) ?? 0) + reserved);
      }

      while (current.getTime() <= endUtc) {
        const dateStr = current.toISOString().split("T")[0];
        const bookedCount = bookedByDate.get(dateStr) ?? 0;
        const capacity = getSlotCapacityForDate(slotAny, current);
        if (Array.isArray(slotAny.timeSlots) && Array.isArray(slotAny.weeklySchedule)) {
          let unassignedBookings = bookedByTime.get(`${dateStr}|`) ?? 0;
          const daySlots = (slotAny.timeSlots as any[])
            .filter((item) => item.weekday === current.getUTCDay())
            .sort((a, b) => a.startTime.localeCompare(b.startTime));
          const options = daySlots.map((item) => {
            const intervalCapacity = Number(item.capacity) || 0;
            const reservedForTime = bookedByTime.get(`${dateStr}|${item.startTime}`) ?? 0;
            const assignedLegacy = Math.min(intervalCapacity, unassignedBookings);
            unassignedBookings -= assignedLegacy;
            return {
              startTime: item.startTime,
              endTime: item.endTime,
              availableCount: Math.max(0, intervalCapacity - reservedForTime - assignedLegacy),
            };
          });
          availableTimeSlots[dateStr] = options;
          availableDates[dateStr] = options.reduce((sum, item) => sum + item.availableCount, 0);
        } else {
          availableDates[dateStr] = Math.max(0, capacity - bookedCount);
        }
        current.setUTCDate(current.getUTCDate() + 1);
      }
    }

    res.status(200).json({
      success: true,
      data: {
        id: service.id,
        businessName: service.serviceProvider.businessName,
        serviceCategories: extractProviderCategories(service.serviceProvider),
        serviceCategory: extractProviderCategories(service.serviceProvider)[0] || null,
        serviceType: service.serviceType,
        serviceName: service.serviceName || null,
        serviceDetail: service.serviceDetail,
        contactNumber: service.contactNumber,
        secondaryContact: service.secondaryContact || null,
        address: service.address,
        city: service.city,
        latitude: service.latitude,
        longitude: service.longitude,
        specialInstructions: service.specialInstructions,
        termsAndConditions: service.termsAndConditions,
        startDate: service.startDate,
        endDate: service.endDate,
        actualPrice: service.actualPrice,
        discountedPrice: service.discountedPrice,
        discountPercentage: service.discountPercentage,
        discountTier: service.discountPercentage
          ? getDiscountTier(service.discountPercentage)
          : null,
        media: service.media,
        images: (service.media || [])
          .map((m: any) => m.mediaUrl)
          .filter(Boolean),
        availableDates,
        availableTimeSlots,
        perPersonMaxRegistration: (service.slots[0] as any)?.perPersonMaxRegistration ?? 1,
        subServices: (service as any).subServices
          ? (service as any).subServices.map((sub: any) => ({
              id: sub.id,
              serviceType: sub.serviceType,
              serviceName: sub.serviceName || null,
              serviceDetail: sub.serviceDetail,
              contactNumber: sub.contactNumber,
              secondaryContact: sub.secondaryContact || null,
              address: sub.address,
              city: sub.city,
              latitude: sub.latitude,
              longitude: sub.longitude,
              startDate: sub.startDate,
              endDate: sub.endDate,
              specialInstructions: sub.specialInstructions,
              termsAndConditions: sub.termsAndConditions,
              thumbnailUrl: sub.media[0]?.mediaUrl || null,
              media: sub.media || [],
              images: (sub.media || [])
                .map((m: any) => m.mediaUrl)
                .filter(Boolean),
            }))
          : [],
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// GET PUBLIC SERVICE CATEGORIES
// ============================================

export const getServiceCategories = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const requestedServiceType =
      typeof req.query.serviceType === "string" ? req.query.serviceType : undefined;
    const activeServiceWhere = buildActivePublicServiceWhere(requestedServiceType);
    const activeProviderFilter: Prisma.ServiceProviderProfileWhereInput = {
      isDisabled: false,
      services: {
        some: activeServiceWhere,
      },
    };

    const categories = await prisma.serviceCategory.findMany({
      where: {
        isActive: true,
        OR: [
          { providers: { some: activeProviderFilter } },
          { multiProviders: { some: activeProviderFilter } },
        ],
      },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        sortOrder: true,
      },
    });

    res.status(200).json({
      success: true,
      data: {
        categories,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// GET HOME SCREEN CATEGORY COUNTS
// ============================================

export const getHomeCategories = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { city } = req.query;

    const where: Prisma.ServiceWhereInput = {
      AND: buildActivePublicServiceConditions(),
    };

    if (city) {
      where.city = String(city);
    }

    const [
      freeCount,
      highDiscount,
      medHighDiscount,
      medLowDiscount,
      lowDiscount,
    ] = await Promise.all([
      prisma.service.count({ where: { ...where, serviceType: "FREE" } }),
      prisma.service.count({
        where: {
          ...where,
          serviceType: "DISCOUNTED",
          discountPercentage: { gt: 90 },
        },
      }),
      prisma.service.count({
        where: {
          ...where,
          serviceType: "DISCOUNTED",
          discountPercentage: { gte: 70, lte: 90 },
        },
      }),
      prisma.service.count({
        where: {
          ...where,
          serviceType: "DISCOUNTED",
          discountPercentage: { gte: 50, lt: 70 },
        },
      }),
      prisma.service.count({
        where: {
          ...where,
          serviceType: "DISCOUNTED",
          discountPercentage: { lt: 50 },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        categories: [
          { key: "FREE", label: "Free Service", count: freeCount },
          { key: ">90%", label: ">90% Discount", count: highDiscount },
          {
            key: "70-90%",
            label: "70% – 90% Discount",
            count: medHighDiscount,
          },
          { key: "50-70%", label: "50% – 70% Discount", count: medLowDiscount },
          { key: "<50%", label: "<50% Discount", count: lowDiscount },
        ],
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// UPLOAD / CREATE / UPDATE SERVICE DETAILS
// ============================================
export const createService = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const role = req.user?.role;
    const isSuperAdmin = role === "SUPER_ADMIN" || role === "superadmin";
    const spId = isSuperAdmin
      ? (req.body.serviceProviderId || req.user?.serviceProviderId)
      : req.user?.serviceProviderId;

    if (!spId) {
      throw new AppError("Service provider profile not found", 400);
    }

    const {
      serviceType,
      serviceName,
      serviceDetail,
      contactNumber,
      secondaryContact,
      address,
      city,
      latitude,
      longitude,
      specialInstructions,
      termsAndConditions,
      actualPrice,
      discountedPrice,
      parentId,
      startDate,
      endDate,
      media,
    } = req.body;

    const normalizedServiceName = normalizeServiceName(serviceName);
    const normalizedSecondaryContact = normalizeSecondaryContact(secondaryContact);

    if (!specialInstructions || !specialInstructions.trim()) {
      throw new AppError("Special instructions are mandatory", 400);
    }
    if (!termsAndConditions || !termsAndConditions.trim()) {
      throw new AppError("Terms and conditions are mandatory", 400);
    }

    const photos = Array.isArray(media)
      ? media.filter((m: any) => m.mediaType === "PHOTO")
      : [];
    if (photos.length < 3) {
      throw new AppError("At least 3 photos are mandatory", 400);
    }

    // Provider submissions remain private until a Super Admin approves them.
    if (!isSuperAdmin) {
      const discountPercentage = serviceType === "DISCOUNTED" && actualPrice && discountedPrice
        ? Math.round(((actualPrice - discountedPrice) / actualPrice) * 100)
        : null;
      return submitRequest(req, null, {
        serviceType,
        serviceName: normalizedServiceName,
        serviceDetail,
        contactNumber,
        secondaryContact: normalizedSecondaryContact,
        address,
        city,
        latitude: Number(latitude),
        longitude: Number(longitude),
        specialInstructions,
        termsAndConditions,
        actualPrice: serviceType === "FREE" ? null : actualPrice,
        discountedPrice: serviceType === "FREE" ? null : discountedPrice,
        discountPercentage,
        parentId,
        startDate,
        endDate,
        media,
      }, res);
    }

    let discountPercentage = null;
    if (serviceType === "DISCOUNTED" && actualPrice && discountedPrice) {
      discountPercentage = Math.round(
        ((actualPrice - discountedPrice) / actualPrice) * 100,
      );
    }

    // Check if a previously deleted service with the same name and type exists for this SP
    const existingDeletedService = await prisma.service.findFirst({
      where: {
        serviceProviderId: spId,
        serviceType,
        serviceDetail: { equals: serviceDetail.trim(), mode: "insensitive" },
        isDeleted: true,
      },
    });

    let service: any;
    if (existingDeletedService) {
      service = await prisma.service.update({
        where: { id: existingDeletedService.id },
        data: {
          serviceName: normalizedServiceName,
          serviceDetail: serviceDetail.trim(),
          contactNumber,
          secondaryContact: normalizedSecondaryContact,
          address,
          city,
          latitude: toOptionalFloat(latitude) ?? 0,
          longitude: toOptionalFloat(longitude) ?? 0,
          specialInstructions: specialInstructions.trim(),
          termsAndConditions: termsAndConditions.trim(),
          actualPrice:
            serviceType === "FREE" ? null : toNullableFloat(actualPrice),
          discountedPrice:
            serviceType === "FREE" ? null : toNullableFloat(discountedPrice),
          discountPercentage,
          parentId: serviceType === "FREE" ? parentId || null : null,
          startDate: startDate ? new Date(startDate) : null,
          endDate: endDate ? new Date(endDate) : null,
          isActive: true,
          isDeleted: false,
          deletedAt: null,
        },
      });

      if (media && Array.isArray(media) && media.length > 0) {
        await prisma.serviceMedia.deleteMany({
          where: { serviceId: existingDeletedService.id },
        });
        await prisma.serviceMedia.createMany({
          data: media.map((item: any, idx: number) => ({
            serviceId: existingDeletedService.id,
            mediaType: item.mediaType === "VIDEO" ? "VIDEO" : "PHOTO",
            mediaUrl: item.mediaUrl,
            thumbnailUrl: item.thumbnailUrl || null,
            order: item.order ?? idx,
          })),
        });
      }
    } else {
      service = await prisma.service.create({
        data: {
          serviceProviderId: spId,
          serviceType,
          serviceName: normalizedServiceName,
          serviceDetail: serviceDetail.trim(),
          contactNumber,
          secondaryContact: normalizedSecondaryContact,
          address,
          city,
          latitude: toOptionalFloat(latitude) ?? 0,
          longitude: toOptionalFloat(longitude) ?? 0,
          specialInstructions: specialInstructions.trim(),
          termsAndConditions: termsAndConditions.trim(),
          actualPrice:
            serviceType === "FREE" ? null : toNullableFloat(actualPrice),
          discountedPrice:
            serviceType === "FREE" ? null : toNullableFloat(discountedPrice),
          discountPercentage,
          parentId: serviceType === "FREE" ? parentId || null : null,
          startDate: startDate ? new Date(startDate) : null,
          endDate: endDate ? new Date(endDate) : null,
          isActive: true,
          isDeleted: false,
          deletedAt: null,
        },
      });

      if (media && Array.isArray(media) && media.length > 0) {
        await prisma.serviceMedia.createMany({
          data: media.map((item: any, idx: number) => ({
            serviceId: service.id,
            mediaType: item.mediaType === "VIDEO" ? "VIDEO" : "PHOTO",
            mediaUrl: item.mediaUrl,
            thumbnailUrl: item.thumbnailUrl || null,
            order: item.order ?? idx,
          })),
        });
      }
    }
    if (serviceType === "DISCOUNTED") {
      const targetSpId = service.serviceProviderId;
      const sp = await prisma.serviceProviderProfile.findUnique({
        where: { id: targetSpId },
        select: { businessName: true },
      });
      if (sp?.businessName === "Super Service Provider") {
        await prisma.service.updateMany({
          where: {
            serviceProviderId: targetSpId,
            serviceType: "FREE",
          },
          data: {
            parentId: service.id,
            isActive: true,
          },
        });
      }
    }

    const newService = await prisma.service.findUnique({
      where: { id: service.id },
      include: { media: true },
    });

    res.status(201).json({
      success: true,
      message: "Service created successfully",
      data: newService,
    });
  } catch (error) {
    next(error);
  }
};

export const updateService = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const role = req.user?.role;
    const isSuperAdmin = role === "SUPER_ADMIN" || role === "superadmin";
    const spId = req.user?.serviceProviderId;

    if (!isSuperAdmin && !spId) {
      throw new AppError("Service provider profile not found", 400);
    }

    const { id } = req.params;
    const {
      serviceType,
      serviceName,
      serviceDetail,
      contactNumber,
      secondaryContact,
      address,
      city,
      latitude,
      longitude,
      specialInstructions,
      termsAndConditions,
      actualPrice,
      discountedPrice,
      parentId,
      startDate,
      endDate,
      media,
    } = req.body;

    // Verify ownership or super admin permissions
    const existingService = await prisma.service.findFirst({
      where: isSuperAdmin
        ? { id, isDeleted: false }
        : { id, serviceProviderId: spId as string, isDeleted: false },
    });

    if (!existingService) {
      throw new AppError("Service not found", 404);
    }

    const nextServiceName = serviceName !== undefined
      ? normalizeServiceName(serviceName)
      : existingService.serviceName;
    const nextSecondaryContact = secondaryContact !== undefined
      ? normalizeSecondaryContact(secondaryContact)
      : existingService.secondaryContact;

    if (!isSuperAdmin) {
      const existingMedia = await prisma.serviceMedia.findMany({ where: { serviceId: id }, orderBy: { order: 'asc' } });
      const nextType = serviceType || existingService.serviceType;
      const nextActual = actualPrice !== undefined ? actualPrice : existingService.actualPrice;
      const nextDiscounted = discountedPrice !== undefined ? discountedPrice : existingService.discountedPrice;
      const discountPercentage = nextType === 'DISCOUNTED' && nextActual && nextDiscounted
        ? Math.round(((Number(nextActual) - Number(nextDiscounted)) / Number(nextActual)) * 100)
        : null;
      return submitRequest(req, id, {
        serviceType: nextType,
        serviceName: nextServiceName,
        serviceDetail: serviceDetail ?? existingService.serviceDetail,
        contactNumber: contactNumber ?? existingService.contactNumber,
        secondaryContact: nextSecondaryContact,
        address: address ?? existingService.address,
        city: city ?? existingService.city,
        latitude: latitude ?? existingService.latitude,
        longitude: longitude ?? existingService.longitude,
        specialInstructions: specialInstructions ?? existingService.specialInstructions,
        termsAndConditions: termsAndConditions ?? existingService.termsAndConditions,
        actualPrice: nextType === 'FREE' ? null : nextActual,
        discountedPrice: nextType === 'FREE' ? null : nextDiscounted,
        discountPercentage,
        parentId: nextType === 'FREE' ? (parentId ?? existingService.parentId) : null,
        startDate: startDate ?? existingService.startDate?.toISOString(),
        endDate: endDate ?? existingService.endDate?.toISOString(),
        media: media ?? existingMedia,
      }, res);
    }

    if (
      specialInstructions !== undefined &&
      (!specialInstructions || !specialInstructions.trim())
    ) {
      throw new AppError("Special instructions cannot be empty", 400);
    }
    if (
      termsAndConditions !== undefined &&
      (!termsAndConditions || !termsAndConditions.trim())
    ) {
      throw new AppError("Terms and conditions cannot be empty", 400);
    }

    if (media !== undefined) {
      const photos = Array.isArray(media)
        ? media.filter((m: any) => m.mediaType === "PHOTO")
        : [];
      if (photos.length < 3) {
        throw new AppError("At least 3 photos are mandatory", 400);
      }
    }

    const effectiveType = serviceType ?? existingService.serviceType;
    const parsedLat = toOptionalFloat(latitude);
    const parsedLng = toOptionalFloat(longitude);
    const nextActualPrice =
      effectiveType === "FREE"
        ? null
        : actualPrice !== undefined
          ? toNullableFloat(actualPrice)
          : undefined;
    const nextDiscountedPrice =
      effectiveType === "FREE"
        ? null
        : discountedPrice !== undefined
          ? toNullableFloat(discountedPrice)
          : undefined;

    const effActual =
      effectiveType === "FREE"
        ? null
        : actualPrice !== undefined
          ? toNullableFloat(actualPrice)
          : existingService.actualPrice;
    const effDiscounted =
      effectiveType === "FREE"
        ? null
        : discountedPrice !== undefined
          ? toNullableFloat(discountedPrice)
          : existingService.discountedPrice;

    let discountPercentage: number | null = null;
    if (
      effectiveType === "DISCOUNTED" &&
      effActual !== null &&
      effActual > 0 &&
      effDiscounted !== null &&
      effDiscounted >= 0
    ) {
      discountPercentage = Math.round(
        ((effActual - effDiscounted) / effActual) * 100,
      );
    }

    const service = await prisma.service.update({
      where: { id },
      data: {
        ...(serviceType !== undefined ? { serviceType } : {}),
        ...(serviceName !== undefined
          ? { serviceName: normalizeServiceName(serviceName) }
          : {}),
        ...(serviceDetail !== undefined
          ? { serviceDetail: String(serviceDetail).trim() }
          : {}),
        ...(contactNumber !== undefined ? { contactNumber } : {}),
        ...(secondaryContact !== undefined
          ? { secondaryContact: normalizeSecondaryContact(secondaryContact) }
          : {}),
        ...(address !== undefined ? { address } : {}),
        ...(city !== undefined ? { city } : {}),
        ...(parsedLat !== undefined ? { latitude: parsedLat } : {}),
        ...(parsedLng !== undefined ? { longitude: parsedLng } : {}),
        specialInstructions:
          specialInstructions !== undefined
            ? specialInstructions.trim()
            : undefined,
        termsAndConditions:
          termsAndConditions !== undefined
            ? termsAndConditions.trim()
            : undefined,
        ...(nextActualPrice !== undefined
          ? { actualPrice: nextActualPrice }
          : {}),
        ...(nextDiscountedPrice !== undefined
          ? { discountedPrice: nextDiscountedPrice }
          : {}),
        discountPercentage,
        ...(parentId !== undefined || effectiveType !== "FREE"
          ? { parentId: effectiveType === "FREE" ? parentId || null : null }
          : {}),
        ...(startDate !== undefined
          ? { startDate: startDate ? new Date(startDate) : null }
          : {}),
        ...(endDate !== undefined
          ? { endDate: endDate ? new Date(endDate) : null }
          : {}),
      },
    });

    if (media !== undefined) {
      await prisma.serviceMedia.deleteMany({
        where: { serviceId: service.id },
      });

      if (Array.isArray(media) && media.length > 0) {
        await prisma.serviceMedia.createMany({
          data: media.map((item: any, idx: number) => ({
            serviceId: service.id,
            mediaType: item.mediaType === "VIDEO" ? "VIDEO" : "PHOTO",
            mediaUrl: item.mediaUrl,
            thumbnailUrl: item.thumbnailUrl || null,
            order: item.order ?? idx,
          })),
        });
      }
    }
    if (effectiveType === "DISCOUNTED") {
      const targetSpId = service.serviceProviderId;
      const sp = await prisma.serviceProviderProfile.findUnique({
        where: { id: targetSpId },
        select: { businessName: true },
      });
      if (sp?.businessName === "Super Service Provider") {
        await prisma.service.updateMany({
          where: {
            serviceProviderId: targetSpId,
            serviceType: "FREE",
          },
          data: {
            parentId: service.id,
            isActive: true,
          },
        });
      }
    }

    const updatedService = await prisma.service.findUnique({
      where: { id: service.id },
      include: { media: true },
    });

    res.status(200).json({
      success: true,
      message: "Service updated successfully",
      data: updatedService,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteService = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { id } = req.params;
    const spId = req.user?.serviceProviderId;
    const role = req.user?.role;
    const isSuperAdmin = role === "SUPER_ADMIN";

    let existingService;
    if (isSuperAdmin) {
      existingService = await prisma.service.findFirst({
        where: { id, isDeleted: false },
      });
    } else {
      if (!spId) {
        throw new AppError("Service provider profile not found", 400);
      }
      existingService = await prisma.service.findFirst({
        where: { id, serviceProviderId: spId, isDeleted: false },
      });
    }

    if (!existingService) {
      throw new AppError("Service not found or unauthorized", 404);
    }

    const now = new Date();

    await prisma.$transaction(async (tx) => {
      // 1. Soft-delete the service
      await tx.service.update({
        where: { id },
        data: {
          isActive: false,
          isDeleted: true,
          deletedAt: now,
        },
      });

      // 2. Soft-delete all associated slots
      await tx.serviceSlot.updateMany({
        where: { serviceId: id },
        data: {
          isActive: false,
          isDeleted: true,
          deletedAt: now,
        },
      });

      // 3. If parent service, soft-delete child sub-services and their slots
      const subServices = await tx.service.findMany({
        where: { parentId: id, isDeleted: false },
        select: { id: true },
      });

      if (subServices.length > 0) {
        const subIds = subServices.map((s) => s.id);
        await tx.service.updateMany({
          where: { id: { in: subIds } },
          data: {
            isActive: false,
            isDeleted: true,
            deletedAt: now,
          },
        });
        await tx.serviceSlot.updateMany({
          where: { serviceId: { in: subIds } },
          data: {
            isActive: false,
            isDeleted: true,
            deletedAt: now,
          },
        });
      }
    });

    res.status(200).json({
      success: true,
      message: "Service deleted successfully",
    });
  } catch (error) {
    next(error);
  }
};
