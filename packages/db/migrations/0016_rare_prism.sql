CREATE TABLE "weekly_summaries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"week" date NOT NULL,
	"inputs_hash" text NOT NULL,
	"model" text NOT NULL,
	"bullets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekly_summaries_week" UNIQUE("workspace_id","week")
);
--> statement-breakpoint
CREATE TABLE "workspace_categories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	CONSTRAINT "workspace_categories_key" UNIQUE("workspace_id","key")
);
--> statement-breakpoint
ALTER TABLE "action_items" ADD COLUMN "stated_by" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "action_items" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "stated_by" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "weekly_summaries" ADD CONSTRAINT "weekly_summaries_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_categories" ADD CONSTRAINT "workspace_categories_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "weekly_summaries_workspace" ON "weekly_summaries" USING btree ("workspace_id");
--> statement-breakpoint
-- Keep a small vocabulary for existing and future workspaces. Stable keys survive renames.
CREATE FUNCTION seed_workspace_categories() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO workspace_categories (workspace_id, key, name, color) VALUES
    (NEW.workspace_id, 'design', 'Design', '#7c3aed'),
    (NEW.workspace_id, 'engineering', 'Engineering', '#2563eb'),
    (NEW.workspace_id, 'product', 'Product', '#0891b2'),
    (NEW.workspace_id, 'marketing', 'Marketing', '#be185d'),
    (NEW.workspace_id, 'operations', 'Operations', '#a16207'),
    (NEW.workspace_id, 'other', 'Other', '#64748b') ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER workspace_categories_seed AFTER INSERT ON workspace_settings FOR EACH ROW EXECUTE FUNCTION seed_workspace_categories();
--> statement-breakpoint
INSERT INTO workspace_categories (workspace_id, key, name, color)
SELECT s.workspace_id, c.key, c.name, c.color FROM workspace_settings s CROSS JOIN (VALUES
  ('design', 'Design', '#7c3aed'), ('engineering', 'Engineering', '#2563eb'),
  ('product', 'Product', '#0891b2'), ('marketing', 'Marketing', '#be185d'),
  ('operations', 'Operations', '#a16207'), ('other', 'Other', '#64748b')
) AS c(key, name, color) ON CONFLICT DO NOTHING;
