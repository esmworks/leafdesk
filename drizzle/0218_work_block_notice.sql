ALTER TABLE "work_block" ADD COLUMN "notice_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "work_block_notice_idx" ON "work_block" USING btree ("notice_at") WHERE "work_block"."notice_at" is not null;--> statement-breakpoint
-- Blocks still to come are told of their start like those planned from now on.
UPDATE "work_block" SET "notice_at" = "starts_at" WHERE "starts_at" > now();