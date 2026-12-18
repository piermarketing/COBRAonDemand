CREATE TABLE "administrator_users" (
	"id" text PRIMARY KEY NOT NULL,
	"administrator_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "administrators" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"address_lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"phone" text,
	"email" text,
	"website" text,
	"ca_administrator_certificate" text,
	"payment_address_lines" jsonb,
	"branding" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "administrators_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
INSERT INTO "administrators" ("id", "slug", "kind", "name") VALUES ('house', 'cobra-on-demand', 'house', 'COBRA on Demand') ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "carrier_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"event_id" text,
	"plan_id" text,
	"carrier_id" text,
	"action" text NOT NULL,
	"qb_ids" jsonb NOT NULL,
	"effective_date" date NOT NULL,
	"details" jsonb NOT NULL,
	"sent_to" text NOT NULL,
	"channel" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" text
);
--> statement-breakpoint
CREATE TABLE "carriers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"contact_email" text,
	"phone" text,
	"enrollment_method" text DEFAULT 'employer' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "carriers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "lockbox_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"deposit_date" date NOT NULL,
	"item_count" integer NOT NULL,
	"total" integer NOT NULL,
	"matched_count" integer NOT NULL,
	"imported_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lockbox_items" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"company_id" text,
	"reference" text,
	"payer_name" text,
	"check_number" text,
	"amount" integer NOT NULL,
	"postmark_date" date,
	"status" text NOT NULL,
	"invoice_id" text,
	"payment_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"payment_id" text NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"processor_ref" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remittances" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"period" text NOT NULL,
	"payee" text DEFAULT 'employer' NOT NULL,
	"total" integer NOT NULL,
	"payment_count" integer NOT NULL,
	"lines" jsonb NOT NULL,
	"document_id" text,
	"status" text DEFAULT 'pending_payout' NOT NULL,
	"payout_ref" text,
	"paid_at" timestamp with time zone,
	"paid_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_accounts" ADD COLUMN "processor_payment_method_id" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "administrator_id" text DEFAULT 'house' NOT NULL;--> statement-breakpoint
ALTER TABLE "employer_charges" ADD COLUMN "processor_ref" text;--> statement-breakpoint
ALTER TABLE "enrollee_accounts" ADD COLUMN "processor_customer_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "method" text DEFAULT 'card' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payer_name" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "check_number" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "lockbox_item_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "remittance_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "refunded_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "carrier_id" text;--> statement-breakpoint
ALTER TABLE "premium_invoices" ADD COLUMN "reference" text;--> statement-breakpoint
ALTER TABLE "administrator_users" ADD CONSTRAINT "administrator_users_administrator_id_administrators_id_fk" FOREIGN KEY ("administrator_id") REFERENCES "public"."administrators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "administrator_users" ADD CONSTRAINT "administrator_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_updates" ADD CONSTRAINT "carrier_updates_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_updates" ADD CONSTRAINT "carrier_updates_event_id_qualifying_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."qualifying_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_updates" ADD CONSTRAINT "carrier_updates_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carrier_updates" ADD CONSTRAINT "carrier_updates_carrier_id_carriers_id_fk" FOREIGN KEY ("carrier_id") REFERENCES "public"."carriers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lockbox_items" ADD CONSTRAINT "lockbox_items_batch_id_lockbox_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."lockbox_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lockbox_items" ADD CONSTRAINT "lockbox_items_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lockbox_items" ADD CONSTRAINT "lockbox_items_invoice_id_premium_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."premium_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remittances" ADD CONSTRAINT "remittances_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remittances" ADD CONSTRAINT "remittances_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "administrator_users_admin_user" ON "administrator_users" USING btree ("administrator_id","user_id");--> statement-breakpoint
CREATE INDEX "carrier_updates_event" ON "carrier_updates" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lockbox_items_batch_check" ON "lockbox_items" USING btree ("batch_id","check_number","amount");--> statement-breakpoint
CREATE UNIQUE INDEX "remittances_company_period_payee" ON "remittances" USING btree ("company_id","period","payee");--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_administrator_id_administrators_id_fk" FOREIGN KEY ("administrator_id") REFERENCES "public"."administrators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_carrier_id_carriers_id_fk" FOREIGN KEY ("carrier_id") REFERENCES "public"."carriers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "premium_invoices" ADD CONSTRAINT "premium_invoices_reference_unique" UNIQUE("reference");
--> statement-breakpoint
INSERT INTO "carriers" ("id", "name") SELECT gen_random_uuid()::text, "carrier_name" FROM "plans" GROUP BY "carrier_name" ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "plans" SET "carrier_id" = "carriers"."id" FROM "carriers" WHERE "carriers"."name" = "plans"."carrier_name" AND "plans"."carrier_id" IS NULL;
