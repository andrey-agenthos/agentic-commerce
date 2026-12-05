// Catalog builds from a terminal or a deploy step (F26 §8.5), until the platform console
// (F26.6) and the release event (F02) drive them:
//
//   pnpm --filter @commerce/api i18n build --version 1.0.0 [--locale en,en-XA] [--publish]
//   pnpm --filter @commerce/api i18n publish <build-id> [<build-id> …]
//   pnpm --filter @commerce/api i18n coverage --version 1.0.0
//
// Environment: DATABASE_URL_APP, I18N_CATALOG_DIR (where files are written), I18N_CATALOG_BASE_URL
// (the CDN origin that serves that directory).
import { closeDatabase, configureDatabase } from '@commerce/db';
import { CatalogError, CatalogService } from './catalog-service.js';
import { FileCatalogStorage } from './catalog-storage.js';

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const databaseUrl = process.env['DATABASE_URL_APP'];
  const directory = process.env['I18N_CATALOG_DIR'];
  const baseUrl = process.env['I18N_CATALOG_BASE_URL'];
  if (!databaseUrl || !directory || !baseUrl) {
    throw new Error('DATABASE_URL_APP, I18N_CATALOG_DIR and I18N_CATALOG_BASE_URL are required.');
  }
  configureDatabase({ appUrl: databaseUrl, applicationName: 'i18n-catalog' });
  const service = new CatalogService(new FileCatalogStorage(directory, baseUrl));
  const version = option(args, 'version');
  try {
    if (command === 'build' && version) {
      const locales = option(args, 'locale')?.split(',');
      const report = await service.build({
        version,
        ...(locales ? { locales } : {}),
        publish: args.includes('--publish'),
      });
      console.log(JSON.stringify(report, null, 2));
      if (report.entries.some((entry) => entry.result === 'failed')) process.exitCode = 1;
    } else if (command === 'publish' && args.length > 0) {
      console.log(JSON.stringify(await service.publish(args), null, 2));
    } else if (command === 'coverage' && version) {
      console.log(JSON.stringify(await service.coverageReport(version), null, 2));
    } else {
      throw new Error(
        'Usage: i18n build --version V [--locale a,b] [--publish] | publish <id>… | coverage --version V',
      );
    }
  } finally {
    await closeDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof CatalogError ? `${error.code}: ${error.message}` : error);
  process.exitCode = 1;
});
