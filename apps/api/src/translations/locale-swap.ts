import { db, sql } from '@commerce/db';
import type { DefaultLocaleSwap } from '../locales/ports.js';
import { TRANSLATABLE_ENTITIES, type TranslatableEntity } from './registry.js';
import { normalizeValue, sourceHash } from './source-hash.js';
import {
  invalidateCoverage,
  translationsHandlers,
  writeTranslationRow,
} from './translations.handlers.js';
import type { TranslationsDependencies } from './ports.js';

/** F05 §8.8 step 1 gates on these; the others join when their modules register tables. */
export const COVERAGE_GATE_TYPES = [
  'product',
  'category',
  'collection',
  'page',
  'attribute_value',
] as const;

const BATCH = 500;
const ident = (name: string) => sql.raw(`"${name}"`);

/**
 * The default-locale swap over the translatable entity registry. It runs inside the caller's
 * scoped transaction, so the whole swap is atomic and storefront reads see either the old or the
 * new default, never a mix (the per-batch transactions of §8.8 are not needed for one transaction).
 */
export class DbDefaultLocaleSwap implements DefaultLocaleSwap {
  private readonly internals;

  constructor(deps: TranslationsDependencies) {
    this.internals = translationsHandlers(deps).internals;
  }

  async coverage(locale: string): Promise<Record<string, number | null>> {
    const out: Record<string, number | null> = {};
    for (const reg of TRANSLATABLE_ENTITIES) {
      if (!(COVERAGE_GATE_TYPES as readonly string[]).includes(reg.entityType)) continue;
      let translatable = 0;
      let translated = 0;
      for (const row of await this.internals.loadRows(reg, locale)) {
        const current = row.stored !== null && row.stored.source_hash === sourceHash(row.values);
        for (const field of reg.fields) {
          if (normalizeValue(row.values[field.name]) === null) continue;
          translatable += 1;
          if (
            current &&
            row.stored?.status === 'published' &&
            normalizeValue(row.stored.values[field.name]) !== null
          ) {
            translated += 1;
          }
        }
      }
      out[reg.entityType] =
        translatable === 0 ? null : Math.round((translated / translatable) * 1000) / 10;
    }
    return out;
  }

  async swap(options: {
    environmentId: string;
    actor: { type: string; id: string | null };
    from: string;
    to: string;
    markExistingUpToDate: boolean;
  }): Promise<Record<string, number>> {
    const swapped: Record<string, number> = {};
    for (const reg of TRANSLATABLE_ENTITIES) {
      swapped[reg.entityType] = await this.swapType(reg, options);
    }
    invalidateCoverage(options.environmentId);
    return swapped;
  }

  private async swapType(
    reg: TranslatableEntity,
    options: Parameters<DbDefaultLocaleSwap['swap']>[0],
  ): Promise<number> {
    const rows = (await this.internals.loadRows(reg, options.to)).filter(
      (row) => row.stored !== null,
    );
    const scope = { environmentId: options.environmentId, actor: options.actor };
    for (let at = 0; at < rows.length; at += BATCH) {
      for (const row of rows.slice(at, at + BATCH)) {
        const stored = row.stored;
        if (!stored) continue;
        // A field without a new-language text keeps its base text; the old language gets a row
        // only for the fields that really moved.
        const base: Record<string, string | null> = {};
        const moved: Record<string, string | null> = {};
        for (const field of reg.fields) {
          const next =
            normalizeValue(stored.values[field.name]) === null
              ? null
              : (stored.values[field.name] ?? null);
          base[field.name] = next ?? row.values[field.name] ?? null;
          moved[field.name] = next === null ? null : (row.values[field.name] ?? null);
        }
        const hash = sourceHash(base);
        const assignments = reg.fields
          .filter((field) => base[field.name] !== (row.values[field.name] ?? null))
          .map((field) => sql`${ident(field.name)} = ${base[field.name]}`);
        if (assignments.length > 0) {
          await db.execute(
            sql`update ${ident(reg.sourceTable)} set ${sql.join(assignments, sql`, `)}
                where ${ident(reg.sourceId)} = ${row.uuid}::uuid`,
          );
        }
        await writeTranslationRow(scope, reg, row.uuid, options.from, moved, 'published', hash);
        await db.execute(
          sql`delete from ${ident(reg.translationTable)}
              where ${ident(reg.translationId)} = ${row.uuid}::uuid and "locale" = ${options.to}`,
        );
        if (options.markExistingUpToDate) {
          await db.execute(
            sql`update ${ident(reg.translationTable)} set "source_hash" = ${hash}
                where ${ident(reg.translationId)} = ${row.uuid}::uuid and "locale" <> ${options.from}`,
          );
        }
      }
    }
    return rows.length;
  }
}
