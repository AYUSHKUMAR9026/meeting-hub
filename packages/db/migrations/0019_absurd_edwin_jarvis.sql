CREATE TABLE "minute_reservations" (
	"workspace_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"month" text NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "minute_reservations_workspace_id_meeting_id_month_pk" PRIMARY KEY("workspace_id","meeting_id","month")
);
--> statement-breakpoint
ALTER TABLE "minute_reservations" ADD CONSTRAINT "minute_reservations_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;