CREATE TABLE "job_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"error_message" text
);
--> statement-breakpoint
ALTER TABLE "job_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "usage_counts" (
	"id" text PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"event" text NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_counts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "job_runs_completed_at_idx" ON "job_runs" USING btree ("completed_at");--> statement-breakpoint
CREATE INDEX "usage_counts_day_idx" ON "usage_counts" USING btree ("day");