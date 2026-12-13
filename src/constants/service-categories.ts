import { Prisma, PrismaClient } from '@prisma/client';
import { appTodayUtcDate } from '../utils/helpers';

export interface DefaultServiceCategoryItem {
  name: string;
  description: string;
  sortOrder: number;
}

export const DEFAULT_SERVICE_CATEGORIES: DefaultServiceCategoryItem[] = [
  {
    name: 'Fitness',
    description: 'Gym, Yoga, Zumba, Aerobics, CrossFit, Pilates, Trainer, Karate',
    sortOrder: 1,
  },
  {
    name: 'Beauty',
    description: 'Salon, Parlour, Barber, Makeup, Nails, Mehendi, Facial',
    sortOrder: 2,
  },
  {
    name: 'Wellness',
    description: 'Spa, Massage, Ayurveda, Naturopathy, Meditation',
    sortOrder: 3,
  },
  {
    name: 'Health',
    description: 'Dental, Optician, Physiotherapy, Dermatology, Diagnostics, Nutrition, Homeopathy, Physician',
    sortOrder: 4,
  },
  {
    name: 'Pets',
    description: 'Grooming, Veterinary, Petshop, Kennel',
    sortOrder: 5,
  },
  {
    name: 'Classes',
    description: 'Tuition, Music, Dance, Art, Coding, Robotics, Abacus, Chess, Languages, Coaching',
    sortOrder: 6,
  },
  {
    name: 'Sports',
    description: 'Swimming, Badminton, Cricket, Football, Tennis, Skating, Playzone',
    sortOrder: 7,
  },
  {
    name: 'Kids',
    description: 'Kids play zone, Kids Game park',
    sortOrder: 8,
  },
  {
    name: 'Vehicles',
    description: 'Carwash, Detailing, Mechanic, Tyres',
    sortOrder: 9,
  },
  {
    name: 'Events',
    description: 'Photography, Videography, Decor',
    sortOrder: 10,
  },
  {
    name: 'Professional',
    description: 'Legal, Tax, Finance, Insurance',
    sortOrder: 11,
  },
  {
    name: 'Home',
    description: 'Cleaning, Electrician, Plumber, Carpentry, Appliance',
    sortOrder: 12,
  },
  {
    name: 'Food',
    description: 'Services related to Food',
    sortOrder: 13,
  },
];

/**
 * Ensures all default service categories exist in the database.
 */
export async function ensureDefaultServiceCategories(prisma: PrismaClient): Promise<void> {
  for (const category of DEFAULT_SERVICE_CATEGORIES) {
    await prisma.serviceCategory.upsert({
      where: { name: category.name },
      update: {
        description: category.description,
        sortOrder: category.sortOrder,
        isActive: true,
      },
      create: {
        name: category.name,
        description: category.description,
        sortOrder: category.sortOrder,
        isActive: true,
      },
    });
  }
}

const BLOCKED_JUNK_CATEGORY_TOKENS = new Set([
  'test',
  'testing',
  'tester',
  'dummy',
  'sample',
  'junk',
  'asdf',
  'qwer',
  'qwerty',
  'zxcv',
  'zxcvb',
  'abc',
  'abcd',
  'xyz',
  'none',
  'null',
  'undefined',
  'na',
  'n/a',
]);

/**
 * Normalizes and validates a service category name before persisting it to the DB.
 */
export function validateServiceCategoryName(rawInput: unknown): { name?: string; error?: string } {
  const normalized = typeof rawInput === 'string'
    ? rawInput.trim().replace(/\s+/g, ' ')
    : '';

  if (!normalized) {
    return { error: 'Service category name is required' };
  }
  if (normalized.length < 2 || normalized.length > 40) {
    return { error: 'Service category name must be between 2 and 40 characters' };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9\s&/\-]{1,39}$/.test(normalized)) {
    return {
      error: 'Category name may only contain letters, numbers, spaces, &, /, or -',
    };
  }
  const letterCount = (normalized.match(/[A-Za-z]/g) || []).length;
  if (letterCount < 2) {
    return { error: 'Category name must contain at least 2 letters' };
  }
  if (/(.)\1{3,}/i.test(normalized)) {
    return { error: 'Category name contains invalid repeated characters' };
  }
  if (BLOCKED_JUNK_CATEGORY_TOKENS.has(normalized.toLowerCase())) {
    return { error: 'Please enter a valid business category name' };
  }

  return { name: normalized };
}

/**
 * Returns core Prisma AND conditions for currently active, non-deleted, non-expired public in-person services.
 */
export function buildActivePublicServiceConditions(
  todayDate: Date = appTodayUtcDate(),
): Prisma.ServiceWhereInput[] {
  return [
    {
      isActive: true,
      isDeleted: false,
      serviceMode: 'IN_PERSON',
    },
    {
      OR: [{ endDate: null }, { endDate: { gte: todayDate } }],
    },
    {
      OR: [{ startDate: null }, { startDate: { lte: todayDate } }],
    },
    // Exclude services whose configured slots have all expired or been deactivated;
    // services with no configured slots yet remain bookable via auto-provisioning.
    {
      OR: [
        { slots: { none: { isDeleted: false } } },
        {
          slots: {
            some: {
              isActive: true,
              isDeleted: false,
              startDate: { lte: todayDate },
              endDate: { gte: todayDate },
            },
          },
        },
      ],
    },
    {
      serviceProvider: {
        isDisabled: false,
        OR: [
          { subscriptions: { none: {} } },
          {
            subscriptions: {
              some: {
                status: 'ACTIVE',
                startDate: { lte: todayDate },
                endDate: { gte: todayDate },
              },
            },
          },
        ],
      },
    },
  ];
}

/**
 * Builds the Prisma filter for currently active, non-deleted, non-expired public in-person services.
 */
export function buildActivePublicServiceWhere(serviceType?: string): Prisma.ServiceWhereInput {
  const requestedType = String(serviceType ?? '').trim().toUpperCase();
  const normalizedType =
    requestedType === 'DEAL' || requestedType === 'DISCOUNT'
      ? 'DISCOUNTED'
      : requestedType;

  const where: Prisma.ServiceWhereInput = {
    AND: buildActivePublicServiceConditions(),
  };

  if (normalizedType === 'FREE' || normalizedType === 'DISCOUNTED') {
    where.serviceType = normalizedType;
  }

  return where;
}
