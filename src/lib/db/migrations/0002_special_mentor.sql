CREATE TABLE "treasury_contacts" (
	"smart_account_id" text NOT NULL,
	"address" text NOT NULL,
	"role" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "treasury_contacts_pkey" PRIMARY KEY("smart_account_id","address","role"),
	CONSTRAINT "treasury_contacts_role_check" CHECK ("treasury_contacts"."role" = ANY (ARRAY['guardian'::text, 'signer'::text, 'beneficiary'::text]))
);
--> statement-breakpoint
ALTER TABLE "treasuries" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "treasury_contacts" ADD CONSTRAINT "treasury_contacts_treasury_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."treasuries"("smart_account_id") ON DELETE cascade ON UPDATE no action;