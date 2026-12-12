-- Make ServiceCategory description optional for custom categories added by Super Admin
ALTER TABLE "ServiceCategory" ALTER COLUMN "description" DROP NOT NULL;

-- Create many-to-many join table for multiple Service Categories per Service Provider
CREATE TABLE IF NOT EXISTS "_ProviderServiceCategories" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "_ProviderServiceCategories_AB_unique" ON "_ProviderServiceCategories"("A", "B");
CREATE INDEX IF NOT EXISTS "_ProviderServiceCategories_B_index" ON "_ProviderServiceCategories"("B");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = '_ProviderServiceCategories_A_fkey'
    ) THEN
        ALTER TABLE "_ProviderServiceCategories"
        ADD CONSTRAINT "_ProviderServiceCategories_A_fkey"
        FOREIGN KEY ("A") REFERENCES "ServiceCategory"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = '_ProviderServiceCategories_B_fkey'
    ) THEN
        ALTER TABLE "_ProviderServiceCategories"
        ADD CONSTRAINT "_ProviderServiceCategories_B_fkey"
        FOREIGN KEY ("B") REFERENCES "ServiceProviderProfile"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- Backfill existing single category selection into the multi-category join table
INSERT INTO "_ProviderServiceCategories" ("A", "B")
SELECT "serviceCategoryId", "id"
FROM "ServiceProviderProfile"
WHERE "serviceCategoryId" IS NOT NULL
ON CONFLICT ("A", "B") DO NOTHING;
