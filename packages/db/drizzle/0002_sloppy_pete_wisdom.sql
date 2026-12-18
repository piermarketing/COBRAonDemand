CREATE TABLE "inbound_emails" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text,
	"message_id" text NOT NULL,
	"from_address" text NOT NULL,
	"to_address" text NOT NULL,
	"subject" text,
	"text_body" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"parsed" jsonb,
	"event_id" text,
	"note" text
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "inbound_token" text;--> statement-breakpoint
UPDATE "companies" SET "inbound_token" = substr(md5(random()::text || "id"), 1, 16) WHERE "inbound_token" IS NULL;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_emails_message" ON "inbound_emails" USING btree ("message_id","to_address");--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_inbound_token_unique" UNIQUE("inbound_token");