CREATE TABLE "personal_access_token" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text DEFAULT 'upt_' NOT NULL,
	"token_hint" text NOT NULL,
	"secret_hash" "bytea" NOT NULL,
	"hash_key_id" text NOT NULL,
	"organization_ids" uuid[],
	"environment_ids" uuid[],
	"permissions" text[],
	"read_only" boolean DEFAULT false NOT NULL,
	"purpose" text DEFAULT 'other' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_used_ip" "inet",
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "personal_access_token_name_length" CHECK (char_length("personal_access_token"."name") BETWEEN 1 AND 100),
	CONSTRAINT "personal_access_token_lifetime" CHECK ("personal_access_token"."expires_at" <= "personal_access_token"."created_at" + interval '365 days')
);
--> statement-breakpoint
ALTER TABLE "personal_access_token" ADD CONSTRAINT "personal_access_token_user_account_id_user_account_id_fk" FOREIGN KEY ("user_account_id") REFERENCES "public"."user_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_access_token_secret_hash_uq" ON "personal_access_token" USING btree ("secret_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_access_token_name_uq" ON "personal_access_token" USING btree ("user_account_id","name") WHERE "personal_access_token"."status" = 'active';--> statement-breakpoint
CREATE INDEX "personal_access_token_user_status_idx" ON "personal_access_token" USING btree ("user_account_id","status");--> statement-breakpoint
CREATE INDEX "personal_access_token_expiry_idx" ON "personal_access_token" USING btree ("expires_at") WHERE "personal_access_token"."status" = 'active';