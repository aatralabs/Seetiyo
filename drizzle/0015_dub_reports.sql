CREATE TABLE "dub_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"says" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dub_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dub_reports" ADD CONSTRAINT "dub_reports_title_id_titles_id_fk" FOREIGN KEY ("title_id") REFERENCES "public"."titles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dub_reports_title_id_idx" ON "dub_reports" USING btree ("title_id");