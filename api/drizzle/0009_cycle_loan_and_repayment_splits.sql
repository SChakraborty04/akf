ALTER TABLE "cycles" RENAME COLUMN "total_repayments" TO "total_repayments_interest";--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_number_of_loans" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "total_repayments_principal" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_cycle" RENAME COLUMN "total_repayments" TO "total_repayments_interest";--> statement-breakpoint
ALTER TABLE "member_cycle" ADD COLUMN IF NOT EXISTS "total_number_of_loans" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_cycle" ADD COLUMN IF NOT EXISTS "total_repayments_principal" integer DEFAULT 0 NOT NULL;
