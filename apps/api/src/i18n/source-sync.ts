// F26 §9.3 platform operations without the console (F26.6): `ui_message.sync_from_source`
// (§8.8 item 1, the extraction payload of `pnpm messages:extract`) and the JSON form of
// `ui_translation.import` (vendor hand-off). Both run from the `i18n` CLI in the platform scope.
import { db, runInScope, schema, sql } from '@commerce/db';
import { validateText, type IssueCode } from '@commerce/messages/tooling';

const PLATFORM = { kind: 'platform' } as const;

/** One message of the extraction payload (`commerce-messages extract`). */
export type SourceMessage = {
  key: string;
  namespace: string;
  source_text: string;
  source_hash: string;
  description: string;
  placeholders: schema.UiPlaceholder[];
  allowed_tags: string[];
  max_length: number | null;
  ui_element: string;
  is_overridable: boolean;
  override_scope: string;
};

export type SyncReport = {
  created: number;
  updated: number;
  unchanged: number;
  deprecated: number;
  /** Messages of a namespace the registry does not know (a migration adds namespaces). */
  skipped: { key: string; code: 'NAMESPACE_UNKNOWN' }[];
};

type MessageRow = typeof schema.uiMessage.$inferSelect;

const same = (row: MessageRow, message: SourceMessage) =>
  row.status === 'active' &&
  row.namespace === message.namespace &&
  row.source_text === message.source_text &&
  row.source_hash === message.source_hash &&
  row.description === message.description &&
  JSON.stringify(row.placeholders) === JSON.stringify(message.placeholders) &&
  JSON.stringify(row.allowed_tags) === JSON.stringify(message.allowed_tags) &&
  row.max_length === message.max_length &&
  row.ui_element === message.ui_element &&
  row.is_overridable === message.is_overridable &&
  row.override_scope === message.override_scope;

/**
 * Upserts the declared messages; active messages no longer declared become `deprecated` in
 * `version` (§8.8 item 1). A source change keeps the translations: their `source_hash` no longer
 * matches, so they count as outdated (BR-F26-04).
 */
export async function syncFromSource(
  version: string,
  messages: readonly SourceMessage[],
): Promise<SyncReport> {
  return runInScope(PLATFORM, async () => {
    const namespaces = new Set(
      (await db.select({ key: schema.uiNamespace.key }).from(schema.uiNamespace)).map((n) => n.key),
    );
    const existing = new Map(
      (await db.select().from(schema.uiMessage)).map((row) => [row.key, row]),
    );
    const report: SyncReport = { created: 0, updated: 0, unchanged: 0, deprecated: 0, skipped: [] };
    const declared = new Set<string>();
    for (const message of messages) {
      if (!namespaces.has(message.namespace)) {
        report.skipped.push({ key: message.key, code: 'NAMESPACE_UNKNOWN' });
        continue;
      }
      declared.add(message.key);
      const row = existing.get(message.key);
      if (row !== undefined && same(row, message)) {
        report.unchanged += 1;
        continue;
      }
      const values = {
        namespace: message.namespace,
        source_text: message.source_text,
        source_hash: message.source_hash,
        description: message.description,
        placeholders: message.placeholders,
        allowed_tags: message.allowed_tags,
        max_length: message.max_length,
        ui_element: message.ui_element as MessageRow['ui_element'],
        is_overridable: message.is_overridable,
        override_scope: message.override_scope as MessageRow['override_scope'],
        status: 'active' as const,
        deprecated_in_version: null,
      };
      if (row === undefined) {
        await db
          .insert(schema.uiMessage)
          .values({ key: message.key, introduced_in_version: version, ...values });
        report.created += 1;
      } else {
        await db
          .update(schema.uiMessage)
          .set(values)
          .where(sql`${schema.uiMessage.key} = ${message.key}`);
        report.updated += 1;
      }
    }
    for (const row of existing.values()) {
      if (row.status !== 'active' || declared.has(row.key)) continue;
      // Skipped messages keep their row: their namespace is missing, not their declaration.
      if (report.skipped.some((skip) => skip.key === row.key)) continue;
      await db
        .update(schema.uiMessage)
        .set({ status: 'deprecated', deprecated_in_version: version })
        .where(sql`${schema.uiMessage.key} = ${row.key}`);
      report.deprecated += 1;
    }
    return report;
  });
}

export const IMPORT_STATUSES = ['machine', 'draft', 'translated', 'reviewed', 'approved'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export type ImportReport = {
  created: number;
  updated: number;
  unchanged: number;
  errors: { key: string; code: IssueCode | 'MESSAGE_KEY_UNKNOWN'; message?: string }[];
};

export class ImportError extends Error {
  constructor(
    readonly code: 'LOCALE_UNKNOWN' | 'LOCALE_NOT_TRANSLATABLE',
    message: string,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

/**
 * `ui_translation.import(locale, json, status_on_import)`: `{key: text}` pairs, each validated by
 * §8.3 against its message (an invalid text is reported and not stored). Origin `import`; the
 * translation records the message's current `source_hash`.
 */
export async function importTranslations(
  locale: string,
  entries: Readonly<Record<string, string>>,
  status: ImportStatus,
): Promise<ImportReport> {
  return runInScope(PLATFORM, async () => {
    const [row] = await db
      .select()
      .from(schema.uiLocale)
      .where(sql`${schema.uiLocale.code} = ${locale}`);
    if (row === undefined) throw new ImportError('LOCALE_UNKNOWN', `Unknown locale "${locale}".`);
    if (row.code === 'en' || row.is_pseudo) {
      throw new ImportError(
        'LOCALE_NOT_TRANSLATABLE',
        `Locale "${locale}" is the source or a pseudo-locale.`,
      );
    }
    const messages = new Map(
      (await db.select().from(schema.uiMessage)).map((message) => [message.key, message]),
    );
    const current = new Map(
      (
        await db
          .select()
          .from(schema.uiTranslation)
          .where(sql`${schema.uiTranslation.locale} = ${locale}`)
      ).map((translation) => [translation.message_key, translation]),
    );
    const report: ImportReport = { created: 0, updated: 0, unchanged: 0, errors: [] };
    for (const [key, text] of Object.entries(entries)) {
      const message = messages.get(key);
      if (message === undefined || message.status === 'removed') {
        report.errors.push({ key, code: 'MESSAGE_KEY_UNKNOWN' });
        continue;
      }
      const result = validateText(
        {
          source_text: message.source_text,
          placeholders: message.placeholders,
          allowed_tags: message.allowed_tags,
          max_length: message.max_length ?? undefined,
        },
        text,
        locale,
      );
      if (!result.ok) {
        for (const issue of result.errors) {
          report.errors.push({ key, code: issue.code, message: issue.message });
        }
        continue;
      }
      const before = current.get(key);
      if (
        before !== undefined &&
        before.text === text &&
        before.status === status &&
        before.source_hash === message.source_hash
      ) {
        report.unchanged += 1;
        continue;
      }
      await db
        .insert(schema.uiTranslation)
        .values({
          message_key: key,
          locale,
          text,
          status,
          source_hash: message.source_hash,
          origin: 'import',
        })
        .onConflictDoUpdate({
          target: [schema.uiTranslation.message_key, schema.uiTranslation.locale],
          set: { text, status, source_hash: message.source_hash, origin: 'import' },
        });
      if (before === undefined) report.created += 1;
      else report.updated += 1;
    }
    return report;
  });
}
