import { createHash, randomUUID } from 'node:crypto';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  analyzeImage,
  forbiddenFile,
  MediaProcessingError,
  prepareOriginal,
  sanitizeSvg,
  sniffFile,
  type ImageAnalysis,
} from '@commerce/media';
import type { AuditWriter } from '../audit/ports.js';
import { dimensionColumns } from './assets.js';
import { refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { queueRenditions } from './renditions.js';
import { assetId, presentAssets } from './present.js';
import { extensionOf, kindOfMime } from './rules.js';
import { presentSession, type SessionRow } from './uploads.js';

type VersionRow = typeof schema.assetVersion.$inferSelect;
type AssetRow = typeof schema.asset.$inferSelect;
type Settings = typeof schema.mediaSettings.$inferSelect;
type Step = { key: string; status: string; at: string; detail?: unknown };

/** §7.2: a version is tried this often, then fails with the code of its last error. */
export const MAX_ATTEMPTS = 5;
/** §7.2: backoff between attempts, 10 s doubling per attempt up to 2 h. */
export const retryDelayMs = (attempt: number): number =>
  Math.min(10_000 * 2 ** Math.max(0, attempt - 1), 2 * 60 * 60 * 1000);
/** §7.2: an unreachable scanner fails the version `SCAN_UNAVAILABLE` after this long. */
export const SCAN_GIVE_UP_MS = 60 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const HEAD_BYTES = 4100;

type Job = {
  versionId: string;
  environmentId: string;
  organizationId: string;
  storeId: string | null;
  attempt: number;
  startedAt: Date;
};

type Loaded = {
  version: VersionRow;
  asset: AssetRow;
  session: SessionRow | null;
  settings: Settings;
};

type Success = {
  type: 'ok';
  steps: Step[];
  mime: string;
  kind: AssetRow['kind'];
  extension: string | null;
  bytes: number;
  checksum: string;
  body: Uint8Array | null;
  scan: 'clean' | 'skipped';
  image: ImageAnalysis | null;
  /** The kind needs a processor that is not built yet (audio, video, 3D, spin): stays `processing`. */
  deferred: boolean;
};
type Failure = {
  type: 'fail';
  steps: Step[];
  code: string;
  message: string;
  step: string;
};
type Quarantine = { type: 'quarantine'; steps: Step[]; signature: string };
type Retry = { type: 'retry'; steps: Step[]; code: string; message: string; step: string };
export type Outcome = Success | Failure | Quarantine | Retry;

class Stop extends Error {
  constructor(readonly outcome: Failure | Quarantine | Retry) {
    super('stop');
  }
}

const now = (deps: Pick<MediaDependencies, 'now'>): Date => deps.now();

/**
 * The ingestion pipeline of F09 §8.2 (F09.3). Uploaded versions wait in `asset_version` with
 * `pipeline_state = 'queued'`; `tick` claims one at a time (`FOR UPDATE SKIP LOCKED`, so any
 * number of runners can share the table), reads the object, checks it (checksum, sniffed type,
 * antivirus), cleans images, and writes the result in one transaction together with its events.
 * Object IO and CPU work happen outside any database transaction (TN-10).
 */
export class MediaPipelineRunner {
  constructor(
    private readonly deps: MediaDependencies,
    private readonly audit: AuditWriter,
  ) {}

  /** Processes up to `limit` queued versions; returns how many were handled. */
  async tick(limit = 10): Promise<number> {
    let handled = 0;
    while (handled < limit) {
      const job = await this.claim();
      if (!job) break;
      await this.run(job);
      handled += 1;
    }
    return handled;
  }

  /** Runs until nothing is due (tests, backfills). */
  async drain(max = 1000): Promise<number> {
    return this.tick(max);
  }

  private async claim(): Promise<Job | null> {
    const at = now(this.deps);
    const lockedUntil = new Date(at.getTime() + LOCK_MS);
    return runCrossEnv('media_pipeline_claim', async () => {
      const result = await db.execute<{
        id: string;
        environment_id: string;
        pipeline_attempt: number;
        pipeline_started_at: Date;
        organization_id: string;
        store_id: string | null;
      }>(sql`
        with next as (
          select v.id from asset_version v
           where (v.pipeline_state = 'queued'
                  and (v.pipeline_next_at is null or v.pipeline_next_at <= ${at}))
              or (v.pipeline_state = 'running' and v.pipeline_locked_until < ${at})
           order by v.created_at
           limit 1
           for update skip locked)
        update asset_version v
           set pipeline_state = 'running',
               pipeline_attempt = v.pipeline_attempt + 1,
               pipeline_locked_until = ${lockedUntil},
               pipeline_started_at = coalesce(v.pipeline_started_at, ${at})
          from next, environment e
         where v.id = next.id and e.id = v.environment_id
        returning v.id, v.environment_id, v.pipeline_attempt, v.pipeline_started_at,
                  e.organization_id, e.store_id`);
      const row = result.rows[0];
      if (!row) return null;
      return {
        versionId: row.id,
        environmentId: row.environment_id,
        organizationId: row.organization_id,
        storeId: row.store_id,
        attempt: row.pipeline_attempt,
        startedAt: new Date(row.pipeline_started_at),
      };
    });
  }

  private scope(job: Job) {
    return {
      kind: 'environment' as const,
      organizationId: job.organizationId,
      environmentId: job.environmentId,
    };
  }

  private async run(job: Job): Promise<void> {
    const loaded = await runInScope(this.scope(job), async (): Promise<Loaded | null> => {
      const [version] = await db
        .select()
        .from(schema.assetVersion)
        .where(eq(schema.assetVersion.id, job.versionId))
        .limit(1);
      if (!version) return null;
      const [asset] = await db
        .select()
        .from(schema.asset)
        .where(eq(schema.asset.id, version.asset_id))
        .limit(1);
      const [settings] = await db.select().from(schema.mediaSettings).limit(1);
      if (!asset || !settings) return null;
      const session =
        version.upload_session_id === null
          ? null
          : ((
              await db
                .select()
                .from(schema.uploadSession)
                .where(eq(schema.uploadSession.id, version.upload_session_id))
                .limit(1)
            )[0] ?? null);
      return { version, asset, session, settings };
    });
    if (!loaded) return;

    let outcome: Outcome;
    try {
      outcome = await this.process(job, loaded);
    } catch (error) {
      outcome = {
        type: 'retry',
        steps: [],
        code: 'PROCESSING_ERROR',
        message: error instanceof Error ? error.message : 'unknown error',
        step: 'process',
      };
    }
    if (outcome.type === 'ok' && outcome.body !== null) {
      // The cleaned original replaces the upload at the same key (§8.2.1).
      await this.deps.storage.put(loaded.version.storage_key, outcome.body, outcome.mime);
    }
    if (outcome.type === 'quarantine') {
      await this.quarantineObject(job, loaded);
    }
    await runInScope(this.scope(job), () => this.finish(job, loaded, outcome));
  }

  // ---------------------------------------------------------------------------------------
  // Steps: no database in here.

  private async process(job: Job, loaded: Loaded): Promise<Outcome> {
    const steps: Step[] = [];
    const record = (key: string, status: string, detail?: unknown) => {
      steps.push({
        key,
        status,
        at: now(this.deps).toISOString(),
        ...(detail === undefined ? {} : { detail }),
      });
    };
    try {
      const { version, asset, settings } = loaded;

      const object = await this.deps.storage.get(version.storage_key);
      if (object === null) {
        throw new Stop({
          type: 'retry',
          steps,
          code: 'UPLOAD_INCOMPLETE',
          message: 'The stored file is missing.',
          step: 'fetch',
        });
      }

      // 1. checksum
      const checksum = createHash('sha256').update(object).digest('hex');
      if (checksum !== version.uploaded_checksum_sha256) {
        record('checksum', 'failed');
        throw new Stop({
          type: 'fail',
          steps,
          code: 'CHECKSUM_MISMATCH',
          message: 'The stored file does not match the checksum it was verified with.',
          step: 'checksum',
        });
      }
      record('checksum', 'done');

      // 2. sniff (BR-F09-32)
      const sniffed = await sniffFile(object.subarray(0, HEAD_BYTES), version.original_filename);
      const forbidden = forbiddenFile(sniffed, version.original_filename);
      if (forbidden) {
        record('sniff', 'failed', { mime_type: sniffed.mime, reason: forbidden.reason });
        throw new Stop({
          type: 'fail',
          steps,
          code: 'FORBIDDEN_FILE_TYPE',
          message: forbidden.hint,
          step: 'sniff',
        });
      }
      const kind = kindOfMime(settings.allowed_mime_types, sniffed.mime);
      if (kind === null) {
        record('sniff', 'failed', { mime_type: sniffed.mime });
        throw new Stop({
          type: 'fail',
          steps,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: `Files of type ${sniffed.mime} are not allowed in this environment.`,
          step: 'sniff',
        });
      }
      if (
        loaded.session?.replace_asset_id !== null &&
        loaded.session?.replace_asset_id !== undefined &&
        asset.kind !== kind &&
        kind !== 'other'
      ) {
        record('sniff', 'failed', { mime_type: sniffed.mime, kind });
        throw new Stop({
          type: 'fail',
          steps,
          code: 'KIND_MISMATCH',
          message: `The new file is ${kind}; the asset is ${asset.kind}.`,
          step: 'sniff',
        });
      }
      record('sniff', 'done', { mime_type: sniffed.mime, kind });

      // 3. scan (BR-F09-42)
      const mustScan =
        settings.virus_scan === 'all' || (settings.virus_scan === 'non_images' && kind !== 'image');
      let scan: 'clean' | 'skipped' = 'skipped';
      if (mustScan) {
        let verdict: Awaited<ReturnType<MediaDependencies['scanner']['scan']>>;
        try {
          verdict = await this.deps.scanner.scan(object);
        } catch (error) {
          const waited = now(this.deps).getTime() - job.startedAt.getTime();
          const message = error instanceof Error ? error.message : 'scanner unavailable';
          record('scan', 'error', { message });
          throw new Stop(
            waited >= SCAN_GIVE_UP_MS
              ? {
                  type: 'fail',
                  steps,
                  code: 'SCAN_UNAVAILABLE',
                  message: 'The virus scan could not run.',
                  step: 'scan',
                }
              : { type: 'retry', steps, code: 'SCAN_UNAVAILABLE', message, step: 'scan' },
          );
        }
        if (!verdict.clean) {
          record('scan', 'infected', { signature: verdict.signature });
          throw new Stop({ type: 'quarantine', steps, signature: verdict.signature });
        }
        scan = 'clean';
        record('scan', 'done');
      } else {
        record('scan', 'skipped');
      }

      // 4. kind pipeline
      let body: Uint8Array | null = null;
      let image: ImageAnalysis | null = null;
      const mime = sniffed.mime;
      let bytes = object.byteLength;
      let finalChecksum = checksum;
      if (kind === 'image') {
        let source: Uint8Array = object;
        if (mime === 'image/svg+xml') {
          if (settings.svg_policy === 'reject') {
            record('image', 'failed');
            throw new Stop({
              type: 'fail',
              steps,
              code: 'UNSUPPORTED_MEDIA_TYPE',
              message: 'SVG files are not accepted in this environment.',
              step: 'image',
            });
          }
          if (settings.svg_policy === 'sanitize') {
            const cleaned = sanitizeSvg(Buffer.from(object).toString('utf8'));
            source = Buffer.from(cleaned.svg, 'utf8');
            body = source;
            record('svg_sanitize', 'done', { removed: cleaned.removed });
          }
          // SVG has no pixels to analyze here; the rasterizer arrives with delivery (F09.4).
          bytes = source.byteLength;
          finalChecksum = createHash('sha256').update(source).digest('hex');
          record('image', 'skipped', { reason: 'vector' });
        } else {
          image = await analyzeImage(object, {
            maxMegapixels: settings.max_image_megapixels,
            retainExifFields: settings.retain_exif_fields,
          });
          const cleaned = await prepareOriginal(object, image.format, image.orientation, {
            stripMetadata: settings.strip_metadata,
            stripGps: settings.strip_gps,
          });
          if (cleaned.bytes !== object) {
            body = cleaned.bytes;
            bytes = cleaned.bytes.byteLength;
            finalChecksum = createHash('sha256').update(cleaned.bytes).digest('hex');
          }
          record('image', 'done', {
            width: image.width,
            height: image.height,
            reencoded: cleaned.reencoded,
          });
        }
      }
      const deferred = ['video', 'audio', 'model_3d', 'spin_360'].includes(kind);
      if (deferred) record(kind, 'deferred');

      return {
        type: 'ok',
        steps,
        mime,
        kind,
        extension: sniffed.extension ?? extensionOf(version.original_filename),
        bytes,
        checksum: finalChecksum,
        body,
        scan,
        image,
        deferred,
      };
    } catch (error) {
      if (error instanceof Stop) return error.outcome;
      if (error instanceof MediaProcessingError) {
        record('image', 'failed', { code: error.code });
        return { type: 'fail', steps, code: error.code, message: error.message, step: 'image' };
      }
      throw error;
    }
  }

  private async quarantineObject(job: Job, loaded: Loaded): Promise<void> {
    const key = `env/${job.environmentId}/quarantine/${loaded.version.id}`;
    try {
      await this.deps.storage.copy(loaded.version.storage_key, key);
    } finally {
      await this.deps.storage.delete(loaded.version.storage_key);
    }
  }

  // ---------------------------------------------------------------------------------------
  // The result, in one transaction.

  private async finish(job: Job, loaded: Loaded, outcome: Outcome): Promise<void> {
    const at = now(this.deps);
    const { version, session } = loaded;
    const [asset] = await db
      .select()
      .from(schema.asset)
      .where(eq(schema.asset.id, loaded.asset.id))
      .for('update')
      .limit(1);
    if (!asset) return;
    const replacing = !version.is_current && asset.current_version_id !== null;
    const processing = {
      ...(asset.processing as Record<string, unknown>),
      steps: outcome.steps,
      attempt: job.attempt,
    };

    if (outcome.type === 'retry') {
      if (job.attempt < MAX_ATTEMPTS) {
        await db
          .update(schema.assetVersion)
          .set({
            pipeline_state: 'queued',
            pipeline_next_at: new Date(at.getTime() + retryDelayMs(job.attempt)),
            pipeline_locked_until: null,
          })
          .where(eq(schema.assetVersion.id, version.id));
        if (!replacing) {
          await db
            .update(schema.asset)
            .set({ processing: { ...processing, last_error: outcome.message } })
            .where(eq(schema.asset.id, asset.id));
        }
        return;
      }
      await this.fail(
        job,
        loaded,
        asset,
        {
          type: 'fail',
          steps: outcome.steps,
          code: outcome.code,
          message: outcome.message,
          step: outcome.step,
        },
        at,
      );
      return;
    }

    if (outcome.type === 'fail') {
      await this.fail(job, loaded, asset, outcome, at);
      return;
    }

    if (outcome.type === 'quarantine') {
      await db
        .update(schema.assetVersion)
        .set({
          pipeline_state: 'done',
          pipeline_locked_until: null,
          scan_status: 'infected',
          is_current: false,
        })
        .where(eq(schema.assetVersion.id, version.id));
      if (!replacing) {
        await db
          .update(schema.asset)
          .set({
            status: 'quarantined',
            scan_status: 'infected',
            scan_signature: outcome.signature,
            processing,
            failure_code: 'INFECTED',
            failure_message: 'The virus scan flagged the file.',
            current_version_id: null,
          })
          .where(eq(schema.asset.id, asset.id));
      }
      await emitEvent({
        type: 'asset.quarantined',
        subject: { id: asset.id },
        data: {
          asset_id: assetId(asset.id),
          signature: outcome.signature,
          uploaded_by: version.created_by_id,
        },
        actor: { type: 'system', id: null },
      });
      await this.closeSession(session, 'failed', 'INFECTED', at);
      await this.auditSystem(
        job,
        asset,
        'asset.quarantine',
        { status: asset.status },
        { status: 'quarantined' },
      );
      await refreshFolderStats([asset.folder_id]);
      return;
    }

    // Success.
    const image = outcome.image;
    const dimension = image ? dimensionColumns(image.width, image.height) : {};
    const common = {
      mime_type: outcome.mime,
      extension: outcome.extension,
      bytes: outcome.bytes,
      checksum_sha256: outcome.checksum,
      scan_status: outcome.scan,
      scan_signature: null,
      processing,
      failure_code: null,
      failure_message: null,
      ...dimension,
      ...(image
        ? {
            has_alpha: image.hasAlpha,
            is_animated: image.isAnimated,
            frame_count: image.frameCount,
            dominant_colors: image.dominantColors,
            blurhash: image.blurhash,
            lqip_data_uri: image.lqip,
            exif: image.exif,
            metadata_stripped: loaded.settings.strip_metadata || loaded.settings.strip_gps,
          }
        : {}),
    } satisfies Partial<typeof schema.asset.$inferInsert>;
    const versionPatch = {
      mime_type: outcome.mime,
      bytes: outcome.bytes,
      checksum_sha256: outcome.checksum,
      scan_status: outcome.scan,
      pipeline_state: 'done' as const,
      pipeline_locked_until: null,
      ...(image ? { width: image.width, height: image.height } : {}),
    };

    if (outcome.deferred) {
      // The kind's processor (F09.6 / F09.8 / F09.9 / F09.10) completes the version later.
      await db
        .update(schema.assetVersion)
        .set({
          ...versionPatch,
          pipeline_state: 'queued',
          pipeline_next_at: new Date(at.getTime() + 24 * 3600_000),
        })
        .where(eq(schema.assetVersion.id, version.id));
      await db
        .update(schema.asset)
        .set({ ...common, kind: outcome.kind })
        .where(eq(schema.asset.id, asset.id));
      return;
    }

    await db
      .update(schema.assetVersion)
      .set(versionPatch)
      .where(eq(schema.assetVersion.id, version.id));
    let updated: AssetRow | undefined;
    if (replacing) {
      const retention = loaded.settings.version_retention_days;
      await db
        .update(schema.assetVersion)
        .set({
          is_current: false,
          replaced_at: at,
          purge_after: new Date(at.getTime() + retention * 24 * 3600_000),
        })
        .where(
          sql`${schema.assetVersion.asset_id} = ${asset.id} and ${schema.assetVersion.is_current}`,
        );
      await db
        .update(schema.assetVersion)
        .set({ is_current: true })
        .where(eq(schema.assetVersion.id, version.id));
      [updated] = await db
        .update(schema.asset)
        .set({
          ...common,
          current_version_id: version.id,
          version_number: version.version_number,
          delivery_rev: sql`${schema.asset.delivery_rev} + 1`,
          original_filename: version.original_filename,
          uploaded_at: at,
        })
        .where(eq(schema.asset.id, asset.id))
        .returning();
    } else {
      [updated] = await db
        .update(schema.asset)
        .set({ ...common, kind: outcome.kind, status: 'ready', ready_at: at, uploaded_at: at })
        .where(eq(schema.asset.id, asset.id))
        .returning();
    }
    if (!updated) return;
    // §8.2 step 12: pre-generated preset renditions of the version that is now current.
    await queueRenditions(updated, version);
    const [presented] = await presentAssets([updated]);
    if (!presented) return;
    if (replacing) {
      await emitEvent({
        type: 'asset.file_replaced',
        subject: { id: asset.id },
        data: {
          asset: presented,
          previous_version_number: asset.version_number,
          new_version_number: version.version_number,
          delivery_rev: updated.delivery_rev,
        },
        actor: { type: 'system', id: null },
      });
    } else {
      await emitEvent({
        type: 'asset.ready',
        subject: { id: asset.id },
        data: presented,
        actor: { type: 'system', id: null },
      });
    }
    await this.closeSession(session, 'completed', null, at);
    await this.auditSystem(
      job,
      asset,
      replacing ? 'asset.replace' : 'asset.process',
      { status: asset.status, version_number: asset.version_number },
      { status: updated.status, version_number: updated.version_number },
    );
    await refreshFolderStats([asset.folder_id]);
  }

  private async fail(
    job: Job,
    loaded: Loaded,
    asset: AssetRow,
    outcome: Failure,
    at: Date,
  ): Promise<void> {
    const { version, session } = loaded;
    const replacing = !version.is_current && asset.current_version_id !== null;
    await db
      .update(schema.assetVersion)
      .set({ pipeline_state: 'failed', pipeline_locked_until: null })
      .where(eq(schema.assetVersion.id, version.id));
    if (!replacing) {
      await db
        .update(schema.asset)
        .set({
          status: 'failed',
          failure_code: outcome.code,
          failure_message: outcome.message,
          processing: {
            ...(asset.processing as Record<string, unknown>),
            steps: outcome.steps,
            attempt: job.attempt,
          },
        })
        .where(eq(schema.asset.id, asset.id));
    }
    // A rejected file is not kept (BR-F09-32): nothing of it stays deliverable.
    if (
      [
        'FORBIDDEN_FILE_TYPE',
        'UNSUPPORTED_MEDIA_TYPE',
        'CHECKSUM_MISMATCH',
        'KIND_MISMATCH',
      ].includes(outcome.code)
    ) {
      await this.deps.storage.delete(version.storage_key);
    }
    await emitEvent({
      type: 'asset.processing_failed',
      subject: { id: asset.id },
      data: {
        asset: await this.snapshot(asset.id),
        version_number: version.version_number,
        failure_code: outcome.code,
        failure_message: outcome.message,
        step: outcome.step,
      },
      actor: { type: 'system', id: null },
    });
    await this.closeSession(session, 'failed', outcome.code, at);
    await this.auditSystem(
      job,
      asset,
      'asset.process_failed',
      { status: asset.status },
      { status: replacing ? asset.status : 'failed', failure_code: outcome.code },
    );
    await refreshFolderStats([asset.folder_id]);
  }

  private async snapshot(assetUuid: string) {
    const [row] = await db
      .select()
      .from(schema.asset)
      .where(eq(schema.asset.id, assetUuid))
      .limit(1);
    const [presented] = row ? await presentAssets([row]) : [];
    if (!presented) throw new Error('asset vanished while processing');
    return presented;
  }

  private async closeSession(
    session: SessionRow | null,
    status: 'completed' | 'failed',
    errorCode: string | null,
    at: Date,
  ): Promise<void> {
    if (!session || !['verifying', 'uploaded'].includes(session.status)) return;
    const [row] = await db
      .update(schema.uploadSession)
      .set({
        status,
        error_code: errorCode,
        ...(status === 'completed' ? { completed_at: at } : {}),
        version: sql`${schema.uploadSession.version} + 1`,
      })
      .where(eq(schema.uploadSession.id, session.id))
      .returning();
    if (!row) return;
    await emitEvent({
      type: status === 'completed' ? 'upload_session.completed' : 'upload_session.failed',
      subject: { id: row.id },
      data: presentSession(row),
      actor: { type: 'system', id: null },
    });
  }

  private async auditSystem(
    job: Job,
    asset: AssetRow,
    operation: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.write({
      operation,
      action: 'update',
      organizationId: job.organizationId,
      storeId: job.storeId,
      environmentId: job.environmentId,
      resource: { type: 'asset', id: asset.id, display: asset.name },
      actor: { type: 'system', id: null },
      before,
      after,
      requestId: randomUUID(),
    });
  }
}
