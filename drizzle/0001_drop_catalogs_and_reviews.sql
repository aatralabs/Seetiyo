-- Row names now come from the code (src/catalog/engine.js), so the catalogs table goes
ALTER TABLE "catalog_results" DROP CONSTRAINT IF EXISTS "catalog_results_catalog_id_catalogs_id_fk";--> statement-breakpoint
DROP TABLE IF EXISTS "catalogs";--> statement-breakpoint
-- The eight retired rows' saved results
DELETE FROM "catalog_results" WHERE "catalog_id" IN ('ta_dubbed_latest', 'ta_dubbed_series', 'ta_action', 'ta_comedy', 'ta_romance', 'ta_animation_movies', 'ta_animation_series', 'ta_dubbed_animation');--> statement-breakpoint
-- Hand review of dubs was never used: dubs are found automatically
ALTER TABLE "language_classifications" DROP CONSTRAINT IF EXISTS "language_classifications_verified_dub_decided";--> statement-breakpoint
ALTER TABLE "language_classifications" DROP COLUMN "evidence_source";--> statement-breakpoint
ALTER TABLE "language_classifications" DROP COLUMN "reviewed_by";--> statement-breakpoint
ALTER TABLE "language_classifications" DROP COLUMN "reviewed_at";
