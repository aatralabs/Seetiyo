-- The whole database Seetiyo needs, in one step: what a new server's first start builds.
-- Later changes come as migrations after this one (npm run db:generate).
--
-- Written by hand around what drizzle-kit generated from src/db/schema.js: the search function
-- before the tables (two of them compute a column with it), and the search index after them.
--
-- Search that ignores case, accents, spaces and punctuation: "bahubali" finds "Bāhubali",
-- "kgf" finds "K.G.F", "spiderman" finds "Spider-Man".
--
-- search_fold(): lower case; accented Latin letters become plain ones (the long list below is
-- every such letter, upper and lower case); spaces, punctuation and combining accents are
-- removed. Other scripts (Tamil) are left as they are. The stored key and the words someone
-- searches for both go through it, so they always compare like with like.
CREATE OR REPLACE FUNCTION "search_fold"("value" text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT
AS $fold$
  SELECT regexp_replace(
    translate(lower("value"), 'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǦǧǨǩǪǫǬǭǰǴǵǸǹǺǻȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳḀḁḂḃḄḅḆḇḈḉḊḋḌḍḎḏḐḑḒḓḔḕḖḗḘḙḚḛḜḝḞḟḠḡḢḣḤḥḦḧḨḩḪḫḬḭḮḯḰḱḲḳḴḵḶḷḸḹḺḻḼḽḾḿṀṁṂṃṄṅṆṇṈṉṊṋṌṍṎṏṐṑṒṓṔṕṖṗṘṙṚṛṜṝṞṟṠṡṢṣṤṥṦṧṨṩṪṫṬṭṮṯṰṱṲṳṴṵṶṷṸṹṺṻṼṽṾṿẀẁẂẃẄẅẆẇẈẉẊẋẌẍẎẏẐẑẒẓẔẕẖẗẘẙẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặẸẹẺẻẼẽẾếỀềỂểỄễỆệỈỉỊịỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợỤụỦủỨứỪừỬửỮữỰựỲỳỴỵỶỷỸỹøØđĐłŁıħĦŧŦ', 'aaaaaaceeeeiiiinooooouuuuyaaaaaaceeeeiiiinooooouuuuyyaaaaaaccccccccddeeeeeeeeeegggggggghhiiiiiiiiijjkkllllllnnnnnnoooooorrrrrrssssssssttttuuuuuuuuuuuuwwyyyzzzzzzoouuaaiioouuuuuuuuuuaaaaggkkoooojggnnaaaaaaeeeeiiiioooorrrruuuusstthhaaeeooooooooyyaabbbbbbccddddddddddeeeeeeeeeeffgghhhhhhhhhhiiiikkkkkkllllllllmmmmmmnnnnnnnnoooooooopppprrrrrrrrssssssssssttttttttuuuuuuuuuuvvvvwwwwwwwwwwxxxxyyzzzzzzhtwyaaaaaaaaaaaaaaaaaaaaaaaaeeeeeeeeeeeeeeeeiiiioooooooooooooooooooooooouuuuuuuuuuuuuuyyyyyyyyooddllihhtt'),
    '[\s\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E\u00A0-\u00BF\u0300-\u036F\u2010-\u2027]+', '', 'g')
$fold$;
--> statement-breakpoint
-- PostgreSQL fills this in itself, for the rows already stored and every later change
CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attempt_counts" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attempt_counts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_results" (
	"id" text PRIMARY KEY NOT NULL,
	"catalog_id" text NOT NULL,
	"title_id" text NOT NULL,
	"position" integer NOT NULL,
	"sort_score" real,
	"fetched_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "catalogs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" text NOT NULL,
	"priority" integer NOT NULL,
	"is_active" boolean DEFAULT true,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "derived_values" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "derived_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dub_detections" (
	"id" text PRIMARY KEY NOT NULL,
	"tmdb_id" integer NOT NULL,
	"media_type" text NOT NULL,
	"score" real NOT NULL,
	"signals" jsonb NOT NULL,
	"model_version" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dub_detections_score_range" CHECK ("score" >= 0 AND "score" <= 1)
);
--> statement-breakpoint
CREATE TABLE "language_classifications" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"tamil_audio" text NOT NULL,
	"evidence_source" text,
	"last_verified" timestamp,
	"is_verified" boolean DEFAULT false,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "language_classifications_verified_dub_decided" CHECK ("tamil_audio" <> 'dubbed' OR "is_verified" IS NOT TRUE OR ("reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"profile_path" text,
	"known_for" text,
	"popularity" real,
	"birthday" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search_key" text GENERATED ALWAYS AS (search_fold("name")) STORED
);
--> statement-breakpoint
CREATE TABLE "refresh_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"started_at" timestamp,
	"completed_at" timestamp,
	"error_message" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "refresh_queue_kind_unique" UNIQUE("kind")
);
--> statement-breakpoint
CREATE TABLE "remake_checks" (
	"tmdb_id" integer PRIMARY KEY NOT NULL,
	"links_found" integer NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remake_links" (
	"original_tmdb_id" integer NOT NULL,
	"remake_tmdb_id" integer NOT NULL,
	"original_title" text NOT NULL,
	"original_year" integer,
	"original_language" text,
	"remake_title" text NOT NULL,
	"remake_year" integer,
	"remake_language" text,
	"source_tmdb_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remake_links_distinct" CHECK ("original_tmdb_id" <> "remake_tmdb_id")
);
--> statement-breakpoint
CREATE TABLE "saved_links" (
	"id" text PRIMARY KEY NOT NULL,
	"collections_id" text NOT NULL,
	"settings" text NOT NULL,
	"edit_hash" text NOT NULL,
	"code_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_on" date,
	CONSTRAINT "saved_links_collections_id_unique" UNIQUE("collections_id"),
	CONSTRAINT "saved_links_code_key_unique" UNIQUE("code_key")
);
--> statement-breakpoint
CREATE TABLE "streaming_providers" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"logo_path" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "title_details" (
	"title_id" text PRIMARY KEY NOT NULL,
	"extras" jsonb,
	"extras_fresh_until" timestamp with time zone,
	"videos" jsonb,
	"videos_fresh_until" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "title_details" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "title_people" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"person_id" integer NOT NULL,
	"role" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "title_people_role" CHECK ("role" IN ('cast', 'director', 'creator', 'composer'))
);
--> statement-breakpoint
CREATE TABLE "title_source_rankings" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"title_id" text NOT NULL,
	"rank" integer NOT NULL,
	"score" real,
	"snapshot_id" text NOT NULL,
	"captured_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "title_streaming" (
	"title_id" text PRIMARY KEY NOT NULL,
	"providers" jsonb NOT NULL,
	"digital_dates" jsonb NOT NULL,
	"streaming_since" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "title_translations" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"language" text NOT NULL,
	"title" text,
	"overview" text
);
--> statement-breakpoint
CREATE TABLE "titles" (
	"id" text PRIMARY KEY NOT NULL,
	"tmdb_id" integer NOT NULL,
	"title" text NOT NULL,
	"original_title" text,
	"overview" text,
	"release_date" text,
	"vote_average" real,
	"vote_count" integer,
	"popularity" real,
	"tmdb_language" text,
	"media_type" text NOT NULL,
	"status" text,
	"last_aired" text,
	"series_type" text,
	"is_adult" boolean,
	"logo_path" text,
	"imdb_id" text,
	"poster_path" text,
	"backdrop_path" text,
	"genres" text,
	"certification" text,
	"certification_country" text,
	"age_rating" smallint,
	"extras_synced_at" timestamp with time zone,
	"search_key" text GENERATED ALWAYS AS (search_fold("title") || '|' || coalesce(search_fold("original_title"), '')) STORED,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "catalog_results" ADD CONSTRAINT "catalog_results_catalog_id_catalogs_id_fk" FOREIGN KEY ("catalog_id") REFERENCES "public"."catalogs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_results" ADD CONSTRAINT "catalog_results_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "language_classifications" ADD CONSTRAINT "language_classifications_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_details" ADD CONSTRAINT "title_details_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_people" ADD CONSTRAINT "title_people_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_people" ADD CONSTRAINT "title_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_source_rankings" ADD CONSTRAINT "title_source_rankings_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_streaming" ADD CONSTRAINT "title_streaming_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "title_translations" ADD CONSTRAINT "title_translations_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_results_catalog_position_idx" ON "catalog_results" USING btree ("catalog_id","position");--> statement-breakpoint
CREATE INDEX "catalog_results_title_id_idx" ON "catalog_results" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "dub_detections_score_idx" ON "dub_detections" USING btree ("score");--> statement-breakpoint
CREATE UNIQUE INDEX "language_classifications_title_id_unique" ON "language_classifications" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "language_classifications_is_verified_idx" ON "language_classifications" USING btree ("is_verified");--> statement-breakpoint
CREATE UNIQUE INDEX "remake_links_pair_idx" ON "remake_links" USING btree ("original_tmdb_id","remake_tmdb_id");--> statement-breakpoint
CREATE INDEX "remake_links_remake_idx" ON "remake_links" USING btree ("remake_tmdb_id");--> statement-breakpoint
CREATE INDEX "remake_links_source_idx" ON "remake_links" USING btree ("source_tmdb_id");--> statement-breakpoint
CREATE INDEX "title_people_title_id_idx" ON "title_people" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "title_people_person_role_idx" ON "title_people" USING btree ("person_id","role");--> statement-breakpoint
CREATE UNIQUE INDEX "title_source_rankings_source_title_unique" ON "title_source_rankings" USING btree ("source","title_id");--> statement-breakpoint
CREATE INDEX "title_source_rankings_title_id_idx" ON "title_source_rankings" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "title_translations_title_id_idx" ON "title_translations" USING btree ("title_id");--> statement-breakpoint
CREATE INDEX "titles_tmdb_id_idx" ON "titles" USING btree ("tmdb_id");--> statement-breakpoint
CREATE INDEX "titles_imdb_id_idx" ON "titles" USING btree ("imdb_id");--> statement-breakpoint
CREATE INDEX "titles_media_type_idx" ON "titles" USING btree ("media_type");--> statement-breakpoint
-- An index for "contains" searches, so search does not read every title. It needs the pg_trgm
-- extension, which ships with PostgreSQL; where the database user may not install it, the
-- index is skipped and search works as before, only slower on a very large database.
DO $trgm$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "titles_search_key_trgm_idx" ON "titles" USING gin ("search_key" gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Search index skipped, pg_trgm is not available (%). Search still works.', SQLERRM;
END
$trgm$;
