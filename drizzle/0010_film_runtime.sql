-- A film's running time in its own row: the rows and lists leave out short films by it
-- (isShortFilm in src/catalog/engine.js).
ALTER TABLE "titles" ADD COLUMN "runtime" smallint;--> statement-breakpoint
-- Filled from the details already stored ("128 min"); the syncs keep it from here on
UPDATE "titles" t SET "runtime" = LEAST(substring(d."extras"->>'runtime' from '^\d{1,6}')::int, 32767)
FROM "title_details" d WHERE d."title_id" = t."id" AND t."media_type" = 'movie' AND d."extras"->>'runtime' ~ '^\d';
