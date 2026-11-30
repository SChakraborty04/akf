ALTER TABLE "member_cycle" ADD COLUMN IF NOT EXISTS "interest_outstanding" integer DEFAULT 0;--> statement-breakpoint
ALTER TABLE "repayments" ALTER COLUMN "loan_id" DROP NOT NULL;

