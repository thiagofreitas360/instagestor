CREATE TABLE "orbihbot_integrations" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_token" text NOT NULL,
	"base_url" text DEFAULT 'https://orbihbot.com' NOT NULL,
	"status" text,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orbihbot_integrations" ADD CONSTRAINT "orbihbot_integrations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;