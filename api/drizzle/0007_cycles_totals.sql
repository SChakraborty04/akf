ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_deposit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_stamps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_loan" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_outstanding" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_repayments" integer DEFAULT 0 NOT NULL;

