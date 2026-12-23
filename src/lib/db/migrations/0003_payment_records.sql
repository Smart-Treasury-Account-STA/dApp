CREATE TABLE "activity_cursors" (
	"smart_account_id" text NOT NULL,
	"stream" text NOT NULL,
	"ledger" integer NOT NULL,
	"paging_cursor" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"visited_at" timestamp with time zone,
	CONSTRAINT "activity_cursors_pkey" PRIMARY KEY("smart_account_id","stream"),
	CONSTRAINT "activity_cursors_stream_check" CHECK ("activity_cursors"."stream" = ANY (ARRAY['contract'::text, 'transfer'::text])),
	CONSTRAINT "activity_cursors_paging_cursor_check" CHECK ("activity_cursors"."paging_cursor" ~ '^[0-9]{19}-[0-9]{10}$')
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"smart_account_id" text NOT NULL,
	"kind" text NOT NULL,
	"asset" text NOT NULL,
	"recipients" jsonb NOT NULL,
	"amount" numeric(39, 0) NOT NULL,
	"reference" text,
	"intent_id" text,
	"nonce" numeric(20, 0),
	"start_ledger" integer,
	"end_ledger" integer,
	"interval_ledgers" integer,
	"max_executions" integer,
	"plan_frequency" text,
	"plan_first_date" date,
	"status" text NOT NULL,
	"created_tx_hash" text,
	"valid_until" timestamp with time zone,
	"created_by" text,
	"cancelled_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cancel_tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_kind_check" CHECK ("payments"."kind" = ANY (ARRAY['transfer'::text, 'split'::text, 'deferred'::text, 'recurring'::text])),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" = ANY (ARRAY['pending'::text, 'validated'::text, 'failed'::text])),
	CONSTRAINT "payments_plan_frequency_check" CHECK ("payments"."plan_frequency" IS NULL OR "payments"."plan_frequency" = ANY (ARRAY['once'::text, 'weekly'::text, 'monthly'::text]))
);
--> statement-breakpoint
CREATE TABLE "session_epochs" (
	"address" text PRIMARY KEY NOT NULL,
	"epoch" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "treasury_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"smart_account_id" text NOT NULL,
	"kind" text NOT NULL,
	"payment_id" uuid,
	"child_sequence" integer,
	"status" text NOT NULL,
	"action" text,
	"asset" text,
	"amount" numeric(39, 0),
	"counterparty" text,
	"tx_hash" text,
	"ledger" integer,
	"occurred_at" timestamp with time zone NOT NULL,
	"effective_ledger" integer,
	"detail" text,
	"event_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "treasury_activity_kind_check" CHECK ("treasury_activity"."kind" = ANY (ARRAY['payment'::text, 'deposit'::text, 'cancellation'::text, 'change'::text])),
	CONSTRAINT "treasury_activity_status_check" CHECK ("treasury_activity"."status" = ANY (ARRAY['pending'::text, 'validated'::text, 'failed'::text, 'missed'::text, 'cancelled'::text]))
);
--> statement-breakpoint
CREATE TABLE "upcoming_reads" (
	"smart_account_id" text PRIMARY KEY NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"ledger" integer,
	"close_time" timestamp with time zone,
	"intents" jsonb,
	"fetched_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "activity_cursors" ADD CONSTRAINT "activity_cursors_treasury_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."treasuries"("smart_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_treasury_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."treasuries"("smart_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treasury_activity" ADD CONSTRAINT "treasury_activity_treasury_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."treasuries"("smart_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treasury_activity" ADD CONSTRAINT "treasury_activity_payment_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upcoming_reads" ADD CONSTRAINT "upcoming_reads_treasury_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."treasuries"("smart_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_tx_nonce_key" ON "payments" USING btree ("smart_account_id","created_tx_hash","nonce") WHERE "payments"."created_tx_hash" IS NOT NULL AND "payments"."nonce" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_tx_intent_key" ON "payments" USING btree ("smart_account_id","created_tx_hash","intent_id") WHERE "payments"."created_tx_hash" IS NOT NULL AND "payments"."intent_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_nonce_key" ON "payments" USING btree ("smart_account_id","nonce") WHERE "payments"."nonce" IS NOT NULL AND "payments"."status" = 'validated';--> statement-breakpoint
CREATE UNIQUE INDEX "payments_intent_key" ON "payments" USING btree ("smart_account_id","intent_id") WHERE "payments"."intent_id" IS NOT NULL AND "payments"."status" = 'validated';--> statement-breakpoint
CREATE INDEX "payments_live_schedules_idx" ON "payments" USING btree ("smart_account_id") WHERE "payments"."kind" IN ('deferred', 'recurring') AND "payments"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "payments_pending_idx" ON "payments" USING btree ("smart_account_id") WHERE "payments"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_order_key" ON "treasury_activity" USING btree ("payment_id") WHERE "treasury_activity"."kind" = 'payment' AND "treasury_activity"."child_sequence" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_child_key" ON "treasury_activity" USING btree ("payment_id","child_sequence") WHERE "treasury_activity"."kind" = 'payment' AND "treasury_activity"."child_sequence" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_cancellation_key" ON "treasury_activity" USING btree ("payment_id") WHERE "treasury_activity"."kind" = 'cancellation';--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_unread_payment_key" ON "treasury_activity" USING btree ("smart_account_id","event_id") WHERE "treasury_activity"."kind" = 'payment' AND "treasury_activity"."payment_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_deposit_key" ON "treasury_activity" USING btree ("smart_account_id","tx_hash","asset") WHERE "treasury_activity"."kind" = 'deposit';--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_activity_change_key" ON "treasury_activity" USING btree ("smart_account_id","event_id") WHERE "treasury_activity"."kind" = 'change';--> statement-breakpoint
CREATE INDEX "treasury_activity_occurred_at_idx" ON "treasury_activity" USING btree ("smart_account_id","occurred_at" DESC NULLS FIRST);