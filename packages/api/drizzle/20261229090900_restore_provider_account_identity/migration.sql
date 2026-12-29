-- Establish the new identity key first. Duplicates must be reviewed, never merged.
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_provider_account_id_unique" UNIQUE("provider_id","account_id");--> statement-breakpoint
-- The original issuer migration created a standalone unique index.
DROP INDEX "accounts_issuer_account_id_unique";--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "issuer" DROP NOT NULL;
