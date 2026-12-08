// F09 §9.7 MCP composites (F09.15): `media.find_issues`, `media.attach_from_urls`,
// `media.generate_alt_texts`. They compose the module's own operations; the MCP tools are generated
// from their registry entries.
import {
  ApiError,
  decodePublicId,
  OVERSIZED_IMAGE_BYTES,
  type MediaIssue,
  type mediaAttachFromUrls,
  type mediaFindIssues,
  type mediaGenerateAltTexts,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { invalid, settingsRow } from './assets.js';
import { mediaError } from './folders.js';
import { importFromUrl } from './imports.js';
import type { assetHandlers } from './media.handlers.js';
import type { MediaDependencies } from './ports.js';
import { assetId } from './present.js';

type Fix = { tool: 'asset_update' | 'asset_delete' | 'asset_replace_file'; field: string | null };

const FIXES: Record<MediaIssue, Fix> = {
  missing_alt: { tool: 'asset_update', field: 'alt' },
  unused: { tool: 'asset_delete', field: null },
  license_expiring: { tool: 'asset_update', field: 'license_expires_on' },
  failed: { tool: 'asset_replace_file', field: null },
  duplicates: { tool: 'asset_delete', field: null },
  oversized: { tool: 'asset_replace_file', field: null },
};

const a = schema.asset;
const IMAGE_KINDS = sql`${a.kind} in ('image', 'spin_360')`;

function issueCondition(issue: MediaIssue, warningDays: number): SQL {
  switch (issue) {
    case 'missing_alt':
      // BR-F09-82: an empty alt marks a decorative image; only NULL is missing.
      return sql`${a.alt} is null and ${IMAGE_KINDS} and ${a.status} = 'ready'`;
    case 'unused':
      return sql`${a.usage_count} = 0 and ${a.status} not in ('pending_upload', 'processing')`;
    case 'license_expiring':
      return sql`${a.license_expires_on} is not null and ${a.license_expires_on} <= current_date + ${warningDays}::int`;
    case 'failed':
      return sql`${a.status} = 'failed'`;
    case 'duplicates':
      return sql`${a.checksum_sha256} is not null and exists (select 1 from asset d where d.checksum_sha256 = ${a.checksum_sha256} and d.deleted_at is null and (d.created_at, d.id) < (${a.created_at}, ${a.id}))`;
    case 'oversized':
      return sql`${a.kind} = 'image' and ${a.bytes} > ${OVERSIZED_IMAGE_BYTES}`;
  }
}

export function compositeHandlers(
  deps: MediaDependencies,
  audit: AuditWriter,
  assets: ReturnType<typeof assetHandlers>,
) {
  return {
    findIssues: (async (input) => {
      const settings = await settingsRow();
      const where = sql`${a.deleted_at} is null and ${issueCondition(input.issue, settings.license_warning_days)}`;
      const [counted] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(a)
        .where(where);
      const rows = await db
        .select({
          id: a.id,
          name: a.name,
          kind: a.kind,
          bytes: a.bytes,
          usage_count: a.usage_count,
          license_expires_on: a.license_expires_on,
          failure_code: a.failure_code,
          duplicate_of: sql<
            string | null
            // Qualified by hand: Drizzle prints select-list columns without their table.
          >`(select d.id from asset d where d.checksum_sha256 = asset.checksum_sha256 and d.deleted_at is null and (d.created_at, d.id) < (asset.created_at, asset.id) order by d.created_at, d.id limit 1)`,
        })
        .from(a)
        .where(where)
        .orderBy(
          input.issue === 'oversized' ? sql`${a.bytes} desc` : sql`${a.created_at} desc`,
          a.id,
        )
        .limit(input.limit);
      return {
        issue: input.issue,
        total: counted?.total ?? 0,
        items: rows.map((row) => ({
          asset_id: assetId(row.id),
          name: row.name,
          kind: row.kind,
          bytes: row.bytes,
          usage_count: row.usage_count,
          license_expires_on: row.license_expires_on,
          duplicate_of: row.duplicate_of === null ? null : assetId(row.duplicate_of),
          error_code: row.failure_code,
          fix: FIXES[input.issue],
        })),
      };
    }) satisfies OperationHandler<typeof mediaFindIssues>,

    attachFromUrls: (async (input, context) =>
      importFromUrl(
        {
          items: input.urls.map((url, index) => {
            const alt = input.alt_texts?.[index];
            return {
              url,
              ...(alt === undefined ? {} : { alt }),
              ...(input.folder_id === undefined ? {} : { folder_id: input.folder_id }),
              ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
            };
          }),
          on_duplicate: 'reuse',
        },
        context,
        deps,
        audit,
      )) satisfies OperationHandler<typeof mediaAttachFromUrls>,

    generateAltTexts: (async (input, context) => {
      if (input.apply && !context.principal.permissions.has('assets:write')) {
        throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: ['assets:write'] } });
      }
      const provider = deps.altText;
      if (!provider) throw mediaError('ALT_TEXT_PROVIDER_MISSING', undefined, {}, 409);
      const defaultLocale = await deps.locales.defaultLocale();
      const isDefault = input.locale === defaultLocale;
      if (!isDefault && !(await deps.locales.isEnabled(input.locale))) {
        throw invalid('locale', 'locale_not_enabled');
      }
      const ids = (input.asset_ids ?? []).map((ref) => decodePublicId('ast', ref) ?? '');
      const folder =
        input.folder_id === undefined ? undefined : (decodePublicId('fld', input.folder_id) ?? '');
      const parts: SQL[] = [sql`${a.deleted_at} is null`, IMAGE_KINDS];
      if (ids.length > 0) {
        parts.push(
          sql`${a.id} in (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      } else {
        parts.push(
          isDefault
            ? sql`${a.alt} is null`
            : sql`not exists (select 1 from asset_translation x where x.asset_id = ${a.id} and x.locale = ${input.locale} and x.alt is not null)`,
        );
      }
      if (folder !== undefined) parts.push(sql`${a.folder_id} = ${folder}::uuid`);
      const rows = await db
        .select({
          id: a.id,
          name: a.name,
          alt: a.alt,
          mime_type: a.mime_type,
          translated: sql<
            string | null
          >`(select x.alt from asset_translation x where x.asset_id = asset.id and x.locale = ${input.locale})`,
        })
        .from(a)
        .where(sql.join(parts, sql` and `))
        .orderBy(a.created_at, a.id)
        .limit(ids.length > 0 ? ids.length : input.limit);
      const items = [];
      for (const row of rows) {
        const ref = assetId(row.id);
        let suggestion: string | null = null;
        let errorCode: string | null = null;
        try {
          suggestion = await provider.suggest({
            asset_id: ref,
            name: row.name,
            mime_type: row.mime_type,
            locale: input.locale,
          });
        } catch {
          errorCode = 'ALT_TEXT_PROVIDER_FAILED';
        }
        if (input.apply && suggestion !== null) {
          // Through the module's own operations: audit, events and versioning stay theirs.
          if (isDefault) {
            await assets.update({ id: ref, alt: suggestion }, context);
          } else {
            await assets.translate(
              { id: ref, locale: input.locale, alt: suggestion, translated_by: 'machine' },
              context,
            );
          }
        }
        items.push({
          asset_id: ref,
          name: row.name,
          current_alt: isDefault ? row.alt : row.translated,
          suggestion,
          error_code: errorCode,
        });
      }
      return { locale: input.locale, applied: input.apply, items };
    }) satisfies OperationHandler<typeof mediaGenerateAltTexts>,
  };
}
