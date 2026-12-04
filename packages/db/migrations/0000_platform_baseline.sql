-- Platform baseline (M0 bootstrap). Runs as commerce_owner; the three roles of 06 §2.1 must exist.

-- Extensions from 04 §4.3. All four are trusted extensions, so the database owner can create them.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint

-- commerce_app and commerce_platform read and write every table commerce_owner creates from now on,
-- but never run DDL (06 §2.1). RLS still applies to commerce_app on E and O tables (TN-02).
GRANT USAGE ON SCHEMA public TO commerce_app, commerce_platform;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE commerce_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO commerce_app, commerce_platform;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE commerce_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO commerce_app, commerce_platform;
