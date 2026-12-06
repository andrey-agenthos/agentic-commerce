import { db, sql, type SQL } from '@commerce/db';

// F08 §8.7.4 compilation of rules to SQL over the product `p`. One compiled predicate serves the
// set-based full run, the point-based incremental run (`p.id = $1`) and the live preview, so they
// cannot disagree. Read-only over the catalog; F08 never writes product rows.

export type CompiledRule = {
  field: string;
  operator: string;
  channel_id: string | null;
  value: Record<string, unknown> | null;
  is_negated: boolean;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
const textList = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
const like = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const num = (value: unknown) => sql`${String(value)}::numeric`;

/** The products of the categories (with their descendants when asked). */
function categorySet(ids: readonly string[], descendants: boolean): SQL {
  return descendants
    ? sql`(select d.id from category d where d.environment_id = p.environment_id and exists (
        select 1 from category a where a.id in (${list(ids)}) and d.path like a.path || '%'))`
    : sql`(${list(ids)})`;
}

function compileRule(rule: CompiledRule, channelOverride: string | null, now: Date): SQL {
  const value = rule.value ?? {};
  const ids = (value['ids'] as string[] | undefined) ?? [];
  const channel = channelOverride ?? rule.channel_id;
  const listing = (extra: SQL): SQL =>
    channel === null
      ? sql`false`
      : sql`exists (select 1 from product_channel_listing l
          where l.product_id = p.id and l.channel_id = ${channel}::uuid and ${extra})`;
  const days = Number(value['days'] ?? 0);
  const daysAgo = new Date(now.getTime() - days * 86_400_000);

  switch (rule.field) {
    case 'product_type':
      return rule.operator === 'not_in'
        ? sql`p.product_type_id not in (${list(ids)})`
        : sql`p.product_type_id in (${list(ids)})`;
    case 'product_kind': {
      const kinds = textList((value['values'] as string[] | undefined) ?? []);
      const inKinds = sql`exists (select 1 from product_type pt where pt.id = p.product_type_id and pt.kind in (${kinds}))`;
      return rule.operator === 'not_in' ? sql`not ${inKinds}` : inKinds;
    }
    case 'category':
    case 'primary_category': {
      const set = categorySet(ids, value['include_descendants'] !== false);
      const primary = sql`p.primary_category_id in (${set})`;
      const member =
        rule.field === 'category'
          ? sql`(${primary} or exists (select 1 from product_category pc
              where pc.product_id = p.id and pc.category_id in (${set})))`
          : primary;
      return rule.operator === 'not_in' ? sql`not coalesce(${member}, false)` : member;
    }
    case 'brand':
      switch (rule.operator) {
        case 'is_set':
          return sql`p.brand_id is not null`;
        case 'is_not_set':
          return sql`p.brand_id is null`;
        case 'not_in':
          return sql`(p.brand_id is null or p.brand_id not in (${list(ids)}))`;
        default:
          return sql`p.brand_id in (${list(ids)})`;
      }
    case 'tag':
      switch (rule.operator) {
        case 'all_of':
          return sql`(select count(distinct pt.tag_id) from product_tag pt
            where pt.product_id = p.id and pt.tag_id in (${list(ids)})) = ${ids.length}`;
        case 'not_in':
          return sql`not exists (select 1 from product_tag pt where pt.product_id = p.id and pt.tag_id in (${list(ids)}))`;
        default:
          return sql`exists (select 1 from product_tag pt where pt.product_id = p.id and pt.tag_id in (${list(ids)}))`;
      }
    case 'collection': {
      const member = sql`exists (select 1 from collection_product cp
        where cp.product_id = p.id and cp.collection_id in (${list(ids)}) and not cp.is_excluded)`;
      return rule.operator === 'not_in' ? sql`not ${member}` : member;
    }
    case 'name': {
      const text = str(value['text']);
      switch (rule.operator) {
        case 'starts_with':
          return sql`p.name ilike ${`${like(text)}%`}`;
        case 'eq':
          return sql`lower(p.name) = lower(${text})`;
        default:
          return sql`p.name ilike ${`%${like(text)}%`}`;
      }
    }
    case 'sku': {
      const text = str(value['text']);
      const sku = (pattern: SQL) =>
        sql`exists (select 1 from product_variant v where v.product_id = p.id and v.deleted_at is null and ${pattern})`;
      switch (rule.operator) {
        case 'eq':
          return sku(sql`lower(v.sku::text) = lower(${text})`);
        case 'starts_with':
          return sku(sql`v.sku::text ilike ${`${like(text)}%`}`);
        default:
          return sku(sql`v.sku::text ilike ${`%${like(text)}%`}`);
      }
    }
    case 'created_at':
      switch (rule.operator) {
        case 'within_last_days':
          return sql`p.created_at >= ${daysAgo}`;
        case 'older_than_days':
          return sql`p.created_at < ${daysAgo}`;
        case 'between':
          return sql`p.created_at between ${new Date(String(value['from']))} and ${new Date(String(value['to']))}`;
        case 'lte':
          return sql`p.created_at <= ${new Date(String(value['date']))}`;
        default:
          return sql`p.created_at >= ${new Date(String(value['date']))}`;
      }
    case 'rating':
    case 'review_count': {
      const column = rule.field === 'rating' ? sql`p.rating_average` : sql`p.rating_count`;
      switch (rule.operator) {
        case 'lte':
          return sql`${column} <= ${num(value['number'])}`;
        case 'between':
          return sql`${column} between ${num(value['from'])} and ${num(value['to'])}`;
        default:
          return sql`${column} >= ${num(value['number'])}`;
      }
    }
    case 'metadata': {
      const key = str(value['key']);
      if (rule.operator === 'is_set') return sql`p.metadata ? ${key}`;
      if (rule.operator === 'is_not_set') return sql`not (p.metadata ? ${key})`;
      return sql`p.metadata ->> ${key} = ${str(value['value'])}`;
    }
    case 'variant_count': {
      const count = sql`(select count(*) from product_variant v where v.product_id = p.id and v.deleted_at is null)`;
      return rule.operator === 'lte'
        ? sql`${count} <= ${num(value['number'])}`
        : sql`${count} >= ${num(value['number'])}`;
    }
    case 'price': {
      const price = sql`coalesce(l.discounted_price_min_amount, l.price_min_amount)`;
      switch (rule.operator) {
        case 'lte':
          return listing(sql`${price} <= ${num(value['amount'])}`);
        case 'between':
          return listing(sql`${price} between ${num(value['from'])} and ${num(value['to'])}`);
        default:
          return listing(sql`${price} >= ${num(value['amount'])}`);
      }
    }
    case 'on_sale':
      return value['bool'] === false
        ? sql`not ${listing(sql`l.is_on_sale_cached`)}`
        : listing(sql`l.is_on_sale_cached`);
    case 'discount_percent':
      return channel === null
        ? sql`false`
        : sql`exists (select 1 from variant_channel_listing v
            where v.channel_id = ${channel}::uuid and v.price_amount > 0
              and v.variant_id in (select pv.id from product_variant pv where pv.product_id = p.id and pv.deleted_at is null)
              and (1 - coalesce(v.discounted_price_amount, v.price_amount)
                       / greatest(v.price_amount, coalesce(v.compare_at_amount, 0))) * 100 >= ${num(value['number'])})`;
    case 'published_in_channel':
      return value['bool'] === false
        ? sql`not ${listing(sql`l.is_visible_cached`)}`
        : listing(sql`l.is_visible_cached`);
    default:
      // attribute (F06.6) and in_stock (F10) are refused at save; an old row matches nothing.
      return sql`false`;
  }
}

/** `all`/`any` of the rules, each wrapped in NOT when negated. `channelId` is the per_channel scope's channel. */
export function compilePredicate(
  rules: readonly CompiledRule[],
  match: 'all' | 'any',
  channelId: string | null,
  now: Date = new Date(),
): SQL {
  if (rules.length === 0) return sql`false`;
  const parts = rules.map((rule) => {
    const compiled = compileRule(rule, channelId, now);
    return rule.is_negated
      ? sql`not coalesce(${compiled}, false)`
      : sql`coalesce(${compiled}, false)`;
  });
  return sql`(${sql.join(parts, match === 'all' ? sql` and ` : sql` or `)})`;
}

/** Archived and deleted products are never rule members (BR-F08-42). */
export const baseFilter = (environmentId: string): SQL =>
  sql`p.environment_id = ${environmentId} and p.deleted_at is null and p.status <> 'archived'`;

/** Ids of the products that satisfy the rules (all of them, or the one in `productId`). */
export async function matchingProductIds(
  environmentId: string,
  rules: readonly CompiledRule[],
  match: 'all' | 'any',
  channelId: string | null,
  options: { productId?: string; now?: Date } = {},
): Promise<string[]> {
  const predicate = compilePredicate(rules, match, channelId, options.now);
  const out: string[] = [];
  let after: string | null = null;
  for (;;) {
    const rows: { rows: { id: string }[] } = await db.execute<{ id: string }>(sql`
      select p.id from product p
      where ${baseFilter(environmentId)} and ${predicate}
        ${options.productId ? sql`and p.id = ${options.productId}::uuid` : sql``}
        ${after ? sql`and p.id > ${after}::uuid` : sql``}
      order by p.id limit 10000`);
    for (const row of rows.rows) out.push(row.id);
    if (rows.rows.length < 10_000 || options.productId) break;
    after = rows.rows.at(-1)?.id ?? null;
  }
  return out;
}

/** How many products satisfy the rules, and how many of them are visible in the channel. */
export async function countMatching(
  environmentId: string,
  rules: readonly CompiledRule[],
  match: 'all' | 'any',
  channelId: string | null,
  visibleIn: string | null,
  sample: number,
): Promise<{
  total: number;
  visible: number | null;
  sample: { id: string; name: string; slug: string }[];
}> {
  const predicate = compilePredicate(rules, match, channelId);
  const counted = await db.execute<{ total: string; visible: string | null }>(sql`
    select count(*)::text as total,
      ${
        visibleIn === null
          ? sql`null::text`
          : sql`count(*) filter (where exists (select 1 from product_channel_listing v
              where v.product_id = p.id and v.channel_id = ${visibleIn}::uuid and v.is_visible_cached))::text`
      } as visible
    from product p where ${baseFilter(environmentId)} and ${predicate}`);
  const samples =
    sample === 0
      ? []
      : (
          await db.execute<{ id: string; name: string; slug: string }>(sql`
            select p.id, p.name, p.slug from product p
            where ${baseFilter(environmentId)} and ${predicate}
            order by p.created_at desc, p.id desc limit ${sample}`)
        ).rows;
  const row = counted.rows[0];
  return {
    total: Number(row?.total ?? 0),
    visible: row?.visible === null || row?.visible === undefined ? null : Number(row.visible),
    sample: samples,
  };
}
