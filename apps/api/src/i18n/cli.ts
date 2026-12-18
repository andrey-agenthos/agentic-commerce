// Catalog builds from a terminal or a deploy step (F26 §8.5), until the platform console
// (F26.6) and the release event (F02) drive them:
//
//   pnpm --filter @commerce/api i18n build --version 1.0.0 [--locale en,en-XA] [--publish]
//   pnpm --filter @commerce/api i18n publish <build-id> [<build-id> …]
//   pnpm --filter @commerce/api i18n coverage --version 1.0.0
//   pnpm --filter @commerce/api i18n sync --version 1.0.0 --payload messages.json
//   pnpm --filter @commerce/api i18n import --locale bs [--status translated] translations.json
//
// `sync` loads the payload of `pnpm messages:extract` into `ui_message` (§8.8 item 1); `import`
// loads `{key: text}` translations of one locale (§9.3 `ui_translation.import`, JSON form).
//
// Environment: DATABASE_URL_APP, I18N_CATALOG_DIR (where files are written), I18N_CATALOG_BASE_URL
// (the CDN origin that serves that directory).
import { readFileSync } from 'node:fs';
import { closeDatabase, configureDatabase } from '@commerce/db';
import { CatalogError, CatalogService } from './catalog-service.js';
import { FileCatalogStorage } from './catalog-storage.js';
import {
  IMPORT_STATUSES,
  ImportError,
  importTranslations,
  syncFromSource,
  type ImportStatus,
  type SourceMessage,
} from './source-sync.js';

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function sourceSync(args: string[]) {
  const version = option(args, 'version');
  const payload = option(args, 'payload');
  if (!version || !payload) throw new Error('Usage: i18n sync --version V --payload FILE');
  const parsed = JSON.parse(readFileSync(payload, 'utf8')) as { messages: SourceMessage[] };
  return syncFromSource(version, parsed.messages);
}

function translationImport(args: string[]) {
  const locale = option(args, 'locale');
  const status = (option(args, 'status') ?? 'translated') as ImportStatus;
  const file = args.at(-1);
  if (!locale || !file || file.startsWith('--') || !IMPORT_STATUSES.includes(status)) {
    throw new Error(
      `Usage: i18n import --locale L [--status ${IMPORT_STATUSES.join('|')}] FILE.json`,
    );
  }
  const entries = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  return importTranslations(locale, entries, status);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const databaseUrl = process.env['DATABASE_URL_APP'];
  const directory = process.env['I18N_CATALOG_DIR'];
  const baseUrl = process.env['I18N_CATALOG_BASE_URL'];
  if (!databaseUrl) throw new Error('DATABASE_URL_APP is required.');
  configureDatabase({ appUrl: databaseUrl, applicationName: 'i18n-catalog' });
  if (command === 'sync' || command === 'import') {
    try {
      const report = command === 'sync' ? sourceSync(args) : translationImport(args);
      const result = await report;
      console.log(JSON.stringify(result, null, 2));
      if ('errors' in result && result.errors.length > 0) process.exitCode = 1;
    } finally {
      await closeDatabase();
    }
    return;
  }
  if (!directory || !baseUrl) {
    await closeDatabase();
    throw new Error('I18N_CATALOG_DIR and I18N_CATALOG_BASE_URL are required.');
  }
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
  console.error(
    error instanceof CatalogError || error instanceof ImportError
      ? `${error.code}: ${error.message}`
      : error,
  );
  process.exitCode = 1;
});
