CREATE TABLE "corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"title_id" text NOT NULL,
	"value" boolean DEFAULT true NOT NULL,
	"title" text NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "corrections" ENABLE ROW LEVEL SECURITY;