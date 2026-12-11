CREATE TABLE "relayer_alerts" (
	"key" text PRIMARY KEY NOT NULL,
	"last_sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relayer_jobs" ADD COLUMN "interval_ledgers" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "relayer_jobs" ADD COLUMN "next_due_ledger" integer;--> statement-breakpoint
ALTER TABLE "relayer_jobs" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "relayer_jobs" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "relayer_jobs_next_due_ledger_idx" ON "relayer_jobs" USING btree ("next_due_ledger");