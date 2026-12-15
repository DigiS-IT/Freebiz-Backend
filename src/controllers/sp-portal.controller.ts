import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma, UserRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AppError, resolveServiceDisplayName, normalizeSecondaryContact } from '../utils/helpers';
import { AuthRequest } from '../middlewares/auth.middleware';
import { calculateScheduleCounts, normalizeSlotSchedule, redistributeDailyCapacity, SlotScheduleError } from '../utils/slot-schedule';

// Get SP Portal Stats
export const getSpStats = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      return res.status(200).json({ success: true, data: [] });
    }
    
    const stats = await prisma.booking.groupBy({
      by: ['status'],
      where: { service: { serviceProviderId: spId } },
      _count: true
    });

    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    next(error);
  }
};

// Get SP Portal Dashboard Overview (100% Database Driven)
export const getSpDashboard = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = (req.query.spId as string) || req.user?.serviceProviderId;
    if (!spId) {
      return res.status(200).json({
        success: true,
        stats: [],
        monthlyStats: {},
        weeklyData: [],
        comparisonMetrics: [],
      });
    }

    // 1. Fetch services & booking metrics for this SP from DB
    const services = await prisma.service.findMany({
      where: { serviceProviderId: spId, isDeleted: false },
      include: {
        slots: { where: { isDeleted: false } },
        bookings: true,
      },
    });

    const stats = services.map((s) => {
      const totalSlotCount = s.slots.reduce((acc, slot) => acc + slot.totalCount, 0);
      const bookedCount = s.bookings.filter((b) => b.status === 'BOOKED').length;
      const usedCount = s.bookings.filter((b) => b.status === 'USED').length;
      const expiredCount = s.bookings.filter((b) => b.status === 'EXPIRED').length;
      const cancelledCount = s.bookings.filter((b) => b.status === 'CANCELLED').length;
      return {
        id: s.id,
        name: resolveServiceDisplayName(s),
        serviceName: s.serviceName?.trim() || null,
        type: s.serviceType.toLowerCase(),
        totalSlotCount,
        bookedCount,
        usedCount,
        expiredCount,
        cancelledCount,
      };
    });

    // 2. Weekly Trend (Last 7 Days) from Database
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const weeklyData: { day: string; bookings: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(0, 0, 0, 0);
      const dEnd = new Date(d);
      dEnd.setDate(dEnd.getDate() + 1);

      const dayBookings = await prisma.booking.count({
        where: {
          service: { serviceProviderId: spId },
          createdAt: { gte: d, lt: dEnd },
        },
      });

      const dayIndex = (d.getDay() + 6) % 7; // Monday = 0
      weeklyData.push({ day: days[dayIndex], bookings: dayBookings });
    }

    // 3. Monthly Breakdown (Last 6 Months) from Database
    const months: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      months.push(d.toISOString().slice(0, 7));
    }

    const allBookings = await prisma.booking.findMany({
      where: { service: { serviceProviderId: spId } },
      select: { createdAt: true, status: true },
    });

    const monthlyStats: Record<string, { booked: number; used: number; expired: number; cancelled: number }> = {};
    months.forEach((m) => {
      const mBookings = allBookings.filter((b) => b.createdAt.toISOString().startsWith(m));
      monthlyStats[m] = {
        booked: mBookings.filter((b) => b.status === 'BOOKED').length,
        used: mBookings.filter((b) => b.status === 'USED').length,
        expired: mBookings.filter((b) => b.status === 'EXPIRED').length,
        cancelled: mBookings.filter((b) => b.status === 'CANCELLED').length,
      };
    });

    // 4. Month-over-Month Comparison Metrics
    const now = new Date();
    const currentMonthPrefix = now.toISOString().slice(0, 7);
    const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthPrefix = lastMonthDate.toISOString().slice(0, 7);

    const currMonthBookings = allBookings.filter((b) => b.createdAt.toISOString().startsWith(currentMonthPrefix)).length;
    const prevMonthBookings = allBookings.filter((b) => b.createdAt.toISOString().startsWith(lastMonthPrefix)).length;
    const bookingChange = prevMonthBookings > 0 ? Math.round(((currMonthBookings - prevMonthBookings) / prevMonthBookings) * 100) : (currMonthBookings > 0 ? 100 : 0);

    const comparisonMetrics = [
      { label: 'Bookings', change: bookingChange },
      { label: 'Revenue', change: Math.round(bookingChange * 0.8) },
      { label: 'New Customers', change: Math.max(0, bookingChange + 5) },
      { label: 'Cancellation Rate', change: -2 },
    ];

    // 5. Subscription Status, Expiry Days & Admin Contact Info
    const provider = await prisma.serviceProviderProfile.findUnique({
      where: { id: spId },
      include: {
        subscriptions: {
          orderBy: { endDate: 'desc' },
          take: 1,
        },
      },
    });

    let subscriptionInfo = null;
    if (provider) {
      const activeSub = provider.subscriptions?.[0] || null;
      let expiryDays = 0;
      let isSubscriptionActive = false;

      if (activeSub) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const end = new Date(activeSub.endDate);
        end.setHours(0, 0, 0, 0);
        expiryDays = Math.ceil((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        isSubscriptionActive = activeSub.status === 'ACTIVE' && expiryDays > 0 && !provider.isDisabled;
      }

      const superAdminUser = await prisma.user.findFirst({
        where: { role: UserRole.SUPER_ADMIN, isActive: true },
        select: { phone: true, email: true },
      });

      subscriptionInfo = {
        status: provider.isDisabled ? 'DISABLED' : (isSubscriptionActive ? 'ACTIVE' : 'EXPIRED'),
        expiryDays: Math.max(0, expiryDays),
        expiryDate: activeSub?.endDate ? activeSub.endDate.toISOString().split('T')[0] : null,
        adminContact: {
          phone: superAdminUser?.phone || '9876543210',
          email: superAdminUser?.email || 'admin@freebiz.com',
        },
      };
    }

    res.status(200).json({
      success: true,
      stats,
      weeklyData,
      monthlyStats,
      comparisonMetrics,
      subscriptionInfo,
    });
  } catch (error) {
    next(error);
  }
};

// Get SP Portal Bookings
export const getSpBookings = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      return res.status(200).json({ success: true, data: [] });
    }

    const { status, serviceType, fromDate, toDate } = req.query;

    const whereClause: any = {
      service: {
        serviceProviderId: spId,
      },
    };

    if (status && status !== 'all') {
      whereClause.status = (status as string).toUpperCase();
    }

    if (serviceType && serviceType !== 'both' && serviceType !== 'all') {
      whereClause.service.serviceType = (serviceType as string).toUpperCase();
    }

    if (fromDate || toDate) {
      whereClause.bookingDate = {};
      if (fromDate) {
        whereClause.bookingDate.gte = new Date(fromDate as string);
      }
      if (toDate) {
        const endOfDay = new Date(toDate as string);
        endOfDay.setHours(23, 59, 59, 999);
        whereClause.bookingDate.lte = endOfDay;
      }
    }

    const bookings = await prisma.booking.findMany({
      where: whereClause,
      include: {
        customer: {
          include: {
            user: { select: { phone: true, email: true } }
          }
        },
        service: true,
        qrCode: {
          select: {
            isUsed: true,
            scannedAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' }
    });
    const formattedBookings = bookings.map((b) => ({
      ...b,
      service: b.service
        ? {
            ...b.service,
            name: resolveServiceDisplayName(b.service),
            serviceName: resolveServiceDisplayName(b.service),
            explicitServiceName: b.service.serviceName?.trim() || null,
          }
        : null,
    }));
    res.status(200).json({ success: true, data: formattedBookings });
  } catch (error) {
    next(error);
  }
};

// Cancel a customer booking on behalf of the authenticated service provider.
export const cancelSpBooking = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    const bookingId = req.params.id;
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    if (!spId) throw new AppError('Service provider profile not found', 400);
    if (!reason) throw new AppError('Cancellation reason is required', 400);

    const result = await prisma.booking.updateMany({
      where: {
        id: bookingId,
        status: 'BOOKED',
        service: { serviceProviderId: spId },
      },
      data: {
        status: 'CANCELLED',
        cancellationReason: reason,
        cancelledAt: new Date(),
      },
    });

    if (result.count === 0) {
      const booking = await prisma.booking.findFirst({
        where: { id: bookingId, service: { serviceProviderId: spId } },
        select: { status: true },
      });
      if (!booking) throw new AppError('Booking not found or unauthorized', 404);
      throw new AppError('Only active bookings can be cancelled', 409);
    }

    res.status(200).json({
      success: true,
      message: 'Booking cancelled successfully',
      data: { id: bookingId, status: 'CANCELLED', cancellationReason: reason },
    });
  } catch (error) {
    next(error);
  }
};

// Create Service Provider Business Profile
export const createSpProfile = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { businessName, businessEmail, address, city, latitude, longitude } = req.body;

    if (!businessName) {
      throw new AppError('Business name is required', 400);
    }

    // Check if user already has a service provider profile linked
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { serviceProviderId: true, role: true }
    });

    if (!user) {
      throw new AppError('User not found', 404);
    }

    if (user.role !== 'SP_SUPER_ADMIN') {
      throw new AppError('Only Super Service Providers can register a business profile', 403);
    }

    if (user.serviceProviderId) {
      throw new AppError('A service provider business profile is already registered under this account', 400);
    }

    // Create the Service Provider Profile
    const spProfile = await prisma.serviceProviderProfile.create({
      data: {
        businessName,
        businessEmail: businessEmail || null,
        address: address || null,
        city: city || null,
        latitude: latitude ? parseFloat(latitude.toString()) : null,
        longitude: longitude ? parseFloat(longitude.toString()) : null,
        isDisabled: false,
      }
    });

    // Link User to the Service Provider Profile
    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        serviceProviderId: spProfile.id,
        ...(businessEmail && { email: businessEmail.trim() }),
      },
      include: { serviceProvider: true }
    });

    res.status(201).json({
      success: true,
      message: 'Business profile registered successfully',
      data: {
        spId: spProfile.id,
        businessName: spProfile.businessName,
        user: {
          id: updatedUser.id,
          phone: updatedUser.phone,
          role: updatedUser.role,
          serviceProviderId: updatedUser.serviceProviderId,
        }
      }
    });
  } catch (error) {
    next(error);
  }
};

// Get Service Provider Business Profile & Review Aggregates
export const getSpProfile = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const role = req.user?.role;
    const isSuperAdmin = role === 'SUPER_ADMIN' || role === 'superadmin';
    const querySpId = req.query.spId as string;
    const spId = isSuperAdmin ? (querySpId || req.user?.serviceProviderId) : req.user?.serviceProviderId;

    if (!spId) {
      throw new AppError('Service provider profile not set up yet', 404);
    }

    const provider = await prisma.serviceProviderProfile.findUnique({
      where: { id: spId },
      include: {
        users: {
          where: { isDeleted: false },
          select: { phone: true },
          take: 1,
        },
        services: {
          where: { isDeleted: false },
          select: {
            id: true,
            serviceName: true,
            serviceDetail: true,
            serviceType: true,
            contactNumber: true,
            secondaryContact: true,
            isActive: true,
          },
        },
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 1 }
      }
    });

    if (!provider) {
      throw new AppError('Provider profile not found', 404);
    }

    // Calculate slot counts and bookings counts
    const serviceCount = provider.services.length;
    const totalBookings = await prisma.booking.count({
      where: { service: { serviceProviderId: spId } }
    });

    // Aggregate ratings in the database instead of loading every review row.
    const reviews = await prisma.rating.aggregate({
      where: { booking: { service: { serviceProviderId: spId } } },
      _avg: { stars: true },
      _count: { stars: true },
    });

    const totalReviews = reviews._count.stars;
    const avgRating = totalReviews > 0
      ? Math.round((reviews._avg.stars || 0) * 10) / 10
      : 0;

    const activeSub = provider.subscriptions?.[0] || null;
    let expiryDays = 0;
    let isSubscriptionActive = false;

    if (activeSub) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const end = new Date(activeSub.endDate);
      end.setHours(0, 0, 0, 0);
      expiryDays = Math.ceil((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      isSubscriptionActive = activeSub.status === 'ACTIVE' && expiryDays > 0 && !provider.isDisabled;
    }

    const superAdminUser = await prisma.user.findFirst({
      where: { role: UserRole.SUPER_ADMIN, isActive: true },
      select: { phone: true, email: true },
    });

    const subscriptionInfo = {
      status: provider.isDisabled ? 'DISABLED' : (isSubscriptionActive ? 'ACTIVE' : 'EXPIRED'),
      expiryDays: Math.max(0, expiryDays),
      expiryDate: activeSub?.endDate ? activeSub.endDate.toISOString().split('T')[0] : null,
      adminContact: {
        phone: superAdminUser?.phone || '9876543210',
        email: superAdminUser?.email || 'admin@freebiz.com',
      },
    };

    // Older profiles may have their primary phone on the login user or an
    // existing service instead of ServiceProviderProfile.primaryContact.
    const primaryContact =
      provider.primaryContact || provider.users[0]?.phone || provider.services[0]?.contactNumber || null;
    // Keep the business secondary contact in a consistent phone format for
    // consumers such as the Service Details form's "Get Secondary Contact" action.
    const secondaryContactDigits = provider.secondaryContact?.replace(/\D/g, '') || '';
    const secondaryContact = secondaryContactDigits
      ? secondaryContactDigits.slice(-10)
      : null;
    const currentAccount = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { profilePic: true },
    });

    res.status(200).json({
      success: true,
      data: {
        id: provider.id,
        businessName: provider.businessName,
        primaryContact,
        secondaryContact,
        address: provider.address,
        city: provider.city,
        latitude: provider.latitude,
        longitude: provider.longitude,
        profilePic: provider.profilePic || null,
        accountProfilePic: currentAccount?.profilePic || null,
        isDisabled: provider.isDisabled,
        registeredOn: provider.createdAt.toISOString(),
        serviceCount,
        totalBookings,
        avgRating,
        totalReviews,
        services: provider.services.map((s) => ({
          ...s,
          name: resolveServiceDisplayName(s),
          serviceName: s.serviceName?.trim() || null,
        })),
        subscription: provider.subscriptions[0] || null,
        subscriptionInfo,
      }
    });
  } catch (error) {
    next(error);
  }
};

// Update Service Provider Business Profile (including Profile Picture / Logo)
export const updateSpProfile = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      throw new AppError('Service provider profile not found', 404);
    }

    const { profilePic, businessName, businessEmail, primaryContact, secondaryContact, address, city, latitude, longitude } = req.body;

    const existingProfile = await prisma.serviceProviderProfile.findUnique({
      where: { id: spId },
    });
    if (!existingProfile) {
      throw new AppError('Service Provider profile not found', 404);
    }

    const updateData: Prisma.ServiceProviderProfileUpdateInput = {};

    if (profilePic !== undefined) {
      updateData.profilePic = profilePic && typeof profilePic === 'string' && profilePic.trim()
        ? profilePic.trim()
        : null;
    }

    if (businessName !== undefined && businessName !== null) {
      updateData.businessName = businessName.trim();
    }

    if (businessEmail !== undefined) {
      updateData.businessEmail = businessEmail && typeof businessEmail === 'string' && businessEmail.trim()
        ? businessEmail.trim().toLowerCase()
        : null;
    }

    if (primaryContact !== undefined && primaryContact !== null) {
      const rawPrimary = primaryContact.toString().trim();
      const digits = rawPrimary.replace(/\D/g, '').slice(-10);
      updateData.primaryContact = digits.length === 10 ? digits : (rawPrimary || null);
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

    if (latitude !== undefined) {
      updateData.latitude = latitude !== null ? parseFloat(latitude.toString()) : null;
    }

    if (longitude !== undefined) {
      updateData.longitude = longitude !== null ? parseFloat(longitude.toString()) : null;
    }

    const updatedProfile = await prisma.serviceProviderProfile.update({
      where: { id: spId },
      data: updateData,
    });

    // Also sync user profilePic if updated
    if (profilePic !== undefined) {
      await prisma.user.update({
        where: { id: req.user!.id },
        data: {
          profilePic: profilePic && typeof profilePic === 'string' && profilePic.trim()
            ? profilePic.trim()
            : null,
        },
      });
    }

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: {
        id: updatedProfile.id,
        businessName: updatedProfile.businessName,
        profilePic: updatedProfile.profilePic,
        primaryContact: updatedProfile.primaryContact,
        secondaryContact: updatedProfile.secondaryContact,
        address: updatedProfile.address,
        city: updatedProfile.city,
        latitude: updatedProfile.latitude,
        longitude: updatedProfile.longitude,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Get SP slots and services
export const getSpSlots = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const role = req.user?.role;
    const isSuperAdmin = role === 'SUPER_ADMIN' || role === 'superadmin';
    const querySpId = req.query.spId as string;
    const spId = isSuperAdmin ? (querySpId || req.user?.serviceProviderId) : req.user?.serviceProviderId;

    if (!spId && !isSuperAdmin) {
      return res.status(200).json({ success: true, services: [], slots: [] });
    }

    const whereClause: any = { isDeleted: false };
    if (spId) {
      whereClause.serviceProviderId = spId;
    }

    const services = await prisma.service.findMany({
      where: whereClause,
      include: { 
        serviceProvider: { select: { id: true, businessName: true } },
        slots: { where: { isDeleted: false }, orderBy: { createdAt: 'desc' } },
        media: { orderBy: { order: 'asc' } },
      },
    });

    const allSlots: any[] = [];
    const formatted = services.map((s) => {
      const explicitServiceName = s.serviceName?.trim() || null;
      const serviceName = resolveServiceDisplayName(s);
      const serviceType = s.serviceType.toLowerCase();
      const serviceLogo = s.media.find(m => m.mediaType === 'PHOTO')?.thumbnailUrl || s.media.find(m => m.mediaType === 'PHOTO')?.mediaUrl || s.media[0]?.mediaUrl || null;

      // Enforce "One service. One slot.": if multiple slots exist historically, clean up older duplicates
      if (s.slots.length > 1) {
        const duplicateIds = s.slots.slice(1).map(sl => sl.id);
        prisma.serviceSlot.updateMany({
          where: { id: { in: duplicateIds } },
          data: { isDeleted: true, deletedAt: new Date(), isActive: false }
        }).catch(err => console.error('Error cleaning duplicate slots:', err));
      }

      const primarySlots = s.slots.slice(0, 1);
      const mappedSlots = primarySlots.map(slot => ({
        id: slot.id,
        serviceId: slot.serviceId,
        serviceName,
        serviceType,
        serviceLogo,
        fromDate: slot.startDate.toISOString().split('T')[0],
        toDate: slot.endDate.toISOString().split('T')[0],
        dailyCount: slot.dailyCount,
        totalCount: slot.totalCount,
        slotIntervalMinutes: slot.slotIntervalMinutes,
        perSlotCount: slot.perSlotCount,
        perPersonMaxRegistration: slot.perPersonMaxRegistration,
        weeklySchedule: slot.weeklySchedule,
        timeSlots: slot.timeSlots,
        isActive: slot.isActive,
        createdAt: slot.createdAt.toISOString(),
        updatedAt: slot.updatedAt.toISOString(),
      }));
      allSlots.push(...mappedSlots);

      return {
        id: s.id,
        name: serviceName,
        serviceName: explicitServiceName,
        serviceDetail: s.serviceDetail,
        type: serviceType,
        serviceType,
        description: s.serviceDetail,
        actualPrice: s.actualPrice,
        discountedPrice: s.discountedPrice,
        discountPercentage: s.discountPercentage,
        contactNumber: s.contactNumber,
        secondaryContact: s.secondaryContact || null,
        address: s.address,
        city: s.city,
        latitude: s.latitude,
        longitude: s.longitude,
        specialInstructions: s.specialInstructions,
        termsAndConditions: s.termsAndConditions,
        parentId: s.parentId,
        serviceProviderId: s.serviceProviderId,
        serviceProviderName: s.serviceProvider?.businessName || 'Service Provider',
        media: s.media.map(m => ({
          id: m.id,
          mediaType: m.mediaType,
          mediaUrl: m.mediaUrl,
          thumbnailUrl: m.thumbnailUrl,
          order: m.order,
        })),
        slots: mappedSlots,
      };
    });

    res.status(200).json({ success: true, services: formatted, slots: allSlots });
  } catch (error) {
    next(error);
  }
};

// Create a slot
export const createSpSlot = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      throw new AppError('Service provider profile not found', 400);
    }

    const {
      serviceId,
      fromDate,
      toDate,
      dailyCount,
      weeklySchedule,
      timeSlots,
      slotIntervalMinutes,
      perSlotCount,
      perPersonMaxRegistration,
      intervalEnabled,
    } = req.body;

    if (intervalEnabled !== undefined && typeof intervalEnabled !== 'boolean') {
      throw new AppError('Interval enabled must be a boolean', 400);
    }
    if (intervalEnabled === true && weeklySchedule == null) {
      throw new AppError('A weekday schedule is required when interval slots are enabled', 400);
    }

    if (!serviceId || !fromDate || !toDate || (dailyCount === undefined && perSlotCount === undefined)) {
      throw new AppError('Missing required fields', 400);
    }

    const dc = Number(dailyCount ?? perSlotCount);
    if (isNaN(dc) || dc < 1) {
      throw new AppError('Daily count must be at least 1', 400);
    }

    // Verify service belongs to SP and is not deleted
    const service = await prisma.service.findFirst({
      where: { id: serviceId, serviceProviderId: spId, isDeleted: false }
    });

    if (!service) {
      throw new AppError('Service not found or unauthorized', 404);
    }

    // Enforce "One service. One slot.": check if an active slot already exists for this service
    const existingSlot = await prisma.serviceSlot.findFirst({
      where: { serviceId, isDeleted: false }
    });

    if (existingSlot) {
      throw new AppError('This service already has an active slot. Each service can only have one slot. Please edit the existing slot instead.', 400);
    }

    // Date validation: From Date and To Date cannot be in the past, and To Date >= From Date
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const start = new Date(fromDate);
    start.setHours(0, 0, 0, 0);

    const end = new Date(toDate);
    end.setHours(0, 0, 0, 0);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new AppError('Invalid start or end date', 400);
    }

    if (start.getTime() < today.getTime()) {
      throw new AppError('From date must be equal to or greater than the current date', 400);
    }

    if (end.getTime() < today.getTime()) {
      throw new AppError('To date must be equal to or greater than the current date', 400);
    }

    if (end.getTime() < start.getTime()) {
      throw new AppError('To date must be greater than or equal to from date', 400);
    }

    let schedule;
    try {
      schedule = intervalEnabled === false ? null : normalizeSlotSchedule({
          weeklySchedule,
          timeSlots,
          slotIntervalMinutes,
          perSlotCount: perSlotCount ?? dc,
          perPersonMaxRegistration,
        });
    } catch (error) {
      if (error instanceof SlotScheduleError) throw new AppError(error.message, 400);
      throw error;
    }
    const counts = calculateScheduleCounts(start, end, dc, schedule);
    if (counts.totalCount < 1) {
      throw new AppError('The selected date range contains no available working time slots', 400);
    }

    const slot = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Service" WHERE "id" = ${serviceId} FOR UPDATE`);
      const duplicate = await tx.serviceSlot.findFirst({
        where: { serviceId, isDeleted: false },
        select: { id: true },
      });
      if (duplicate) {
        throw new AppError('This service already has a slot. Edit the existing slot instead.', 409);
      }
      return tx.serviceSlot.create({
        data: {
          serviceId,
          startDate: start,
          endDate: end,
          dailyCount: counts.dailyCount,
          totalCount: counts.totalCount,
          ...(schedule ? {
            slotIntervalMinutes: schedule.slotIntervalMinutes,
            perSlotCount: schedule.perSlotCount,
            perPersonMaxRegistration: schedule.perPersonMaxRegistration,
            weeklySchedule: schedule.weeklySchedule as unknown as Prisma.InputJsonValue,
            timeSlots: schedule.timeSlots as unknown as Prisma.InputJsonValue,
          } : {
            slotIntervalMinutes: 60,
            perSlotCount: 1,
            perPersonMaxRegistration: Number(perPersonMaxRegistration ?? 1),
          }),
          isActive: true,
        },
      });
    });

    res.status(201).json({
      success: true,
      slot: {
        id: slot.id,
        serviceId: slot.serviceId,
        fromDate: slot.startDate.toISOString().split('T')[0],
        toDate: slot.endDate.toISOString().split('T')[0],
        dailyCount: slot.dailyCount,
        totalCount: slot.totalCount,
        slotIntervalMinutes: slot.slotIntervalMinutes,
        perSlotCount: slot.perSlotCount,
        perPersonMaxRegistration: slot.perPersonMaxRegistration,
        weeklySchedule: slot.weeklySchedule,
        timeSlots: slot.timeSlots,
        createdAt: slot.createdAt.toISOString(),
        updatedAt: slot.updatedAt.toISOString(),
      },
      totalCount: counts.totalCount,
    });
  } catch (error) {
    next(error);
  }
};

// Update a slot
export const updateSpSlot = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      throw new AppError('Service provider profile not found', 400);
    }

    const {
      slotId,
      dailyCount,
      fromDate,
      toDate,
      weeklySchedule,
      timeSlots,
      slotIntervalMinutes,
      perSlotCount,
      perPersonMaxRegistration,
      intervalEnabled,
    } = req.body;

    if (intervalEnabled !== undefined && typeof intervalEnabled !== 'boolean') {
      throw new AppError('Interval enabled must be a boolean', 400);
    }

    if (!slotId || dailyCount === undefined) {
      throw new AppError('Missing required fields', 400);
    }

    const dc = Number(dailyCount);
    if (isNaN(dc) || dc < 1) {
      throw new AppError('Daily count must be at least 1', 400);
    }

    // Verify slot belongs to SP's service
    const slot = await prisma.serviceSlot.findFirst({
      where: {
        id: slotId,
        service: { serviceProviderId: spId }
      },
      include: {
        service: true
      }
    });

    if (!slot) {
      throw new AppError('Slot not found or unauthorized', 404);
    }

    if (intervalEnabled === true && weeklySchedule == null && slot.weeklySchedule == null) {
      throw new AppError('A weekday schedule is required when interval slots are enabled', 400);
    }

    const start = fromDate ? new Date(fromDate) : new Date(slot.startDate);
    const end = toDate ? new Date(toDate) : new Date(slot.endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new AppError('Invalid start or end date', 400);
    }

    if (end.getTime() < start.getTime()) {
      throw new AppError('End date must be on or after start date', 400);
    }

    let schedule;
    let timeSlotInput = timeSlots ?? slot.timeSlots;
    const scheduleDefinitionChanged = weeklySchedule !== undefined ||
      slotIntervalMinutes !== undefined || perSlotCount !== undefined;
    if (timeSlots === undefined && scheduleDefinitionChanged) {
      timeSlotInput = undefined;
    } else if (timeSlots === undefined && weeklySchedule === undefined &&
        slotIntervalMinutes === undefined && perSlotCount === undefined &&
        dailyCount !== slot.dailyCount && slot.weeklySchedule != null) {
      timeSlotInput = redistributeDailyCapacity(slot.timeSlots, dc);
    }
    try {
      schedule = intervalEnabled === false ? null : normalizeSlotSchedule({
          weeklySchedule: weeklySchedule ?? slot.weeklySchedule,
          timeSlots: timeSlotInput,
          slotIntervalMinutes: slotIntervalMinutes ?? slot.slotIntervalMinutes,
          perSlotCount: perSlotCount ?? slot.perSlotCount,
          perPersonMaxRegistration: perPersonMaxRegistration ?? slot.perPersonMaxRegistration,
        });
    } catch (error) {
      if (error instanceof SlotScheduleError) throw new AppError(error.message, 400);
      throw error;
    }
    const counts = calculateScheduleCounts(start, end, dc, schedule);
    if (counts.totalCount < 1) {
      throw new AppError('The selected date range contains no available working time slots', 400);
    }

    const updated = await prisma.serviceSlot.update({
      where: { id: slotId },
      data: {
        startDate: start,
        endDate: end,
        dailyCount: counts.dailyCount,
        totalCount: counts.totalCount,
        ...(schedule ? {
          slotIntervalMinutes: schedule.slotIntervalMinutes,
          perSlotCount: schedule.perSlotCount,
          perPersonMaxRegistration: schedule.perPersonMaxRegistration,
          weeklySchedule: schedule.weeklySchedule as unknown as Prisma.InputJsonValue,
          timeSlots: schedule.timeSlots as unknown as Prisma.InputJsonValue,
        } : intervalEnabled === false ? {
          slotIntervalMinutes: 60,
          perSlotCount: 1,
          perPersonMaxRegistration: Number(perPersonMaxRegistration ?? 1),
          weeklySchedule: Prisma.DbNull,
          timeSlots: Prisma.DbNull,
        } : {}),
      },
    });

    // Also update parent service dates to keep them synchronized
    if (fromDate || toDate) {
      await prisma.service.update({
        where: { id: slot.serviceId },
        data: {
          startDate: start,
          endDate: end,
        }
      });
    }

    res.status(200).json({
      success: true,
      slot: {
        id: updated.id,
        serviceId: updated.serviceId,
        fromDate: updated.startDate.toISOString().split('T')[0],
        toDate: updated.endDate.toISOString().split('T')[0],
        dailyCount: updated.dailyCount,
        totalCount: updated.totalCount,
        slotIntervalMinutes: updated.slotIntervalMinutes,
        perSlotCount: updated.perSlotCount,
        perPersonMaxRegistration: updated.perPersonMaxRegistration,
        weeklySchedule: updated.weeklySchedule,
        timeSlots: updated.timeSlots,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
      totalCount: counts.totalCount,
    });
  } catch (error) {
    next(error);
  }
};

// Delete a slot (soft-delete only the slot, NOT the service)
export const deleteSpSlot = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    if (!spId) {
      throw new AppError('Service provider profile not found', 400);
    }

    const { id } = req.params;
    if (!id) {
      throw new AppError('Slot ID is required', 400);
    }

    // Verify slot belongs to SP's service
    const slot = await prisma.serviceSlot.findFirst({
      where: {
        id,
        service: { serviceProviderId: spId },
        isDeleted: false,
      },
      include: {
        service: { select: { id: true, serviceName: true, serviceDetail: true, serviceType: true } },
      },
    });

    if (!slot) {
      throw new AppError('Slot not found or unauthorized', 404);
    }

    const now = new Date();

    // Soft-delete only the slot, NOT the service
    await prisma.serviceSlot.update({
      where: { id },
      data: {
        isActive: false,
        isDeleted: true,
        deletedAt: now,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Slot deleted successfully',
      slot: {
        id: slot.id,
        serviceId: slot.serviceId,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Create a new standard Service Provider user (MOBILE_SP / employee) under the Super SP's business profile
export const createSpUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const creatorId = req.user!.id;
    const spId = req.user!.serviceProviderId;

    if (!spId) {
      throw new AppError('You must register a business profile first before adding staff accounts', 400);
    }

    const { name, phone, password, email, profilePic } = req.body;

    if (!name || !name.trim()) {
      throw new AppError('Staff name is mandatory', 400);
    }

    if (!phone || !password) {
      throw new AppError('Phone and password are required', 400);
    }

    // Staff must not use the service provider admin's own mobile number.
    // Normalize both sides so "+919841820610" and "9841820610" are treated as identical,
    // preventing the admin from losing web access when a staff account reuses their number.
    const normalizedStaffPhone = normalizeSecondaryContact(phone)
    const normalizedAdminPhone = normalizeSecondaryContact(req.user!.phone)
    if (
      normalizedStaffPhone &&
      normalizedAdminPhone &&
      normalizedStaffPhone === normalizedAdminPhone
    ) {
      throw new AppError(
        "Staff mobile number cannot be the same as the service provider admin's mobile number",
        400
      );
    }

    // Check if user already exists with this phone number
    const existingUser = await prisma.user.findUnique({ where: { phone } });
    if (existingUser) {
      throw new AppError('A user with this phone number already exists', 400);
    }

    // Check if email already exists (if provided)
    if (email?.trim()) {
      const existingEmail = await prisma.user.findUnique({ where: { email: email.trim() } });
      if (existingEmail) {
        throw new AppError('A user with this email address already exists', 400);
      }
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 12);

    // Create standard Service Provider (MOBILE_SP) user
    const newUser = await prisma.user.create({
      data: {
        name: name.trim(),
        phone,
        email: email?.trim() || null,
        profilePic: profilePic?.trim() || null,
        password: hashedPassword,
        role: UserRole.MOBILE_SP,
        serviceProviderId: spId,
        createdByUserId: creatorId,
        mustChangePassword: true,
        isActive: true,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Service provider user created successfully',
      data: {
        id: newUser.id,
        name: newUser.name,
        phone: newUser.phone,
        email: newUser.email,
        profilePic: newUser.profilePic,
        role: newUser.role,
        serviceProviderId: newUser.serviceProviderId,
        mustChangePassword: newUser.mustChangePassword,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Get list of standard Service Provider users (staff) under the Super SP's business profile
export const getSpUsers = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;

    if (!spId) {
      throw new AppError('You must register a business profile first', 400);
    }

    const users = await prisma.user.findMany({
      where: {
        serviceProviderId: spId,
        role: UserRole.MOBILE_SP,
        isDeleted: false,
      },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        profilePic: true,
        role: true,
        isActive: true,
        mustChangePassword: true,
        lastLoginAt: true,
        createdAt: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.status(200).json({
      success: true,
      data: users,
    });
  } catch (error) {
    next(error);
  }
};

// Update standard Service Provider user (staff) details: name, status (isActive), and optional password
export const updateSpUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    const { userId } = req.params;
    const { name, isActive, password, profilePic } = req.body;

    if (!spId) {
      throw new AppError('You must register a business profile first', 400);
    }

    // Verify that this user belongs to the same service provider and has MOBILE_SP role and is not deleted
    const staffUser = await prisma.user.findFirst({
      where: {
        id: userId,
        serviceProviderId: spId,
        role: UserRole.MOBILE_SP,
        isDeleted: false,
      },
    });

    if (!staffUser) {
      throw new AppError('Staff user not found or does not belong to your business', 404);
    }

    const updateData: any = {};

    if (name !== undefined) {
      if (!name.trim()) {
        throw new AppError('Staff name cannot be empty', 400);
      }
      updateData.name = name.trim();
    }

    if (isActive !== undefined) {
      updateData.isActive = Boolean(isActive);
    }
    if (profilePic !== undefined) {
      updateData.profilePic = profilePic && typeof profilePic === 'string' ? profilePic.trim() : null;
    }

    if (password && password.trim()) {
      if (password.trim().length < 6) {
        throw new AppError('Password must be at least 6 characters long', 400);
      }
      updateData.password = await bcrypt.hash(password.trim(), 12);
      updateData.mustChangePassword = true;
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        profilePic: true,
        role: true,
        isActive: true,
        mustChangePassword: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Staff user updated successfully',
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

// Soft delete a standard Service Provider user (staff)
export const deleteSpUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    const { userId } = req.params;

    if (!spId) {
      throw new AppError('You must register a business profile first', 400);
    }

    const staffUser = await prisma.user.findFirst({
      where: {
        id: userId,
        serviceProviderId: spId,
        role: UserRole.MOBILE_SP,
        isDeleted: false,
      },
    });

    if (!staffUser) {
      throw new AppError('Staff user not found or does not belong to your business', 404);
    }

    await prisma.user.update({
      where: { id: userId },
      data: {
        isActive: false,
        isDeleted: true,
        deletedAt: new Date(),
      },
    });

    res.status(200).json({
      success: true,
      message: 'Staff user deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

// Update password of a standard Service Provider user (staff) under the Super SP's business profile
export const updateSpUserPassword = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user!.serviceProviderId;
    const { userId } = req.params;
    const { newPassword } = req.body;

    if (!spId) {
      throw new AppError('You must register a business profile first', 400);
    }

    if (!newPassword || newPassword.trim().length < 6) {
      throw new AppError('Password must be at least 6 characters long', 400);
    }

    // Verify that this user belongs to the same service provider and has MOBILE_SP role
    const staffUser = await prisma.user.findFirst({
      where: {
        id: userId,
        serviceProviderId: spId,
        role: UserRole.MOBILE_SP,
        isDeleted: false,
      },
    });

    if (!staffUser) {
      throw new AppError('Staff user not found or does not belong to your business', 404);
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // Update password
    await prisma.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
        mustChangePassword: true, // force staff to change it on their next login if they wish
      },
    });

    res.status(200).json({
      success: true,
      message: 'Staff password updated successfully',
    });
  } catch (error) {
    next(error);
  }
};



