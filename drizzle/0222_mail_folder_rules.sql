CREATE TABLE "mail_folder_rule" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"folder_id" text NOT NULL,
	"sender" text,
	"subject" text,
	"mark_read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_folder_rule_matches" CHECK ("mail_folder_rule"."sender" is not null or "mail_folder_rule"."subject" is not null)
);
--> statement-breakpoint
ALTER TABLE "mail_folder_rule" ADD CONSTRAINT "mail_folder_rule_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_folder_rule" ADD CONSTRAINT "mail_folder_rule_folder_id_mail_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."mail_folder"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_folder_rule_mailbox_idx" ON "mail_folder_rule" USING btree ("mailbox_id","created_at");