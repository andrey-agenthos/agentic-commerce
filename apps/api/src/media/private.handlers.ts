import { randomBytes } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  encodePublicId,
  type assetSignedUrl,
  type mediaSettingsRotatePathToken,
  type mediaSettingsRotateSigningSecret,
  type mediaSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { mediaOrigin, sign, signatureInput } from '@commerce/media';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { actorOf, auditWrite, findAsset, invalid, settingsRow } from './assets.js';
import {
  activeKeys,
  deliveryUrl,
  findPreset,
  parseTransformInput,
  resolveTransform,
} from './delivery.js';
import { forgetTokens } from './delivery.route.js';
import { mediaError } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { presentSettings } from './present.js';
import { randomPathToken } from './rules.js';

const PATH_TOKEN_GRACE_MS = 7 * 24 * 3600_000;

/** The one place that decides whether an asset has bytes to deliver (BR-F09-02). */
function assertDeliverable(
  asset: NonNullable<Awaited<ReturnType<typeof findAsset>>>,
  settings: Awaited<ReturnType<typeof settingsRow>>,
): void {
  const reason =
    asset.status !== 'ready' || asset.current_version_id === null
      ? 'not_ready'
      : settings.license_expiry_action === 'block_delivery' && asset.license_status === 'expired'
        ? 'license_expired'
        : asset.scan_status !== 'clean' && asset.scan_status !== 'skipped'
          ? 'not_scanned'
          : null;
  if (reason !== null) throw mediaError('ASSET_NOT_DELIVERABLE', 'id', { reason });
}

function actorOfContext(context: OperationContext) {
  return actorOf(context);
}

async function emitSettingsUpdated(
  context: OperationContext,
  changes: Record<string, unknown>,
  version: number,
  environmentId: string,
): Promise<void> {
  await emitEvent({
    type: 'media_settings.updated',
    subject: { id: environmentId },
    data: { changes, version },
    actor: actorOfContext(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}

export function privateHandlers(deps: MediaDependencies, audit: AuditWriter) {
  const environmentOf = (context: OperationContext) => {
    const environment = context.environment;
    if (!environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
    return environment;
  };

  return {
    signedUrl: (async (input, context) => {
      const asset = await findAsset(input.id);
      if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      const settings = await settingsRow();
      const isPrivate = asset.visibility === 'private';
      if (isPrivate && !context.principal.permissions.has('assets:read_private')) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { required: ['assets:read_private'] },
        });
      }
      assertDeliverable(asset, settings);
      if (input.type === 'rendition') {
        // Renditions (HLS, MP4, captions, models) are delivered from F09.9 on.
        throw mediaError('ASSET_NOT_DELIVERABLE', 'type', { reason: 'no_rendition_delivery' });
      }
      const keys = activeKeys(deps.delivery, settings, deps.now());
      const id = encodePublicId('ast', asset.id);
      const filename = input.filename ?? asset.seo_filename;
      const download = input.download === true;
      if (!isPrivate && download && input.type === 'original') {
        throw invalid('download', 'public_original_has_no_attachment_form');
      }

      // The path under the token: what a public URL carries, or what a private one wraps.
      let transformSegment = '-';
      let extension = asset.extension ?? '';
      let resolved: ReturnType<typeof resolveTransform> | undefined;
      if (input.type === 'transform') {
        if (asset.kind !== 'image' || asset.width === null) {
          throw mediaError('KIND_MISMATCH', 'type');
        }
        const params = parseTransformInput(input.transform ?? '-');
        if (!isPrivate && download) params.dl = 1;
        const preset = params.p === undefined ? undefined : await findPreset(params.p);
        if (params.p !== undefined && !preset)
          throw new ApiError({ code: 'NOT_FOUND', field: 'transform' });
        resolved = resolveTransform(params, preset);
        transformSegment = resolved.segment === '' ? '-' : resolved.segment;
        const format = resolved.effective.f;
        const formats: Record<string, string> = { jpeg: 'jpg' };
        if (format && format !== 'auto' && format !== 'original') {
          extension = formats[format] ?? format;
        }
      } else if (input.transform !== undefined) {
        throw invalid('transform', 'only_for_type_transform');
      }

      if (!isPrivate) {
        // Public: a signed URL without expiry.
        if (resolved) {
          const url = deliveryUrl({ settings, delivery: deps.delivery }, asset, resolved, {
            signed: true,
          });
          return { url, expires_at: null };
        }
        const path = `${filename}.${extension}`;
        const signature = sign(
          keys.current.secret,
          signatureInput({
            token: settings.media_path_token,
            type: 'o',
            assetId: id,
            rev: asset.delivery_rev,
            path,
          }),
        );
        return {
          url: `${mediaOrigin(deps.delivery.host())}/${settings.media_path_token}/o/${id}/r${String(asset.delivery_rev)}/${path}?s=${signature}`,
          expires_at: null,
        };
      }

      const ttl = input.ttl_s ?? settings.private_url_ttl_s;
      const exp = Math.floor(deps.now().getTime() / 1000) + ttl;
      const rest =
        input.type === 'transform'
          ? `i/${transformSegment}/${filename}.${extension}`
          : `o/${filename}.${extension}`;
      const signature = sign(
        keys.current.secret,
        signatureInput({
          token: settings.media_path_token,
          type: 'x',
          assetId: id,
          rev: asset.delivery_rev,
          path: rest,
          private: { exp, kid: keys.current.kid, dl: download },
        }),
      );
      const query = `exp=${String(exp)}&kid=${keys.current.kid}${download ? '&dl=1' : ''}&s=${signature}`;
      const expiresAt = new Date(exp * 1000).toISOString();
      // Every private URL handed out is on the audit trail (§9.2).
      await auditWrite(audit, context, {
        operation: 'asset.signed_url',
        action: 'create',
        resource: { type: 'asset', id: asset.id, display: asset.name },
        before: null,
        after: {
          type: input.type,
          ...(input.transform === undefined ? {} : { transform: input.transform }),
          ttl_s: ttl,
          expires_at: expiresAt,
          download,
        },
      });
      return {
        url: `${mediaOrigin(deps.delivery.host())}/${settings.media_path_token}/x/${id}/r${String(asset.delivery_rev)}/${rest}?${query}`,
        expires_at: expiresAt,
      };
    }) satisfies OperationHandler<typeof assetSignedUrl>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await settingsRow();
      assertExpectedVersion(current.version, input.expected_version);
      if (input.virus_scan === 'off' && environment.kind === 'production') {
        throw invalid('virus_scan', 'production_requires_scanning');
      }
      const patch: Partial<typeof schema.mediaSettings.$inferInsert> = {};
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined || key === 'expected_version') continue;
        if (key === 'hotlink_allowed_referrers') continue;
        const before = (current as Record<string, unknown>)[key];
        const next =
          key === 'allowed_mime_types' || key === 'max_bytes'
            ? { ...(before as Record<string, unknown>), ...(value as Record<string, unknown>) }
            : key === 'allowed_widths'
              ? [...new Set(value as number[])].sort((a, b) => a - b)
              : value;
        if (JSON.stringify(next) !== JSON.stringify(before)) {
          (patch as Record<string, unknown>)[key] = next;
        }
      }
      if (input.hotlink_allowed_referrers !== undefined) {
        patch.hotlink_allowed_referrers =
          input.hotlink_allowed_referrers === null
            ? null
            : [...new Set(input.hotlink_allowed_referrers.map((host) => host.toLowerCase()))];
      }
      const changes = Object.fromEntries(Object.entries(patch));
      if (Object.keys(changes).length === 0) return presentSettings(current);
      const [saved] = await db
        .update(schema.mediaSettings)
        .set({
          ...patch,
          updated_at: sql`now()`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
          version: sql`${schema.mediaSettings.version} + 1`,
        })
        .where(eq(schema.mediaSettings.environment_id, current.environment_id))
        .returning();
      if (!saved) throw new ApiError({ code: 'INTERNAL' });
      await auditWrite(audit, context, {
        operation: 'media_settings.update',
        action: 'update',
        resource: { type: 'media_settings', id: environment.id },
        before: Object.fromEntries(
          Object.keys(changes).map((key) => [key, (current as Record<string, unknown>)[key]]),
        ),
        after: changes,
      });
      await emitSettingsUpdated(context, changes, saved.version, environment.id);
      return presentSettings(saved);
    }) satisfies OperationHandler<typeof mediaSettingsUpdate>,

    rotateSigningSecret: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await settingsRow();
      const number = Number(current.signing_secret_ref.split('/').at(-1));
      const nextRef = `secret://media-signing/${environment.id}/${String(
        Number.isInteger(number) ? number + 1 : 1,
      )}`;
      const expires = new Date(deps.now().getTime() + input.grace_hours * 3600_000);
      const [saved] = await db
        .update(schema.mediaSettings)
        .set({
          signing_secret_ref: nextRef,
          previous_signing_secret_ref: current.signing_secret_ref,
          previous_secret_expires_at: expires,
          updated_at: sql`now()`,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
          version: sql`${schema.mediaSettings.version} + 1`,
        })
        .where(eq(schema.mediaSettings.environment_id, current.environment_id))
        .returning();
      if (!saved) throw new ApiError({ code: 'INTERNAL' });
      const kid = deps.delivery.signingKeys(nextRef).current.kid;
      await auditWrite(audit, context, {
        operation: 'media_settings.rotate_signing_secret',
        action: 'update',
        resource: { type: 'media_settings', id: environment.id },
        before: { kid: deps.delivery.signingKeys(current.signing_secret_ref).current.kid },
        after: { kid, previous_expires_at: expires.toISOString() },
      });
      await emitSettingsUpdated(
        context,
        { signing_secret: 'rotated', previous_expires_at: expires.toISOString() },
        saved.version,
        environment.id,
      );
      return { kid, previous_expires_at: expires.toISOString() };
    }) satisfies OperationHandler<typeof mediaSettingsRotateSigningSecret>,

    rotatePathToken: (async (_input, context) => {
      const environment = environmentOf(context);
      const current = await settingsRow();
      const expires = new Date(deps.now().getTime() + PATH_TOKEN_GRACE_MS);
      let saved: typeof schema.mediaSettings.$inferSelect | undefined;
      // Tokens are unique across environments: a clash (1 in 8 × 10^17) just draws again.
      for (let attempt = 0; attempt < 5 && saved === undefined; attempt += 1) {
        const token = randomPathToken(randomBytes);
        try {
          [saved] = await db.transaction((tx) =>
            tx
              .update(schema.mediaSettings)
              .set({
                media_path_token: token,
                previous_media_path_token: current.media_path_token,
                previous_path_token_expires_at: expires,
                updated_at: sql`now()`,
                updated_by_type: context.principal.actor.type,
                updated_by_id: context.principal.actor.id,
                version: sql`${schema.mediaSettings.version} + 1`,
              })
              .where(eq(schema.mediaSettings.environment_id, current.environment_id))
              .returning(),
          );
        } catch (error) {
          const code =
            (error as { code?: string; cause?: { code?: string } }).code ??
            (error as { cause?: { code?: string } }).cause?.code;
          if (code !== '23505') throw error;
        }
      }
      if (!saved) throw new ApiError({ code: 'INTERNAL' });
      forgetTokens();
      // §8.5.4: the whole environment's media is purged from the CDN when the token changes.
      await deps.cdn.purge([`env_${environment.id}`]).catch(() => undefined);
      await auditWrite(audit, context, {
        operation: 'media_settings.rotate_path_token',
        action: 'update',
        resource: { type: 'media_settings', id: environment.id },
        before: null,
        after: { previous_expires_at: expires.toISOString() },
      });
      await emitSettingsUpdated(
        context,
        { media_path_token: 'rotated', previous_expires_at: expires.toISOString() },
        saved.version,
        environment.id,
      );
      return {
        media_path_token: saved.media_path_token,
        previous_expires_at: expires.toISOString(),
      };
    }) satisfies OperationHandler<typeof mediaSettingsRotatePathToken>,
  };
}
