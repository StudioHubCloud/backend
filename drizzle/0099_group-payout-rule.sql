ALTER TABLE "studio_payout_rule" ADD COLUMN "group_id" integer;--> statement-breakpoint
ALTER TABLE "studio_payout_rule" ADD CONSTRAINT "studio_payout_rule_group_id_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "studio_payout_rule_group_id_index" ON "studio_payout_rule" USING btree ("group_id");