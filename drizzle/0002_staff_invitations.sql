CREATE TABLE "staff_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "staff_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "staff_invitations_email_nonblank" CHECK (btrim("staff_invitations"."email") <> ''),
	CONSTRAINT "staff_invitations_token_hash_nonblank" CHECK (btrim("staff_invitations"."token_hash") <> ''),
	CONSTRAINT "staff_invitations_expiration_time" CHECK ("staff_invitations"."expires_at" > "staff_invitations"."created_at"),
	CONSTRAINT "staff_invitations_consumption_time" CHECK ("staff_invitations"."consumed_at" >= "staff_invitations"."created_at" and "staff_invitations"."consumed_at" < "staff_invitations"."expires_at")
);
--> statement-breakpoint
ALTER TABLE "staff_invitations" ADD CONSTRAINT "staff_invitations_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE no action ON UPDATE no action;
