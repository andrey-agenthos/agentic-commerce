import { db, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';

// The shopper-facing texts of the module in the request's language (01 §12): the published
// translation of a field in the `X-Locale` of the request, else the entity's own text. The rows are
// written by the generic `translation.*` operations (F05 §8.6, `translations/registry.ts`).

const TABLES = {
  program: {
    table: schema.loyaltyProgramTranslation,
    id: 'program_id',
    fields: ['name', 'points_name', 'points_name_singular'],
  },
  tier: {
    table: schema.loyaltyTierTranslation,
    id: 'tier_id',
    fields: ['name', 'description'],
  },
  earn_rule: {
    table: schema.loyaltyEarnRuleTranslation,
    id: 'earn_rule_id',
    fields: ['name', 'description'],
  },
  reward: {
    table: schema.loyaltyRewardTranslation,
    id: 'reward_id',
    fields: ['name', 'description'],
  },
  referral_program: {
    table: schema.referralProgramTranslation,
    id: 'referral_program_id',
    fields: ['share_message'],
  },
} as const;

/** The language the shopper asked for; undefined keeps the entities' own texts. */
export const localeOf = (context: OperationContext): string | undefined =>
  context.request.localeHeader;

/** `rows` with their translated fields in `locale` where a published translation has them. */
export async function localized<T extends { id: string }>(
  kind: keyof typeof TABLES,
  rows: T[],
  locale: string | undefined,
): Promise<T[]> {
  if (locale === undefined || rows.length === 0) return rows;
  const { table, id, fields } = TABLES[kind];
  const idColumn = sql.identifier(id);
  const found = await db.execute<Record<string, string | null>>(sql`
    select * from ${table}
     where ${inArray(
       sql`${idColumn}`,
       rows.map((row) => row.id),
     )}
       and locale = ${locale} and status = 'published'`);
  const byId = new Map(found.rows.map((row) => [row[id], row]));
  return rows.map((row) => {
    const texts = byId.get(row.id);
    if (!texts) return row;
    const translated = fields.flatMap((field) => {
      const value = texts[field];
      return value ? [[field, value]] : [];
    });
    return { ...row, ...Object.fromEntries(translated) } as T;
  });
}

/** One row of `localized`. */
export async function localizedOne<T extends { id: string }>(
  kind: keyof typeof TABLES,
  row: T,
  locale: string | undefined,
): Promise<T> {
  return (await localized(kind, [row], locale))[0] ?? row;
}
