import { PrismaClient } from '@prisma/client';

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
