-- Rate-limit counts kept their key as written, network address included. They are now kept
-- as a hash keyed with the server's secret (src/api/shared-limits.js): the counts written
-- before go (they would end within the hour anyway).
DELETE FROM "attempt_counts";
--> statement-breakpoint
-- search_fold() uses PostgreSQL's own text functions only: it needs no search path, and
-- fixing it to none means no other schema's function can stand in for one of them
-- (Supabase's security advisor asks for this)
ALTER FUNCTION "search_fold"(text) SET search_path = '';
