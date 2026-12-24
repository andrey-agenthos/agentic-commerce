// Vitest globalSetup: one Postgres server per test run (04 §7.4). Every file's startTestDatabase()
// copies the migrated template instead of starting a container and migrating again.
import { startTestDatabaseServer, TEST_SERVER_ENV } from './index.js';

export async function setup(): Promise<() => Promise<void>> {
  const server = await startTestDatabaseServer();
  process.env[TEST_SERVER_ENV] = server.superuserUrl;
  return server.stop;
}
