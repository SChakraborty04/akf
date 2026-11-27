ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "current_balance" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "member_cycle" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE cascade,
	"cycle_id" uuid NOT NULL REFERENCES "cycles"("id") ON DELETE cascade,
	"member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE cascade,
	"total_deposit" integer DEFAULT 0 NOT NULL,
	"total_stamps" integer DEFAULT 0 NOT NULL,
	"total_loan" integer DEFAULT 0 NOT NULL,
	"total_outstanding" integer DEFAULT 0 NOT NULL,
	"total_repayments" integer DEFAULT 0 NOT NULL,
	"current_balance" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "member_cycle_cycle_member_uq" ON "member_cycle" USING btree ("cycle_id","member_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_cycle_group_cycle_idx" ON "member_cycle" USING btree ("group_id","cycle_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "member_cycle_member_idx" ON "member_cycle" USING btree ("member_id");

