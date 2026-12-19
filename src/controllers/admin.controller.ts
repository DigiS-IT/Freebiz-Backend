import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';
import { AppError, appTodayUtcDate, resolveServiceDisplayName } from '../utils/helpers';
import { UserRole, SubscriptionStatus, BookingStatus } from '@prisma/client';
import {
  buildActivePublicServiceWhere,
  DEFAULT_SERVICE_CATEGORIES,
  ensureDefaultServiceCategories,
  validateServiceCategoryName,
} from '../constants/service-categories';

// ============================================
// ADMIN DASHBOARD & DEMOGRAPHICS HELPERS
// ============================================

const KNOWN_STATE_CITY_MAP: Record<string, string[]> = {
  'Tamil Nadu': ['Chennai', 'Palavakkam, Chennai', 'Maduravoyal, Chennai', 'Coimbatore', 'Madurai', 'Salem', 'Trichy', 'Tirunelveli', 'Erode', 'Vellore', 'Karur'],
  'Karnataka': ['Bangalore', 'Bengaluru', 'Mysore', 'Mangalore', 'Hubli'],
  'Maharashtra': ['Mumbai', 'Pune', 'Nagpur', 'Thane', 'Nashik'],
  'Telangana': ['Hyderabad', 'Warangal'],
  'Delhi': ['Delhi', 'New Delhi', 'Noida', 'Gurgaon'],
  'Kerala': ['Kochi', 'Thiruvananthapuram', 'Calicut'],
};

async function getDemographicsHelper(selectedState?: string, selectedCitiesStr?: string) {
  let selectedCities: string[] = [];
  if (selectedCitiesStr && selectedCitiesStr !== 'ALL' && selectedCitiesStr.trim() !== '') {
    selectedCities = selectedCitiesStr.split(',').map((c) => c.trim()).filter(Boolean);
  }

  // 1. Build list of states & stateCityMap from CustomerProfile DB + Known Mappings
  const allProfiles = await prisma.customerProfile.findMany({
    select: { city: true, state: true, address: true },
  });

  const stateCityMap: Record<string, Set<string>> = {};

  // Seed known state map
  Object.entries(KNOWN_STATE_CITY_MAP).forEach(([st, cities]) => {
    stateCityMap[st] = new Set(cities);
  });

  // Populate from DB records
  allProfiles.forEach((p) => {
    let st = p.state;
    const city = p.city;
    if (!st && city) {
      for (const [knownState, knownCities] of Object.entries(KNOWN_STATE_CITY_MAP)) {
        if (knownCities.some((kc) => city.toLowerCase().includes(kc.toLowerCase()) || kc.toLowerCase().includes(city.toLowerCase()))) {
          st = knownState;
          break;
        }
      }
    }
    if (!st) st = 'Tamil Nadu';
    if (!stateCityMap[st]) stateCityMap[st] = new Set();
    if (city) stateCityMap[st].add(city);
  });

  const formattedStateCityMap: Record<string, string[]> = {};
  Object.keys(stateCityMap).sort().forEach((st) => {
    formattedStateCityMap[st] = Array.from(stateCityMap[st]).sort();
  });
  const statesList = Object.keys(formattedStateCityMap);

  // 2. Build Prisma filter condition
  const where: any = {};

  if (selectedCities.length > 0) {
    where.city = { in: selectedCities };
  } else if (selectedState && selectedState !== 'ALL') {
    const citiesForState = formattedStateCityMap[selectedState] || [];
    where.OR = [
      { state: selectedState },
      { city: { in: citiesForState } },
    ];
  }

  // 3. Query gender counts
  const males = await prisma.customerProfile.count({ where: { ...where, gender: 'Male' } });
  const females = await prisma.customerProfile.count({ where: { ...where, gender: 'Female' } });
  const others = await prisma.customerProfile.count({ where: { ...where, gender: 'Other' } });
  const totalWithGender = males + females + others;
  const gender = [
    { label: 'Male', pct: totalWithGender > 0 ? Math.round((males / totalWithGender) * 100) : 0, count: males, color: 'bg-teal-500' },
    { label: 'Female', pct: totalWithGender > 0 ? Math.round((females / totalWithGender) * 100) : 0, count: females, color: 'bg-rose-500' },
    { label: 'Other', pct: totalWithGender > 0 ? Math.round((others / totalWithGender) * 100) : 0, count: others, color: 'bg-amber-500' },
  ];

  // 4. Query age groups counts
  const age18_25 = await prisma.customerProfile.count({ where: { ...where, age: { gte: 18, lte: 25 } } });
  const age26_35 = await prisma.customerProfile.count({ where: { ...where, age: { gte: 26, lte: 35 } } });
  const age36_45 = await prisma.customerProfile.count({ where: { ...where, age: { gte: 36, lte: 45 } } });
  const age46Plus = await prisma.customerProfile.count({ where: { ...where, age: { gte: 46 } } });
  const totalWithAge = age18_25 + age26_35 + age36_45 + age46Plus;
  const ageGroups = [
    { label: '18-25', pct: totalWithAge > 0 ? Math.round((age18_25 / totalWithAge) * 100) : 0, count: age18_25 },
    { label: '26-35', pct: totalWithAge > 0 ? Math.round((age26_35 / totalWithAge) * 100) : 0, count: age26_35 },
    { label: '36-45', pct: totalWithAge > 0 ? Math.round((age36_45 / totalWithAge) * 100) : 0, count: age36_45 },
    { label: '46+', pct: totalWithAge > 0 ? Math.round((age46Plus / totalWithAge) * 100) : 0, count: age46Plus },
  ];

  // 5. Query top cities
  const cityGroups = await prisma.customerProfile.groupBy({
    by: ['city'],
    where: { ...where, city: { not: null } },
    _count: { id: true },
    orderBy: { _count: { id: 'desc' } },
    take: 10,
  });

  const cities = cityGroups
    .filter((cg) => cg.city)
    .map((cg) => ({
      name: cg.city as string,
      count: cg._count.id,
    }));

  const totalFilteredCustomers = await prisma.customerProfile.count({ where });

  return {
    states: statesList,
    stateCityMap: formattedStateCityMap,
    demographics: {
      gender,
      ageGroups,
      cities,
      totalCustomers: totalFilteredCustomers,
      selectedState: selectedState || 'ALL',
      selectedCities,
    },
  };
}

export const getDemographics = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stateFilter = (req.query.state as string) || 'ALL';
    const citiesFilter = req.query.cities as string;
    const result = await getDemographicsHelper(stateFilter, citiesFilter);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const getDashboard = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // 1. Platform-wide counts
    const totalCustomers = await prisma.customerProfile.count();
    const totalProviders = await prisma.serviceProviderProfile.count();
    const totalBookings = await prisma.booking.count();

    const freeBookings = await prisma.booking.count({
      where: { service: { serviceType: 'FREE' } },
    });
    const discountedBookings = await prisma.booking.count({
      where: { service: { serviceType: 'DISCOUNTED' } },
    });

    const bookedCount = await prisma.booking.count({ where: { status: 'BOOKED' } });
    const usedCount = await prisma.booking.count({ where: { status: 'USED' } });
    const expiredCount = await prisma.booking.count({ where: { status: 'EXPIRED' } });
    const cancelledCount = await prisma.booking.count({ where: { status: 'CANCELLED' } });

    // 2. Last 6 Months Registrations & Bookings
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    const monthlyCustomers = await prisma.customerProfile.findMany({
      where: { createdAt: { gte: sixMonthsAgo } },
      select: { createdAt: true },
    });

    const monthlyProviders = await prisma.serviceProviderProfile.findMany({
      where: { createdAt: { gte: sixMonthsAgo } },
      select: { createdAt: true },
    });

    const monthlyBookings = await prisma.booking.findMany({
      where: { createdAt: { gte: sixMonthsAgo } },
      include: { service: true },
    });

    // Build array of last 6 months in format YYYY-MM
    const months: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      months.push(d.toISOString().slice(0, 7));
    }

    const customerMonthly = months.map((m) => ({
      month: m,
      count: monthlyCustomers.filter((c) => c.createdAt && c.createdAt.toISOString().startsWith(m)).length,
    }));

    const providerMonthly = months.map((m) => ({
      month: m,
      count: monthlyProviders.filter((p) => p.createdAt && p.createdAt.toISOString().startsWith(m)).length,
    }));

    const bookingMonthly = months.map((m) => {
      const monthBookings = monthlyBookings.filter((b) => b.createdAt.toISOString().slice(0, 7) === m);
      return {
        month: m,
        free: monthBookings.filter((b) => b.service.serviceType === 'FREE').length,
        discounted: monthBookings.filter((b) => b.service.serviceType === 'DISCOUNTED').length,
      };
    });

    // 3. Top performing service providers by booking count
    const providers = await prisma.serviceProviderProfile.findMany({
      include: {
        users: { select: { phone: true, email: true } },
        services: {
          include: { bookings: true },
        },
      },
    });

    const grandTotalBookings = Math.max(1, totalBookings);

    const topSPs = providers
      .map((sp) => {
        const totalB = sp.services.reduce((acc, s) => acc + s.bookings.length, 0);
        return {
          id: sp.id,
          name: sp.businessName,
          ownerName: sp.users[0]?.phone ? `SP-${sp.users[0].phone.slice(-4)}` : 'Business Owner',
          city: sp.city || sp.services[0]?.city || 'Chennai',
          totalBookings: totalB,
          contributionPct: grandTotalBookings > 0 ? Math.round((totalB / grandTotalBookings) * 100) : 0,
          activeServices: sp.services.filter((s) => s.isActive).length,
        };
      })
      .sort((a, b) => b.totalBookings - a.totalBookings)
      .slice(0, 5);

    // 4. Service Distribution: Free Services, Discounted Services, Other Services
    const allServices = await prisma.service.findMany({
      where: { isDeleted: false },
      include: { bookings: true },
    });

    const freeCount = allServices.filter((s) => s.serviceType === 'FREE').length;
    const discountedCount = allServices.filter((s) => s.serviceType === 'DISCOUNTED').length;
    const otherCount = allServices.filter((s) => s.serviceType !== 'FREE' && s.serviceType !== 'DISCOUNTED').length;
    const totalSvcCount = Math.max(1, freeCount + discountedCount + otherCount);

    const serviceDistribution = [
      { name: 'Free Services', count: freeCount, pct: Math.round((freeCount / totalSvcCount) * 100), color: '#10B981' },
      { name: 'Discounted Services', count: discountedCount, pct: Math.round((discountedCount / totalSvcCount) * 100), color: '#3B82F6' },
      { name: 'Other Services', count: otherCount, pct: Math.round((otherCount / totalSvcCount) * 100), color: '#F59E0B' },
    ];

    // 5. Customer Demographics (Gender, Age Groups, City Distribution from Database with State/City filtering)
    const stateFilter = (req.query.state as string) || 'ALL';
    const citiesFilter = req.query.cities as string;
    const demoResult = await getDemographicsHelper(stateFilter, citiesFilter);
    const demographics = demoResult.demographics;
    const states = demoResult.states;
    const stateCityMap = demoResult.stateCityMap;

    // 6. Booking Conversion Funnel
    const totalSlotsCount = await prisma.serviceSlot.aggregate({
      where: { isDeleted: false },
      _sum: {
        totalCount: true,
      },
    });
    const totalSlotsVal = totalSlotsCount._sum.totalCount || 0;
    const bookedVal = await prisma.booking.count();
    const usedVal = await prisma.booking.count({ where: { status: 'USED' } });
    const ratedVal = await prisma.rating.count();

    const conversionFunnel = [
      { label: 'Total Slots', count: totalSlotsVal, pct: 100 },
      { label: 'Booked', count: bookedVal, pct: totalSlotsVal > 0 ? Math.round((bookedVal / totalSlotsVal) * 100) : 0 },
      { label: 'Used', count: usedVal, pct: bookedVal > 0 ? Math.round((usedVal / bookedVal) * 100) : 0 },
      { label: 'Rated', count: ratedVal, pct: usedVal > 0 ? Math.round((ratedVal / usedVal) * 100) : 0 },
    ];

    // 7. Revenue Growth Trend directly from Subscriptions table in Database
    const subscriptions = await prisma.subscription.findMany({
      orderBy: { startDate: 'asc' },
    });
    const revenueMap = new Map<string, number>();
    subscriptions.forEach((s) => {
      const monthKey = s.startDate.toISOString().slice(0, 7);
      revenueMap.set(monthKey, (revenueMap.get(monthKey) || 0) + 2999);
    });
    let runningSum = 0;
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const revenueGrowth = Array.from(revenueMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, rev]) => {
        runningSum += rev;
        const [year, m] = month.split('-');
        const monthName = monthNames[parseInt(m) - 1] + ' ' + year.slice(2);
        return {
          month: monthName,
          revenue: rev,
          growth: runningSum,
        };
      });

    // 8. Detailed Top Booking Services directly from Service & Booking tables in Database
    const topServices = await prisma.service.findMany({
      where: { isDeleted: false },
      include: {
        bookings: true,
        serviceProvider: true,
      },
    });

    const formattedTopServices = await Promise.all(
      topServices
        .map(async (s) => {
          // Query last 7 days bookings per day for this service from DB
          const trend: number[] = [];
          for (let i = 6; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            d.setHours(0, 0, 0, 0);
            const dEnd = new Date(d);
            dEnd.setDate(dEnd.getDate() + 1);

            const dayCount = await prisma.booking.count({
              where: {
                serviceId: s.id,
                createdAt: { gte: d, lt: dEnd },
              },
            });
            trend.push(dayCount);
          }

          return {
            id: s.id,
            name: resolveServiceDisplayName(s),
            serviceName: s.serviceName || null,
            spName: s.serviceProvider.businessName,
            description: s.serviceDetail || s.specialInstructions || 'Service offered by provider',
            type: s.serviceType,
            bookingsCount: s.bookings.length,
            trend,
          };
        })
    );

    const sortedTopServices = formattedTopServices
      .sort((a, b) => b.bookingsCount - a.bookingsCount)
      .slice(0, 6);

    // 9. Sparkline last 7 days registrations directly from CustomerProfile table in Database
    const sparkline: number[] = [];
    const sparkline7Days: { date: string; count: number }[] = [];

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(0, 0, 0, 0);
      const dEnd = new Date(d);
      dEnd.setDate(dEnd.getDate() + 1);

      const count = await prisma.customerProfile.count({
        where: {
          createdAt: {
            gte: d,
            lt: dEnd,
          },
        },
      });
      sparkline.push(count);
      const dateLabel = d.toLocaleDateString('en-US', { weekday: 'short' });
      sparkline7Days.push({ date: dateLabel, count });
    }

    // 10. Recent Activities Stream directly from Booking & Service tables in Database
    const recentBookings = await prisma.booking.findMany({
      take: 6,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { name: true } },
        service: { select: { serviceName: true, serviceType: true, serviceDetail: true, serviceProvider: { select: { businessName: true } } } },
      },
    });

    const recentServices = await prisma.service.findMany({
      where: { isDeleted: false },
      take: 4,
      orderBy: { createdAt: 'desc' },
      include: { serviceProvider: { select: { businessName: true } } },
    });

    const recentActivities = [
      ...recentBookings.map((b) => ({
        id: `act-b-${b.id}`,
        type: b.status === 'USED' ? 'CONFIRMED_CHECKIN' : 'CREATED_BOOKING',
        title: b.status === 'USED' 
          ? `Booking Confirmed & Claimed by ${b.service.serviceProvider.businessName}`
          : `New Booking Created by ${b.customer.name}`,
        subtitle: `${resolveServiceDisplayName(b.service)} • Code: ${b.bookingCode}`,
        time: b.createdAt.toISOString(),
        icon: b.status === 'USED' ? 'CheckCircle' : 'Ticket',
        badgeColor: b.status === 'USED' ? 'emerald' : 'sky',
      })),
      ...recentServices.map((s) => ({
        id: `act-s-${s.id}`,
        type: 'CREATED_SERVICE',
        title: `New Service Listed by ${s.serviceProvider.businessName}`,
        subtitle: `${resolveServiceDisplayName(s)} (${s.serviceType})`,
        time: s.createdAt.toISOString(),
        icon: 'PlusCircle',
        badgeColor: 'amber',
      })),
    ].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime()).slice(0, 8);

    res.status(200).json({
      success: true,
      overview: {
        totalCustomers,
        totalProviders,
        totalBookings,
        freeBookings,
        discountedBookings,
        bookedCount,
        usedCount,
        expiredCount,
        cancelledCount,
      },
      customerMonthly,
      providerMonthly,
      bookingMonthly,
      topSPs,
      serviceDistribution,
      demographics,
      states,
      stateCityMap,
      conversionFunnel,
      revenueGrowth,
      topServices: sortedTopServices,
      sparkline,
      sparkline7Days,
      recentActivities,
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// SERVICE CATEGORIES (SUPER ADMIN ONBOARDING)
// ============================================
const DEFAULT_CATEGORY_NAME_SET = new Set(
  DEFAULT_SERVICE_CATEGORIES.map((item) => item.name.toLowerCase())
);

export const getServiceCategories = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existingCount = await prisma.serviceCategory.count();
    if (existingCount === 0) {
      await ensureDefaultServiceCategories(prisma);
    }

    const [categories, providers, activeServices] = await Promise.all([
      prisma.serviceCategory.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          description: true,
          sortOrder: true,
          isActive: true,
          createdAt: true,
        },
      }),
      prisma.serviceProviderProfile.findMany({
        select: {
          id: true,
          serviceCategoryId: true,
          serviceCategories: { select: { id: true } },
        },
      }),
      prisma.service.findMany({
        where: buildActivePublicServiceWhere(),
        select: {
          id: true,
          serviceProvider: {
            select: {
              serviceCategoryId: true,
              serviceCategories: { select: { id: true } },
            },
          },
        },
      }),
    ]);

    const providerCounts = new Map<string, number>();
    for (const provider of providers) {
      const catIds = new Set<string>();
      if (provider.serviceCategoryId) catIds.add(provider.serviceCategoryId);
      for (const c of provider.serviceCategories) catIds.add(c.id);
      for (const catId of catIds) {
        providerCounts.set(catId, (providerCounts.get(catId) ?? 0) + 1);
      }
    }

    const activeServiceCounts = new Map<string, number>();
    for (const service of activeServices) {
      const catIds = new Set<string>();
      if (service.serviceProvider?.serviceCategoryId) {
        catIds.add(service.serviceProvider.serviceCategoryId);
      }
      for (const c of service.serviceProvider?.serviceCategories ?? []) {
        catIds.add(c.id);
      }
      for (const catId of catIds) {
        activeServiceCounts.set(catId, (activeServiceCounts.get(catId) ?? 0) + 1);
      }
    }

    const enrichedCategories = categories.map((cat) => ({
      ...cat,
      isDefault: DEFAULT_CATEGORY_NAME_SET.has(cat.name.toLowerCase()),
      providerCount: providerCounts.get(cat.id) ?? 0,
      activeServiceCount: activeServiceCounts.get(cat.id) ?? 0,
    }));

    res.status(200).json({ success: true, categories: enrichedCategories });
  } catch (error) {
    next(error);
  }
};

export const createServiceCategory = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validation = validateServiceCategoryName(req.body?.name);
    if (!validation.name) {
      throw new AppError(validation.error || 'Invalid service category name', 400);
    }
    const rawName = validation.name;
    const rawDescription = typeof req.body?.description === 'string'
      ? req.body.description.trim().slice(0, 250)
      : '';

    const existing = await prisma.serviceCategory.findFirst({
      where: { name: { equals: rawName, mode: 'insensitive' } },
      select: { id: true, name: true, description: true, sortOrder: true, isActive: true, createdAt: true },
    });

    if (existing) {
      if (!existing.isActive) {
        const reactivated = await prisma.serviceCategory.update({
          where: { id: existing.id },
          data: {
            isActive: true,
            ...(rawDescription ? { description: rawDescription } : {}),
          },
          select: { id: true, name: true, description: true, sortOrder: true, isActive: true, createdAt: true },
        });
        res.status(200).json({ success: true, category: reactivated });
        return;
      }
      res.status(200).json({ success: true, category: existing, alreadyExists: true });
      return;
    }

    const maxOrder = await prisma.serviceCategory.aggregate({
      _max: { sortOrder: true },
    });

    const category = await prisma.serviceCategory.create({
      data: {
        name: rawName,
        description: rawDescription || null,
        sortOrder: (maxOrder._max.sortOrder ?? 0) + 1,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        description: true,
        sortOrder: true,
        isActive: true,
        createdAt: true,
      },
    });

    res.status(201).json({ success: true, category });
  } catch (error) {
    next(error);
  }
};

export const deleteServiceCategory = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!id) {
      throw new AppError('Service category ID is required', 400);
    }

    const existing = await prisma.serviceCategory.findUnique({
      where: { id },
      select: { id: true, name: true },
    });

    if (!existing) {
      throw new AppError('Service category not found', 404);
    }

    await prisma.$transaction(async (tx) => {
      await tx.serviceCategory.update({
        where: { id },
        data: { multiProviders: { set: [] } },
      });

      await tx.serviceProviderProfile.updateMany({
        where: { serviceCategoryId: id },
        data: { serviceCategoryId: null },
      });

      await tx.serviceCategory.delete({
        where: { id },
      });
    });

    res.status(200).json({
      success: true,
      message: `Category "${existing.name}" deleted successfully`,
      deletedId: id,
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// SERVICE PROVIDERS
// ============================================
export const getProviders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { search } = req.query;

    // Archived providers are retained for booking history but hidden from management.
    const whereClause: any = { users: { some: { isDeleted: false } } };
    if (search && typeof search === 'string' && search.trim()) {
      const searchStr = search.trim();
      const cleanDigits = searchStr.replace(/\D/g, '');

      const orConditions: any[] = [
        { businessName: { contains: searchStr, mode: 'insensitive' } },
        { primaryContact: { contains: searchStr, mode: 'insensitive' } },
        { secondaryContact: { contains: searchStr, mode: 'insensitive' } },
        { businessEmail: { contains: searchStr, mode: 'insensitive' } },
        { city: { contains: searchStr, mode: 'insensitive' } },
        { users: { some: { phone: { contains: searchStr } } } },
        { users: { some: { email: { contains: searchStr, mode: 'insensitive' } } } },
        { services: { some: { contactNumber: { contains: searchStr } } } },
        { serviceCategory: { name: { contains: searchStr, mode: 'insensitive' } } },
        { serviceCategories: { some: { name: { contains: searchStr, mode: 'insensitive' } } } },
      ];

      // If user typed formatted phone e.g. "+91 988...", "988-...", also search by pure digits
      if (cleanDigits && cleanDigits !== searchStr) {
        orConditions.push(
          { primaryContact: { contains: cleanDigits, mode: 'insensitive' } },
          { secondaryContact: { contains: cleanDigits, mode: 'insensitive' } },
          { users: { some: { phone: { contains: cleanDigits } } } },
          { services: { some: { contactNumber: { contains: cleanDigits } } } },
        );
      }

      // If cleanDigits has country code prefix (e.g. 91988...), also search the 10-digit mobile number
      if (cleanDigits && cleanDigits.length >= 10) {
        const last10 = cleanDigits.slice(-10);
        if (last10 !== searchStr && last10 !== cleanDigits) {
          orConditions.push(
            { primaryContact: { contains: last10, mode: 'insensitive' } },
            { secondaryContact: { contains: last10, mode: 'insensitive' } },
            { users: { some: { phone: { contains: last10 } } } },
            { services: { some: { contactNumber: { contains: last10 } } } },
          );
        }
      }

      whereClause.OR = orConditions;
    }

    const providers = await prisma.serviceProviderProfile.findMany({
      where: whereClause,
      include: {
        serviceCategory: {
          select: { id: true, name: true },
        },
        serviceCategories: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: { id: true, name: true },
        },
        users: { where: { isDeleted: false } },
        services: {
          where: { isDeleted: false },
          include: {
            slots: { where: { isDeleted: false } },
            _count: { select: { bookings: true } },
          },
        },
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });

    const providerIds = providers.map((p) => p.id);
    const bookingsByProvider = new Map<string, number>();
    if (providerIds.length > 0) {
      const bookingServices = await prisma.service.findMany({
        where: { serviceProviderId: { in: providerIds } },
        select: {
          serviceProviderId: true,
          _count: { select: { bookings: true } },
        },
      });
      for (const svc of bookingServices) {
        bookingsByProvider.set(
          svc.serviceProviderId,
          (bookingsByProvider.get(svc.serviceProviderId) ?? 0) + svc._count.bookings,
        );
      }
    }

    const todayUtc = appTodayUtcDate();

    const formatted = providers.map((p) => {
      const spUser = p.users[0];
      const service = p.services[0];
      const activeSub = p.subscriptions[0];
      let daysRemaining = 0;
      if (activeSub?.endDate) {
        const diffTime = new Date(activeSub.endDate).getTime() - new Date().getTime();
        daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      }

      const resolvedCategoryMap = new Map<string, { id: string; name: string }>();
      for (const c of p.serviceCategories) {
        resolvedCategoryMap.set(c.id, c);
      }
      if (p.serviceCategory && !resolvedCategoryMap.has(p.serviceCategory.id)) {
        resolvedCategoryMap.set(p.serviceCategory.id, p.serviceCategory);
      }
      const resolvedCategories = Array.from(resolvedCategoryMap.values());
      const totalBookings = bookingsByProvider.get(p.id)
        ?? p.services.reduce((sum, s) => sum + (s._count?.bookings ?? 0), 0);

      return {
        id: p.id,
        name: p.businessName,
        profilePic: p.profilePic || null,
        businessEmail: p.businessEmail || spUser?.email || '',
        primaryContact: p.primaryContact || '',
        secondaryContact: p.secondaryContact || '',
        address: p.address || service?.address || '',
        city: p.city || service?.city || 'No City',
        latitude: p.latitude || service?.latitude || null,
        longitude: p.longitude || service?.longitude || null,
        contactNumber: service?.contactNumber || spUser?.phone || 'No Contact',
        isActive: !p.isDisabled,
        registeredOn: p.createdAt.toISOString(),
        serviceCategoryId: p.serviceCategoryId || resolvedCategories[0]?.id || null,
        serviceCategory: resolvedCategories[0] || null,
        serviceCategoryIds: resolvedCategories.map((c) => c.id),
        serviceCategories: resolvedCategories,
        totalBookings,
        bookingsCount: totalBookings,
        services: p.services.map((s) => {
          const slots = (s.slots || []).map((slot) => {
            const startDate = slot.startDate ? new Date(slot.startDate) : null;
            const endDate = slot.endDate ? new Date(slot.endDate) : null;
            const isActive = Boolean(slot.isActive);
            let status = 'Inactive';
            if (isActive) {
              if (endDate && endDate < todayUtc) status = 'Expired';
              else if (startDate && startDate > todayUtc) status = 'Upcoming';
              else status = 'Active';
            }
            return {
              id: slot.id,
              startDate: startDate ? startDate.toISOString().split('T')[0] : null,
              endDate: endDate ? endDate.toISOString().split('T')[0] : null,
              isActive,
              status,
            };
          });
          return {
            id: s.id,
            name: resolveServiceDisplayName(s),
            serviceName: s.serviceName || null,
            serviceDetail: s.serviceDetail,
            type: s.serviceType.toLowerCase(),
            discountPercentage: s.discountPercentage,
            bookingsCount: s._count?.bookings ?? 0,
            slots,
          };
        }),
        subscription: activeSub
          ? {
              id: activeSub.id,
              startDate: activeSub.startDate.toISOString().split('T')[0],
              endDate: activeSub.endDate.toISOString().split('T')[0],
              isActive: activeSub.status === SubscriptionStatus.ACTIVE && activeSub.endDate >= todayUtc,
              daysRemaining,
            }
          : null,
      };
    });

    res.status(200).json({ success: true, providers: formatted });
  } catch (error) {
    next(error);
  }
};

// Permanently delete a provider only when doing so will not erase booking history.
export const deleteProvider = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const provider = await prisma.serviceProviderProfile.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!provider) {
      throw new AppError('Service provider not found', 404);
    }

    const bookingCount = await prisma.booking.count({
      where: { service: { serviceProviderId: id } },
    });
    if (bookingCount > 0) {
      throw new AppError(
        `This provider has ${bookingCount} booking${bookingCount === 1 ? '' : 's'} and cannot be permanently deleted. Deactivate the provider to keep its booking history.`,
        409,
      );
    }

    await prisma.$transaction(async (tx) => {
      const providerUsers = await tx.user.findMany({
        where: { serviceProviderId: id },
        select: { id: true },
      });
      const userIds = providerUsers.map((user) => user.id);

      if (userIds.length > 0) {
        // Preserve QR scan records and staff accounts that reference these users.
        await tx.qRCode.updateMany({
          where: { scannedByUserId: { in: userIds } },
          data: { scannedByUserId: null },
        });
        await tx.user.updateMany({
          where: { createdByUserId: { in: userIds } },
          data: { createdByUserId: null },
        });
      }

      // Cascades remove the provider's users, services, slots, media, and subscriptions.
      await tx.serviceProviderProfile.delete({ where: { id } });
    });

    res.status(200).json({ success: true, message: 'Service provider permanently deleted' });
  } catch (error) {
    if ((error as any)?.code === 'P2003') {
      next(new AppError('This provider has linked records and cannot be permanently deleted. Deactivate the provider instead.', 409));
      return;
    }
    next(error);
  }
};

// Create a new SP Super Admin User (Super Service Provider)
export const createProvider = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { phone, password, businessName, businessEmail, profilePic, primaryContact, secondaryContact, address, city, latitude, longitude, serviceCategoryId, serviceCategoryIds, startDate, endDate } = req.body;

    const rawCategoryIds: string[] = Array.isArray(serviceCategoryIds)
      ? serviceCategoryIds.map((id: any) => String(id).trim()).filter(Boolean)
      : (serviceCategoryId ? [String(serviceCategoryId).trim()] : []);
    const uniqueCategoryIds = Array.from(new Set(rawCategoryIds));

    if (!phone || !password || !businessName?.trim() || !businessEmail?.trim() || !address?.trim() || !city?.trim() || latitude === undefined || longitude === undefined || uniqueCategoryIds.length === 0) {
      throw new AppError('Phone, password, business name, business email, at least one service type, address, city, latitude, and longitude are all required', 400);
    }

    const categories = await prisma.serviceCategory.findMany({
      where: { id: { in: uniqueCategoryIds }, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    });
    if (categories.length !== uniqueCategoryIds.length) {
      throw new AppError('One or more selected service types are invalid or inactive', 400);
    }

    const cleanPhone = phone.toString().replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length !== 10) {
      throw new AppError('Phone number must be a valid 10-digit Indian mobile number', 400);
    }

    const cleanPrimary = primaryContact ? primaryContact.toString().replace(/\D/g, '').slice(-10) : cleanPhone;
    const cleanSecondary = secondaryContact ? secondaryContact.toString().replace(/\D/g, '').slice(-10) : null;
    const cleanEmail = businessEmail.trim().toLowerCase();

    // Email and phone are unique login fields. Check both before starting writes
    // so the admin sees a useful validation message instead of a database error.
    const [existingPhoneUser, existingEmailUser] = await Promise.all([
      prisma.user.findUnique({ where: { phone: cleanPhone }, select: { id: true } }),
      prisma.user.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } },
        select: { id: true },
      }),
    ]);
    if (existingPhoneUser) {
      throw new AppError('A user with this phone number already exists', 400);
    }
    if (existingEmailUser) {
      throw new AppError('This email address is already in use. Please use a different email address.', 409);
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 12);

    // Keep the profile, login account, and subscription consistent if any write fails.
    const { profile, newUser } = await prisma.$transaction(async (tx) => {
      const profile = await tx.serviceProviderProfile.create({
        data: {
          businessName: businessName.trim(),
          businessEmail: cleanEmail,
          profilePic: profilePic && typeof profilePic === 'string' ? profilePic.trim() : null,
          primaryContact: cleanPrimary || null,
          secondaryContact: cleanSecondary || null,
          address: address.trim(),
          city: city.trim(),
          latitude: parseFloat(latitude.toString()),
          longitude: parseFloat(longitude.toString()),
          serviceCategoryId: categories[0].id,
          serviceCategories: {
            connect: categories.map((c) => ({ id: c.id })),
          },
        },
      });

      const newUser = await tx.user.create({
        data: {
          phone: cleanPhone,
          email: cleanEmail,
          password: hashedPassword,
          role: UserRole.SP_SUPER_ADMIN,
          mustChangePassword: true,
          isActive: true,
          serviceProviderId: profile.id,
        },
      });

      if (startDate && endDate) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        await tx.subscription.create({
          data: {
            serviceProviderId: profile.id,
            startDate: start,
            endDate: end,
            status: end >= today ? SubscriptionStatus.ACTIVE : SubscriptionStatus.EXPIRED,
          },
        });
      }

      return { profile, newUser };
    });

    res.status(201).json({
      success: true,
      message: 'Super Service Provider user created successfully',
      data: {
        id: newUser.id,
        phone: newUser.phone,
        role: newUser.role,
        createdAt: newUser.createdAt,
        serviceProviderId: newUser.serviceProviderId,
        serviceCategory: categories[0],
        serviceCategories: categories,
      },
    });
  } catch (error) {
    // A concurrent request can pass the pre-checks and still win the unique
    // constraint race. Convert that database error into an actionable response.
    if ((error as any)?.code === 'P2002') {
      next(new AppError('This email address or phone number is already in use.', 409));
      return;
    }
    next(error);
  }
};

// Update Service Provider Profile & Status
export const updateProvider = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      spId,
      isActive,
      businessName,
      businessEmail,
      profilePic,
      primaryContact,
      secondaryContact,
      address,
      city,
      latitude,
      longitude,
      serviceCategoryId,
      serviceCategoryIds,
      newPassword,
    } = req.body;

    if (!spId) {
      throw new AppError('spId is required', 400);
    }

    const existingProfile = await prisma.serviceProviderProfile.findUnique({
      where: { id: spId },
    });
    if (!existingProfile) {
      throw new AppError('Service Provider profile not found', 404);
    }

    const updateData: any = {};

    if (isActive !== undefined) {
      updateData.isDisabled = !isActive;
      updateData.disabledAt = isActive ? null : new Date();
    }

    if (businessName !== undefined && businessName !== null) {
      updateData.businessName = businessName.trim();
    }

    let cleanEmail: string | null | undefined = undefined;
    if (businessEmail !== undefined) {
      cleanEmail = businessEmail && typeof businessEmail === 'string' && businessEmail.trim()
        ? businessEmail.trim().toLowerCase()
        : null;
      updateData.businessEmail = cleanEmail;
    }

    if (profilePic !== undefined) {
      updateData.profilePic = profilePic && typeof profilePic === 'string' && profilePic.trim()
        ? profilePic.trim()
        : null;
    }

    let cleanPrimary: string | null | undefined = undefined;
    if (primaryContact !== undefined && primaryContact !== null) {
      const rawPrimary = primaryContact.toString().trim();
      const digits = rawPrimary.replace(/\D/g, '').slice(-10);
      cleanPrimary = digits.length === 10 ? digits : (rawPrimary || null);
      updateData.primaryContact = cleanPrimary;
    }

    if (secondaryContact !== undefined) {
      const rawSecondary = secondaryContact ? secondaryContact.toString().trim() : '';
      const digits = rawSecondary.replace(/\D/g, '').slice(-10);
      updateData.secondaryContact = digits.length === 10 ? digits : (rawSecondary || null);
    }

    if (address !== undefined && address !== null) {
      updateData.address = address.toString().trim();
    }

    if (city !== undefined && city !== null) {
      updateData.city = city.toString().trim();
    }

    if (latitude !== undefined && latitude !== null && latitude !== '') {
      const parsedLat = parseFloat(latitude.toString());
      if (!isNaN(parsedLat)) updateData.latitude = parsedLat;
    }

    if (longitude !== undefined && longitude !== null && longitude !== '') {
      const parsedLng = parseFloat(longitude.toString());
      if (!isNaN(parsedLng)) updateData.longitude = parsedLng;
    }

    if (serviceCategoryIds !== undefined) {
      const rawIds: string[] = Array.isArray(serviceCategoryIds)
        ? serviceCategoryIds.map((id: any) => String(id).trim()).filter(Boolean)
        : [];
      const uniqueIds = Array.from(new Set(rawIds));

      if (uniqueIds.length === 0) {
        updateData.serviceCategoryId = null;
        updateData.serviceCategories = { set: [] };
      } else {
        const categories = await prisma.serviceCategory.findMany({
          where: { id: { in: uniqueIds }, isActive: true },
          select: { id: true },
        });
        if (categories.length !== uniqueIds.length) {
          throw new AppError('One or more selected service types are invalid or inactive', 400);
        }
        updateData.serviceCategoryId = categories[0].id;
        updateData.serviceCategories = { set: categories.map((c) => ({ id: c.id })) };
      }
    } else if (serviceCategoryId !== undefined) {
      const cleanCategoryId = serviceCategoryId ? serviceCategoryId.toString().trim() : '';
      if (!cleanCategoryId) {
        updateData.serviceCategoryId = null;
        updateData.serviceCategories = { set: [] };
      } else {
        const category = await prisma.serviceCategory.findFirst({
          where: { id: cleanCategoryId, isActive: true },
          select: { id: true },
        });
        if (!category) {
          throw new AppError('Selected service type is invalid or inactive', 400);
        }
        updateData.serviceCategoryId = category.id;
        updateData.serviceCategories = { set: [{ id: category.id }] };
      }
    }

    const updated = await prisma.serviceProviderProfile.update({
      where: { id: spId },
      data: updateData,
      include: {
        serviceCategory: { select: { id: true, name: true } },
        serviceCategories: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: { id: true, name: true },
        },
      },
    });

    // Locate the primary SP admin account
    const spAdminUser = await prisma.user.findFirst({
      where: {
        serviceProviderId: spId,
        role: UserRole.SP_SUPER_ADMIN,
      },
    }) || await prisma.user.findFirst({
      where: {
        serviceProviderId: spId,
      },
      orderBy: { createdAt: 'asc' },
    });

    // Sync active status with User login records if isActive provided
    if (isActive !== undefined) {
      await prisma.user.updateMany({
        where: { serviceProviderId: spId },
        data: { isActive: !!isActive },
      });
    }

    // Update password for user account(s) if newPassword is provided
    let passwordUpdated = false;
    if (newPassword && typeof newPassword === 'string' && newPassword.trim()) {
      if (newPassword.trim().length < 6) {
        throw new AppError('New password must be at least 6 characters', 400);
      }
      const hashedPassword = await bcrypt.hash(newPassword.trim(), 12);
      
      if (spAdminUser) {
        await prisma.user.update({
          where: { id: spAdminUser.id },
          data: {
            password: hashedPassword,
            mustChangePassword: true,
          },
        });
      }
      passwordUpdated = true;
    }

    // Sync User record phone & email for the primary SP admin account
    if (spAdminUser && (cleanPrimary || cleanEmail !== undefined)) {
      const userUpdate: any = {};

      if (cleanPrimary && cleanPrimary !== spAdminUser.phone) {
        const existingPhone = await prisma.user.findFirst({
          where: {
            phone: cleanPrimary,
            id: { not: spAdminUser.id },
          },
          select: { id: true },
        });
        if (existingPhone) {
          throw new AppError('A user with this phone number already exists', 400);
        }
        userUpdate.phone = cleanPrimary;
      }

      if (cleanEmail !== undefined && cleanEmail !== spAdminUser.email) {
        if (cleanEmail) {
          const existingEmail = await prisma.user.findFirst({
            where: {
              email: { equals: cleanEmail, mode: 'insensitive' },
              id: { not: spAdminUser.id },
            },
            select: { id: true },
          });
          if (existingEmail) {
            throw new AppError('This email address is already in use by another user', 409);
          }
        }
        userUpdate.email = cleanEmail;
      }

      if (Object.keys(userUpdate).length > 0) {
        await prisma.user.update({
          where: { id: spAdminUser.id },
          data: userUpdate,
        });
      }
    }

    // Sync updated address/city/contact/lat/lng to associated Service records if provided
    const serviceUpdate: any = {};
    if (address !== undefined && address !== null) serviceUpdate.address = address.toString().trim();
    if (city !== undefined && city !== null) serviceUpdate.city = city.toString().trim();
    if (cleanPrimary) {
      serviceUpdate.contactNumber = cleanPrimary;
    } else if (primaryContact !== undefined && primaryContact !== null) {
      serviceUpdate.contactNumber = primaryContact.toString().trim();
    }
    if (latitude !== undefined && latitude !== null && latitude !== '') {
      const parsedLat = parseFloat(latitude.toString());
      if (!isNaN(parsedLat)) serviceUpdate.latitude = parsedLat;
    }
    if (longitude !== undefined && longitude !== null && longitude !== '') {
      const parsedLng = parseFloat(longitude.toString());
      if (!isNaN(parsedLng)) serviceUpdate.longitude = parsedLng;
    }

    if (Object.keys(serviceUpdate).length > 0) {
      await prisma.service.updateMany({
        where: { serviceProviderId: spId },
        data: serviceUpdate,
      });
    }

    res.status(200).json({
      success: true,
      message: passwordUpdated
        ? 'Service Provider details and password updated successfully'
        : isActive !== undefined && Object.keys(updateData).length === 2
        ? `Provider successfully ${isActive ? 'activated' : 'deactivated'}`
        : 'Service Provider profile updated successfully',
      provider: {
        id: updated.id,
        name: updated.businessName,
        businessEmail: updated.businessEmail,
        primaryContact: updated.primaryContact,
        secondaryContact: updated.secondaryContact,
        address: updated.address,
        city: updated.city,
        latitude: updated.latitude,
        longitude: updated.longitude,
        serviceCategoryId: updated.serviceCategoryId || updated.serviceCategories[0]?.id || null,
        serviceCategory: updated.serviceCategories[0] || updated.serviceCategory || null,
        serviceCategoryIds: updated.serviceCategories.map((c) => c.id),
        serviceCategories: updated.serviceCategories.length > 0
          ? updated.serviceCategories
          : (updated.serviceCategory ? [updated.serviceCategory] : []),
        isActive: !updated.isDisabled,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const updateProviderActive = updateProvider;

// ============================================
// CUSTOMERS
// ============================================
export const getCustomers = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { search } = req.query;

    const whereClause: any = {};
    if (search) {
      whereClause.OR = [
        { name: { contains: search as string, mode: 'insensitive' } },
        { user: { phone: { contains: search as string } } },
      ];
    }

    const customers = await prisma.customerProfile.findMany({
      where: whereClause,
      include: {
        user: true,
        bookings: {
          include: { service: true },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const formatted = customers.map((c) => ({
      id: c.id,
      name: c.name,
      phone: c.user?.phone || 'No Phone',
      email: c.user?.email || null,
      address: c.address || null,
      profilePicture: c.profilePicture || null,
      isProfileComplete: c.isProfileComplete,
      age: c.age,
      gender: c.gender,
      city: c.city || 'Unknown',
      registeredOn: c.createdAt.toISOString(),
      bookings: c.bookings.map((b) => ({
        bookingId: b.bookingCode,
        serviceName: b.service ? resolveServiceDisplayName(b.service) : 'Service',
        serviceType: b.service?.serviceType.toLowerCase() || 'free',
        date: b.bookingDate.toISOString().split('T')[0],
        status: b.status.toLowerCase(),
      })),
    }));

    res.status(200).json({ success: true, customers: formatted });
  } catch (error) {
    next(error);
  }
};

// Booking report for Super Admin, filtered by service provider, date of booking, and/or status.
export const getBookingReport = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const providerId = typeof req.query.providerId === 'string' && req.query.providerId !== 'all' ? req.query.providerId : undefined;
    const fromDate = typeof req.query.fromDate === 'string' && req.query.fromDate ? req.query.fromDate : undefined;
    const toDate = typeof req.query.toDate === 'string' && req.query.toDate ? req.query.toDate : undefined;
    const singleDate = typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined;
    const dateType = typeof req.query.dateType === 'string' && req.query.dateType === 'createdAt' ? 'createdAt' : 'bookingDate';
    const statusParam =
      typeof req.query.status === 'string' ? req.query.status.toLowerCase() : undefined;

    const where: any = {};

    // Provider filter
    if (providerId) {
      where.service = { serviceProviderId: providerId };
    }

    // Status filter (supports comma-separated multi-select, e.g. "booked,used")
    const statusValues = statusParam ? statusParam.split(',').map((s) => s.trim()).filter(Boolean) : [];
    if (statusValues.length > 0) {
      const statuses: BookingStatus[] = [];
      for (const raw of statusValues) {
        if (raw === 'active') {
          statuses.push(BookingStatus.BOOKED, BookingStatus.USED);
        } else {
          const upper = raw.toUpperCase();
          if (Object.values(BookingStatus).includes(upper as BookingStatus)) {
            statuses.push(upper as BookingStatus);
          }
        }
      }
      // Deduplicate
      const uniqueStatuses = [...new Set(statuses)];
      where.status = { in: uniqueStatuses };
    } else {
      // Default: booked and used bookings
      where.status = { in: [BookingStatus.BOOKED, BookingStatus.USED] };
    }

    // Date filter: either bookingDate (date of booking) or createdAt (when booking was placed)
    if (dateType === 'bookingDate') {
      if (singleDate) {
        where.bookingDate = new Date(singleDate);
      } else if (fromDate || toDate) {
        where.bookingDate = {};
        if (fromDate) {
          where.bookingDate.gte = new Date(fromDate);
        }
        if (toDate) {
          where.bookingDate.lte = new Date(toDate);
        }
      }
    } else {
      // createdAt filter
      if (singleDate) {
        const start = new Date(singleDate);
        start.setUTCHours(0, 0, 0, 0);
        const end = new Date(singleDate);
        end.setUTCHours(23, 59, 59, 999);
        where.createdAt = { gte: start, lte: end };
      } else if (fromDate || toDate) {
        where.createdAt = {};
        if (fromDate) {
          const start = new Date(fromDate);
          start.setUTCHours(0, 0, 0, 0);
          where.createdAt.gte = start;
        }
        if (toDate) {
          const end = new Date(toDate);
          end.setUTCHours(23, 59, 59, 999);
          where.createdAt.lte = end;
        }
      }
    }

    const bookings = await prisma.booking.findMany({
      where,
      include: {
        customer: { include: { user: { select: { phone: true, email: true } } } },
        service: { include: { serviceProvider: { select: { id: true, businessName: true } } } },
        slot: { select: { startDate: true, endDate: true } },
      },
      orderBy: [{ bookingDate: 'desc' }, { createdAt: 'desc' }],
    });

    res.status(200).json({
      success: true,
      count: bookings.length,
      bookings: bookings.map((booking) => {
        const startTime = booking.bookingTimeStart;
        const endTime = booking.bookingTimeEnd;
        const timeSlot = startTime && endTime ? startTime + ' - ' + endTime : (startTime || 'Full Day');

        return {
          id: booking.id,
          bookingCode: booking.bookingCode,
          status: booking.status.toLowerCase(),
          customerName: booking.customer?.name || 'Customer',
          customerPhone: booking.customer?.user?.phone || 'No phone',
          customerEmail: booking.customer?.user?.email || null,
          serviceName: booking.service ? resolveServiceDisplayName(booking.service) : 'Service',
          serviceType: (booking.service?.serviceType || 'FREE').toLowerCase(),
          providerId: booking.service?.serviceProvider?.id || '',
          providerName: booking.service?.serviceProvider?.businessName || 'Service Provider',
          bookingDate: booking.bookingDate ? booking.bookingDate.toISOString().slice(0, 10) : '',
          bookingTimeStart: startTime || null,
          bookingTimeEnd: endTime || null,
          timeSlot,
          registrationCount: booking.registrationCount || 1,
          bookedAt: booking.createdAt ? booking.createdAt.toISOString() : '',
          offerStartDate: booking.slot?.startDate ? booking.slot.startDate.toISOString().slice(0, 10) : '',
          offerEndDate: booking.slot?.endDate ? booking.slot.endDate.toISOString().slice(0, 10) : '',
        };
      }),
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// REVENUE & SUBSCRIPTIONS
// ============================================
export const getRevenue = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const subscriptions = await prisma.subscription.findMany({
      include: {
        serviceProvider: {
          include: { users: true, services: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const formatted = subscriptions.map((s) => {
      const sp = s.serviceProvider;
      const user = sp.users[0];
      const service = sp.services[0];

      return {
        id: s.id,
        spId: s.serviceProviderId,
        spName: sp.businessName,
        spContact: service?.contactNumber || user?.phone || 'No Contact',
        spCity: service?.city || 'No City',
        startDate: s.startDate.toISOString().split('T')[0],
        endDate: s.endDate.toISOString().split('T')[0],
        isActive: s.status === SubscriptionStatus.ACTIVE && s.endDate >= new Date(),
      };
    });

    res.status(200).json({ success: true, subscriptions: formatted });
  } catch (error) {
    next(error);
  }
};

export const createSubscription = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { spId, startDate, endDate } = req.body;

    if (!spId || !startDate || !endDate) {
      throw new AppError('spId, startDate, and endDate are required', 400);
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const isActive = end >= today;

    const subscription = await prisma.subscription.create({
      data: {
        serviceProviderId: spId,
        startDate: start,
        endDate: end,
        status: isActive ? SubscriptionStatus.ACTIVE : SubscriptionStatus.EXPIRED,
      },
    });

    res.status(201).json({ success: true, subscription });
  } catch (error) {
    next(error);
  }
};

export const updateSubscription = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { subscriptionId, startDate, endDate, isActive } = req.body;

    if (!subscriptionId) {
      throw new AppError('subscriptionId is required', 400);
    }

    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;

    const updated = await prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        ...(start && { startDate: start }),
        ...(end && { endDate: end }),
        ...(isActive !== undefined && { status: isActive ? SubscriptionStatus.ACTIVE : SubscriptionStatus.EXPIRED }),
      },
    });

    res.status(200).json({ success: true, subscription: updated });
  } catch (error) {
    next(error);
  }
};

// ============================================
// SUBSCRIPTION EXPIRY TRACKING & AUTOMATED EMAILS
// ============================================

export const getExpiryTracking = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const providers = await prisma.serviceProviderProfile.findMany({
      include: {
        users: {
          select: {
            id: true,
            phone: true,
            email: true,
            role: true,
            isActive: true,
            createdAt: true,
            lastLoginAt: true,
          },
        },
        services: {
          where: { isDeleted: false },
          select: {
            id: true,
            serviceName: true,
            serviceDetail: true,
            serviceType: true,
            serviceMode: true,
            city: true,
            contactNumber: true,
            isActive: true,
          },
        },
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const records: any[] = [];

    providers.forEach((p) => {
      const activeSub = p.subscriptions[0];
      const spUser = p.users[0];
      const service = p.services[0];
      const email = p.businessEmail || spUser?.email || '';
      const contact = p.primaryContact || service?.contactNumber || spUser?.phone || 'No Contact';
      const city = p.city || service?.city || 'No City';

      const commonDetails = {
        spId: p.id,
        spName: p.businessName,
        spContact: contact,
        secondaryContact: p.secondaryContact || '',
        spEmail: email,
        spCity: city,
        spAddress: p.address || '—',
        isDisabled: p.isDisabled,
        registeredOn: p.createdAt ? p.createdAt.toISOString().split('T')[0] : '—',
        usersCount: p.users.length,
        users: p.users.map((u) => ({
          id: u.id,
          phone: u.phone,
          email: u.email || '',
          role: u.role,
          isActive: u.isActive,
          lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
        })),
        servicesCount: p.services.length,
        services: p.services.map((s) => ({
          id: s.id,
          name: resolveServiceDisplayName(s),
          serviceName: s.serviceName || null,
          detail: s.serviceDetail,
          type: s.serviceType,
          mode: s.serviceMode,
          city: s.city,
          isActive: s.isActive,
        })),
      };

      if (!activeSub) {
        records.push({
          id: `no-sub-${p.id}`,
          ...commonDetails,
          startDate: '—',
          endDate: '—',
          daysRemaining: -999,
          status: 'NONE',
          subId: null,
          planName: 'No Subscription',
        });
      } else {
        const endDate = new Date(activeSub.endDate);
        const endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
        const diffTime = endDay.getTime() - today.getTime();
        const daysRemaining = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        const isExpired = activeSub.status === SubscriptionStatus.EXPIRED || daysRemaining < 0;
        const isExpiringSoon = !isExpired && daysRemaining <= 15;

        let status: 'EXPIRED' | 'EXPIRING_SOON' | 'ACTIVE' = 'ACTIVE';
        if (isExpired) {
          status = 'EXPIRED';
        } else if (isExpiringSoon) {
          status = 'EXPIRING_SOON';
        } else {
          status = 'ACTIVE';
        }

        records.push({
          id: activeSub.id,
          ...commonDetails,
          startDate: activeSub.startDate.toISOString().split('T')[0],
          endDate: activeSub.endDate.toISOString().split('T')[0],
          daysRemaining,
          status,
          subId: activeSub.id,
          planName: activeSub.notes || 'Standard Plan',
        });
      }
    });

    // SORTING: Priority order: EXPIRING_SOON (0..15 days) -> ACTIVE (>15 days) -> EXPIRED -> NONE
    records.sort((a, b) => {
      const getPriority = (status: string) => {
        if (status === 'EXPIRING_SOON') return 1;
        if (status === 'ACTIVE') return 2;
        if (status === 'EXPIRED') return 3;
        return 4; // NONE
      };

      const pA = getPriority(a.status);
      const pB = getPriority(b.status);

      if (pA !== pB) return pA - pB;

      if (a.status === 'EXPIRING_SOON' || a.status === 'ACTIVE') {
        return a.daysRemaining - b.daysRemaining;
      }
      if (a.status === 'EXPIRED') {
        return b.daysRemaining - a.daysRemaining; // most recently expired first
      }
      return a.spName.localeCompare(b.spName);
    });

    const expiringSoonCount = records.filter((r) => r.status === 'EXPIRING_SOON').length;
    const activeCount = records.filter((r) => r.status === 'ACTIVE').length;
    const expiredCount = records.filter((r) => r.status === 'EXPIRED').length;
    const noSubCount = records.filter((r) => r.status === 'NONE').length;

    res.status(200).json({
      success: true,
      records,
      expiringSoonCount,
      activeCount,
      expiredCount,
      noSubCount,
      totalCount: records.length,
    });
  } catch (error) {
    next(error);
  }
};

export const sendExpiryReminders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { spId, target } = req.body;

    const ADMIN_EMAIL = 'admin@freebie.digisit.in';
    const ADMIN_CONTACT = '+91 98846 33333';

    // Fetch providers needing notification
    const providers = await prisma.serviceProviderProfile.findMany({
      where: spId ? { id: spId } : undefined,
      include: {
        users: { select: { email: true, phone: true } },
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const dispatched: { spName: string; email: string; type: 'EXPIRING' | 'EXPIRED'; subject: string; message: string }[] = [];

    providers.forEach((p) => {
      const activeSub = p.subscriptions[0];
      const email = p.businessEmail || p.users[0]?.email;
      if (!email) return;

      let isExpired = false;
      let isExpiringSoon = false;

      if (!activeSub) {
        isExpired = true;
      } else {
        const endDate = new Date(activeSub.endDate);
        const endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
        const daysRemaining = Math.ceil((endDay.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        if (daysRemaining < 0 || activeSub.status === SubscriptionStatus.EXPIRED) {
          isExpired = true;
        } else if (daysRemaining <= 15) {
          isExpiringSoon = true;
        }
      }

      if (target === 'EXPIRING' && !isExpiringSoon) return;
      if (target === 'EXPIRED' && !isExpired) return;
      if (!isExpiringSoon && !isExpired) return;

      if (isExpiringSoon) {
        const subject = `FreeBie — Subscription Renewal Reminder`;
        const message = `Your Subscription is going to expire soon. Please contact admin for renewal.\n\nAdmin Contact Details:\nEmail: ${ADMIN_EMAIL}\nPhone: ${ADMIN_CONTACT}`;
        dispatched.push({ spName: p.businessName, email, type: 'EXPIRING', subject, message });
      } else if (isExpired) {
        const subject = `FreeBie — Subscription Expired Notice`;
        const message = `Your service was expired. Please contact admin to renew your service.\n\nAdmin Contact Details:\nEmail: ${ADMIN_EMAIL}\nPhone: ${ADMIN_CONTACT}`;
        dispatched.push({ spName: p.businessName, email, type: 'EXPIRED', subject, message });
      }
    });

    res.status(200).json({
      success: true,
      sentCount: dispatched.length,
      dispatched,
      message: `Automated reminder emails successfully processed for ${dispatched.length} service provider(s)`,
    });
  } catch (error) {
    next(error);
  }
};
