-- CreateTable
CREATE TABLE IF NOT EXISTS "ServiceCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceCategory_name_key" ON "ServiceCategory"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceCategory_isActive_sortOrder_idx" ON "ServiceCategory"("isActive", "sortOrder");

-- AlterTable
ALTER TABLE "ServiceProviderProfile" ADD COLUMN IF NOT EXISTS "serviceCategoryId" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceProviderProfile_serviceCategoryId_idx" ON "ServiceProviderProfile"("serviceCategoryId");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'ServiceProviderProfile_serviceCategoryId_fkey'
    ) THEN
        ALTER TABLE "ServiceProviderProfile"
        ADD CONSTRAINT "ServiceProviderProfile_serviceCategoryId_fkey"
        FOREIGN KEY ("serviceCategoryId") REFERENCES "ServiceCategory"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- Seed default Service Categories for Super Admin SP onboarding
INSERT INTO "ServiceCategory" ("id", "name", "description", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
    (gen_random_uuid()::text, 'Fitness', 'Gym, Yoga, Zumba, Aerobics, CrossFit, Pilates, Trainer, Karate', 1, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Beauty', 'Salon, Parlour, Barber, Makeup, Nails, Mehendi, Facial', 2, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Wellness', 'Spa, Massage, Ayurveda, Naturopathy, Meditation', 3, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Health', 'Dental, Optician, Physiotherapy, Dermatology, Diagnostics, Nutrition, Homeopathy, Physician', 4, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Pets', 'Grooming, Veterinary, Petshop, Kennel', 5, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Classes', 'Tuition, Music, Dance, Art, Coding, Robotics, Abacus, Chess, Languages, Coaching', 6, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Sports', 'Swimming, Badminton, Cricket, Football, Tennis, Skating, Playzone', 7, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Kids', 'Kids play zone, Kids Game park', 8, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Vehicles', 'Carwash, Detailing, Mechanic, Tyres', 9, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Events', 'Photography, Videography, Decor', 10, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Professional', 'Legal, Tax, Finance, Insurance', 11, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Home', 'Cleaning, Electrician, Plumber, Carpentry, Appliance', 12, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Food', 'Services related to Food', 13, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO UPDATE SET
    "description" = EXCLUDED."description",
    "sortOrder" = EXCLUDED."sortOrder",
    "isActive" = true,
    "updatedAt" = CURRENT_TIMESTAMP;
