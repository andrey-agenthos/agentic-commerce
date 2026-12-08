import { ApiError, decodePublicId, type Predicate } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';
import type { SortColumns } from '../lists/index.js';
import { predicateSql, type FilterColumns } from './filter.js';
import { escapeLike, normalizeTag } from './rules.js';

/** Sort fields of `asset.list` → columns of the aliased table `a`. */
export function sortColumns(search: string | undefined): SortColumns {
  return {
    id: sql`a.id`,
    created_at: sql`a.created_at`,
    updated_at: sql`a.updated_at`,
    name: sql`a.name`,
    bytes: sql`a.bytes`,
    usage_count: sql`a.usage_count`,
    width: sql`a.width`,
    license_expires_on: sql`a.license_expires_on`,
    relevance:
      search === undefined
        ? sql`0`
        : sql`ts_rank(a.search_text, websearch_to_tsquery('simple', ${search}))::float8`,
  };
}

export const FILTER_COLUMNS: FilterColumns = {
  id: sql`a.id`,
  kind: sql`a.kind`,
  status: sql`a.status`,
  visibility: sql`a.visibility`,
  orientation: sql`a.orientation`,
  mime_type: sql`a.mime_type`,
  source: sql`a.source`,
  license_status: sql`a.license_status`,
  license_type: sql`a.license_type`,
  scan_status: sql`a.scan_status`,
  has_alpha: sql`a.has_alpha`,
  is_animated: sql`a.is_animated`,
  name: sql`a.name`,
  width: sql`a.width`,
  height: sql`a.height`,
  bytes: sql`a.bytes`,
  duration_ms: sql`a.duration_ms`,
  usage_count: sql`a.usage_count`,
  license_expires_on: sql`a.license_expires_on`,
  folder_id: sql`a.folder_id`,
  checksum_sha256: sql`a.checksum_sha256`,
  external_reference: sql`a.external_reference`,
  created_at: sql`a.created_at`,
  updated_at: sql`a.updated_at`,
  metadata: sql`a.metadata`,
};

export type AssetQuery = {
  ids?: string[] | string | undefined;
  folder_id?: string | undefined;
  include_subfolders?: boolean | undefined;
  tags_all?: string[] | string | undefined;
  tags_any?: string[] | string | undefined;
  tags_none?: string[] | string | undefined;
  missing_alt?: boolean | undefined;
  missing_alt_locale?: string | undefined;
  is_used?: boolean | undefined;
  include_trashed?: boolean | undefined;
  only_trashed?: boolean | undefined;
  search?: string | undefined;
  filter?: Predicate | undefined;
};

function tagList(field: string, value: string[] | string | undefined): string[] {
  if (value === undefined) return [];
  const items = Array.isArray(value) ? value : value.split(',');
  return items.map((item, index) => {
    const tag = normalizeTag(item);
    if (tag === null) {
      throw new ApiError({
        code: 'INVALID',
        field: `${field}[${String(index)}]`,
        details: { reason: 'invalid_tag' },
      });
    }
    return tag;
  });
}

function idList(value: string[] | string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = (Array.isArray(value) ? value : value.split(',')).filter((item) => item !== '');
  if (items.length > 100) {
    throw new ApiError({ code: 'INVALID', field: 'ids', details: { reason: 'too_many' } });
  }
  return items.map((item, index) => {
    const uuid = decodePublicId('ast', item.trim());
    if (uuid === undefined) {
      throw new ApiError({
        code: 'INVALID',
        field: `ids[${String(index)}]`,
        details: { reason: 'invalid_id' },
      });
    }
    return uuid;
  });
}

const tagIn = (tags: string[]) =>
  sql`exists (select 1 from asset_tag t where t.asset_id = a.id and t.tag in (${sql.join(
    tags.map((tag) => sql`${tag}`),
    sql`, `,
  )}))`;

/** The `WHERE` of `asset.list` and `asset.facets` over the table aliased `a`. */
export function assetWhere(query: AssetQuery): SQL {
  const parts: SQL[] = [];
  if (query.only_trashed === true) parts.push(sql`a.deleted_at is not null`);
  else if (query.include_trashed !== true) parts.push(sql`a.deleted_at is null`);

  const ids = idList(query.ids);
  if (ids !== undefined) {
    parts.push(
      ids.length === 0
        ? sql`false`
        : sql`a.id in (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})`,
    );
  }
  if (query.folder_id !== undefined) {
    if (query.folder_id === 'root') {
      parts.push(query.include_subfolders === true ? sql`true` : sql`a.folder_id is null`);
    } else {
      const uuid = decodePublicId('fld', query.folder_id);
      if (uuid === undefined) {
        throw new ApiError({
          code: 'INVALID',
          field: 'folder_id',
          details: { reason: 'invalid_id' },
        });
      }
      parts.push(
        query.include_subfolders === true
          ? sql`(a.folder_id = ${uuid} or a.folder_id in (select id from asset_folder where path_ids @> ARRAY[${uuid}]::uuid[]))`
          : sql`a.folder_id = ${uuid}`,
      );
    }
  }
  const all = tagList('tags_all', query.tags_all);
  for (const tag of all) parts.push(tagIn([tag]));
  const any = tagList('tags_any', query.tags_any);
  if (any.length > 0) parts.push(tagIn(any));
  const none = tagList('tags_none', query.tags_none);
  if (none.length > 0) parts.push(sql`not ${tagIn(none)}`);

  if (query.missing_alt === true) {
    // BR-F09-82: an empty alt marks a decorative image; only NULL is missing.
    parts.push(
      query.missing_alt_locale === undefined
        ? sql`(a.alt is null and a.kind in ('image', 'spin_360'))`
        : sql`(a.kind in ('image', 'spin_360') and not exists (select 1 from asset_translation x where x.asset_id = a.id and x.locale = ${query.missing_alt_locale} and x.status = 'published' and x.alt is not null))`,
    );
  }
  if (query.is_used !== undefined) {
    parts.push(query.is_used ? sql`a.usage_count > 0` : sql`a.usage_count = 0`);
  }
  if (query.search !== undefined) {
    const like = `%${escapeLike(query.search)}%`;
    parts.push(
      sql`(a.search_text @@ websearch_to_tsquery('simple', ${query.search}) or a.name ilike ${like})`,
    );
  }
  if (query.filter) parts.push(predicateSql(query.filter, FILTER_COLUMNS));
  return parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);
}
