CREATE TABLE "dub_changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dub_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title_id" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"media_type" text NOT NULL,
	"title" text NOT NULL,
	"year" smallint,
	"language" text,
	"shown" boolean NOT NULL,
	"source" text NOT NULL,
	"reason" text NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dub_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dub_detections" ADD COLUMN "shown_since" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "dub_changes_changed_at_idx" ON "dub_changes" USING btree ("changed_at");--> statement-breakpoint
CREATE INDEX "dub_changes_title_id_idx" ON "dub_changes" USING btree ("title_id");