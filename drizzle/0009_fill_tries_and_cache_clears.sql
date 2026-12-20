-- The details fill's tries (src/tmdb/details-fill.js) and the edge cache's last clear
-- (src/worker/edge-cache.js); times only, no TMDB data.
CREATE TABLE "cache_clears" (
	"id" text PRIMARY KEY NOT NULL,
	"cleared_at" timestamp with time zone NOT NULL,
	"utc_day" text NOT NULL,
	"india_day" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cache_clears" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "details_fills" (
	"title_id" text PRIMARY KEY NOT NULL,
	"filled_at" timestamp with time zone,
	"tried_at" timestamp with time zone NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"missing" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "details_fills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "details_fills" ADD CONSTRAINT "details_fills_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Titles whose details are already stored count as filled when they were fetched
INSERT INTO "details_fills" ("title_id", "filled_at", "tried_at")
SELECT "title_id", "extras_fetched_at", "extras_fetched_at" FROM "title_details" WHERE "extras_fetched_at" IS NOT NULL
ON CONFLICT DO NOTHING;
