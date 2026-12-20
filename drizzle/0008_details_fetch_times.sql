-- A details page's stored extras and episode list now say when they came from TMDB (the owner
-- page's oldest TMDB data); a settled title keeps them up to 150 days (src/tmdb/details-store.js).
ALTER TABLE "title_details" ADD COLUMN "extras_fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "title_details" ADD COLUMN "videos_fetched_at" timestamp with time zone;--> statement-breakpoint
-- Those stored before kept no fetch time: counted as fetched the longest they could then stay
-- fresh (8 days for extras, 7 for an episode list) before their fresh_until, as the owner page
-- counted them until now
UPDATE "title_details" SET "extras_fetched_at" = "extras_fresh_until" - interval '8 days' WHERE "extras_fresh_until" IS NOT NULL;--> statement-breakpoint
UPDATE "title_details" SET "videos_fetched_at" = "videos_fresh_until" - interval '7 days' WHERE "videos_fresh_until" IS NOT NULL;
