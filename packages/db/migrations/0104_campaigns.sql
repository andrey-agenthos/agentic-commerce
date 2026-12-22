ALTER TABLE "automation_settings" ALTER COLUMN "quiet_hours" SET DEFAULT '{"sms":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"push":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"whatsapp":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"viber":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]},"email":{"enabled":true,"start":"21:00","end":"08:00","days":[1,2,3,4,5,6,7]}}'::jsonb;--> statement-breakpoint
-- F19.34 / F26 §5.2: the message namespace of the merchant's campaign screens (F19 §8.20).
INSERT INTO "ui_namespace" ("key", "owner_module", "surface", "load") VALUES
  ('campaigns', 'F19', 'dashboard', 'route');
