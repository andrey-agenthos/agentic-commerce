-- Database roles for LOCAL DEVELOPMENT AND TESTS ONLY (06 §2.1).
-- Run once as a superuser against the `commerce` database: docker-compose.yml mounts it as an
-- init script and @commerce/db/testing runs it in Testcontainers. Passwords equal role names.
-- Staging and production create the same roles with real secrets (see packages/db/README.md).

CREATE ROLE commerce_owner LOGIN PASSWORD 'commerce_owner';
CREATE ROLE commerce_app LOGIN PASSWORD 'commerce_app' NOBYPASSRLS;
CREATE ROLE commerce_platform LOGIN PASSWORD 'commerce_platform' BYPASSRLS;

-- commerce_owner runs migrations and owns every table, so RLS does not apply to it (TN-01).
ALTER DATABASE commerce OWNER TO commerce_owner;
ALTER SCHEMA public OWNER TO commerce_owner;
