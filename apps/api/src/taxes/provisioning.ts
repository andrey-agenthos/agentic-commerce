import { db, schema, sql } from '@commerce/db';

type Seed = {
  name: string;
  code: string;
  rate_category: (typeof schema.TAX_RATE_CATEGORIES)[number];
  sort: number;
};

/** F12 §5.1: the classes every environment starts with. */
const SEED_CLASSES: readonly Seed[] = [
  { name: 'Standard', code: 'standard', rate_category: 'standard', sort: 0 },
  { name: 'Reduced', code: 'reduced', rate_category: 'reduced', sort: 1 },
  { name: 'Zero', code: 'zero', rate_category: 'zero', sort: 2 },
  {
    name: 'Not taxable – gift cards',
    code: 'not-taxable-gift-cards',
    rate_category: 'not_taxable',
    sort: 3,
  },
  { name: 'Shipping', code: 'shipping', rate_category: 'standard', sort: 4 },
];

/**
 * F12 provisioning of an environment (§5.1, §5.3), called in the new environment's scope: the
 * seeded tax classes and the one `tax_configuration` row. The origin country follows the store's
 * legal address, else its default country. Idempotent: a second call changes nothing.
 */
export async function provisionTaxes(): Promise<{ created: boolean }> {
  const existing = await db
    .select({ id: schema.taxConfiguration.environment_id })
    .from(schema.taxConfiguration);
  if (existing.length > 0) return { created: false };

  const store = (await db.select().from(schema.storeSettings).limit(1))[0];
  const legalCountry = (store?.legal_address as { country?: unknown } | null)?.country;
  const origin =
    typeof legalCountry === 'string' && /^[A-Z]{2}$/.test(legalCountry)
      ? legalCountry
      : (store?.default_country ?? null);
  const known = origin
    ? (await db.execute<{ code: string }>(sql`select code from country where code = ${origin}`))
        .rows.length > 0
    : false;

  const classes = new Map<string, string>();
  for (const seed of SEED_CLASSES) {
    const [row] = await db
      .insert(schema.taxClass)
      .values({
        name: seed.name,
        code: seed.code,
        rate_category: seed.rate_category,
        is_default: seed.code === 'standard',
        sort_order: seed.sort,
        created_by_type: 'system',
        updated_by_type: 'system',
      })
      .onConflictDoNothing()
      .returning({ id: schema.taxClass.id });
    if (row) classes.set(seed.code, row.id);
  }
  const inserted = await db
    .insert(schema.taxConfiguration)
    .values({
      default_tax_class_id: classes.get('standard') ?? null,
      default_shipping_tax_class_id: classes.get('shipping') ?? null,
      gift_card_tax_class_id: classes.get('not-taxable-gift-cards') ?? null,
      origin_country: known ? origin : null,
      created_by_type: 'system',
      updated_by_type: 'system',
    })
    .onConflictDoNothing()
    .returning({ id: schema.taxConfiguration.environment_id });
  return { created: inserted.length > 0 };
}
