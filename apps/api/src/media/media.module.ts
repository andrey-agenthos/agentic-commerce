import {
  assetBulkDelete,
  assetDelete,
  assetEmptyTrash,
  assetPurge,
  assetRestore,
  assetUsages,
  assetReplaceFile,
  assetSignedUrl,
  mediaSettingsUpdate,
  mediaSettingsRotateSigningSecret,
  mediaSettingsRotatePathToken,
  assetVersions,
  assetRevertVersion,
  assetBulkUpdate,
  assetFacets,
  assetFolderCreate,
  assetFolderDelete,
  assetFolderList,
  assetFolderUpdate,
  assetGet,
  assetList,
  assetMove,
  assetSrcset,
  assetTransformUrl,
  assetPreviewUrls,
  assetImportFromUrl,
  mediaAttachFromUrls,
  mediaFindIssues,
  mediaGenerateAltTexts,
  assetTagDelete,
  assetTagList,
  assetTagRename,
  assetTranslate,
  assetTranslations,
  assetUpdate,
  assetUploadInline,
  imageTransformPresetCreate,
  imageTransformPresetDelete,
  imageTransformPresetGet,
  imageTransformPresetList,
  imageTransformPresetPreview,
  imageTransformPresetUpdate,
  mediaAsset,
  mediaAssets,
  mediaSrcset,
  mediaSettingsGet,
  uploadSessionCancel,
  uploadSessionComplete,
  uploadSessionCreate,
  uploadSessionGet,
  uploadSessionGetPartUrls,
  uploadSessionList,
  uploadSessionReportParts,
  uploadSessionRetry,
} from '@commerce/contracts';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import type { Redis } from 'ioredis';
import { DatabaseAuditWriter } from '../audit/writer.js';
import type { AuditWriter } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { folderHandlers, settingsHandlers, tagHandlers } from './folders.handlers.js';
import { deliveryHandlers } from './delivery.handlers.js';
import { assetHandlers } from './media.handlers.js';
import { presetHandlers } from './presets.handlers.js';
import { trashHandlers } from './trash.handlers.js';
import { privateHandlers } from './private.handlers.js';
import { versionHandlers } from './versions.handlers.js';
import { purgeExpiredVersions } from './versions.js';
import { uploadHandlers } from './uploads.handlers.js';
import { compositeHandlers } from './composites.handlers.js';
import { MediaDeliveryController } from './delivery.controller.js';
import { MEDIA_DEPENDENCIES, MEDIA_OPTIONS } from './media.tokens.js';
import { MediaPipelineRunner } from './pipeline.js';
import { purgeDueAssets, reconcileAllUsages } from './trash.js';
import { RenditionRunner } from './renditions.js';
import { ImportRunner, importFromUrl } from './imports.js';
import { defaultMediaDependencies, type MediaDependencies } from './ports.js';

export type MediaModuleOptions = Partial<MediaDependencies> & {
  audit?: AuditWriter;
  /** Runs the F09.3 ingestion pipeline in this process every so many milliseconds (off when unset). */
  pipelineIntervalMs?: number;
  /** The Redis connection of the scheduled jobs; without it the purge and reconciliation jobs do not run. */
  jobsConnection?: Redis;
};

/** The worker schedules these jobs (apps/worker/src/jobs); the API runs them (F09 §8.9.2, §8.10). */
export const MEDIA_PURGE_JOB = 'media.purge';
export const MEDIA_VERSION_PURGE_JOB = 'media.version_purge';
export const MEDIA_USAGE_RECONCILE_JOB = 'media.usage_reconcile';

/** Binds the F09.1 operations (assets, folders, tags, translations, media settings) and the F09.2 upload sessions. */
@Module({})
export class MediaModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #jobs: RunningJobs[] = [];

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(MEDIA_OPTIONS) private readonly options: MediaModuleOptions,
    @Inject(MEDIA_DEPENDENCIES) private readonly deps: MediaDependencies,
  ) {}

  static forRoot(options: MediaModuleOptions = {}): DynamicModule {
    return {
      module: MediaModule,
      controllers: [MediaDeliveryController],
      providers: [
        { provide: MEDIA_OPTIONS, useValue: options },
        {
          provide: MEDIA_DEPENDENCIES,
          useFactory: (): MediaDependencies => {
            const overrides: MediaModuleOptions = { ...options };
            delete overrides.audit;
            delete overrides.pipelineIntervalMs;
            delete overrides.jobsConnection;
            return { ...defaultMediaDependencies(), ...overrides };
          },
        },
      ],
    };
  }

  onModuleInit(): void {
    const { audit = new DatabaseAuditWriter(), pipelineIntervalMs } = this.options;
    const deps = this.deps;
    const assets = assetHandlers(deps, audit);
    const folders = folderHandlers(audit, deps);
    const tags = tagHandlers(audit);
    const uploads = uploadHandlers(deps, audit);
    const presets = presetHandlers(audit, deps);
    const delivery = deliveryHandlers(deps);
    const trash = trashHandlers(deps, audit);
    const versions = versionHandlers(deps, audit);
    const priv = privateHandlers(deps, audit);
    const composites = compositeHandlers(deps, audit, assets);
    const h = this.handlers;
    h.implement(assetGet, assets.get);
    h.implement(assetList, assets.list);
    h.implement(assetFacets, assets.facets);
    h.implement(assetUpdate, assets.update);
    h.implement(assetBulkUpdate, assets.bulkUpdate);
    h.implement(assetMove, assets.move);
    h.implement(assetTranslate, assets.translate);
    h.implement(assetTranslations, assets.translations);
    h.implement(assetDelete, trash.delete);
    h.implement(assetBulkDelete, trash.bulkDelete);
    h.implement(assetRestore, trash.restore);
    h.implement(assetPurge, trash.purge);
    h.implement(assetEmptyTrash, trash.emptyTrash);
    h.implement(assetUsages, trash.usages);
    h.implement(assetReplaceFile, versions.replaceFile);
    h.implement(assetSignedUrl, priv.signedUrl);
    h.implement(mediaSettingsUpdate, priv.update);
    h.implement(mediaSettingsRotateSigningSecret, priv.rotateSigningSecret);
    h.implement(mediaSettingsRotatePathToken, priv.rotatePathToken);
    h.implement(assetVersions, versions.list);
    h.implement(assetRevertVersion, versions.revert);
    h.implement(assetFolderList, folders.list);
    h.implement(assetFolderCreate, folders.create);
    h.implement(assetFolderUpdate, folders.update);
    h.implement(assetFolderDelete, folders.delete);
    h.implement(assetTagList, tags.list);
    h.implement(assetTagRename, tags.rename);
    h.implement(assetTagDelete, tags.delete);
    h.implement(mediaSettingsGet, settingsHandlers.get);
    h.implement(uploadSessionCreate, uploads.create);
    h.implement(uploadSessionGet, uploads.get);
    h.implement(uploadSessionList, uploads.list);
    h.implement(uploadSessionGetPartUrls, uploads.getPartUrls);
    h.implement(uploadSessionReportParts, uploads.reportParts);
    h.implement(uploadSessionComplete, uploads.complete);
    h.implement(uploadSessionCancel, uploads.cancel);
    h.implement(uploadSessionRetry, uploads.retry);
    h.implement(assetUploadInline, uploads.uploadInline);
    h.implement(assetImportFromUrl, (input, context) => importFromUrl(input, context, deps, audit));
    h.implement(mediaFindIssues, composites.findIssues);
    h.implement(mediaAttachFromUrls, composites.attachFromUrls);
    h.implement(mediaGenerateAltTexts, composites.generateAltTexts);
    h.implement(imageTransformPresetList, presets.list);
    h.implement(imageTransformPresetGet, presets.get);
    h.implement(imageTransformPresetCreate, presets.create);
    h.implement(imageTransformPresetUpdate, presets.update);
    h.implement(imageTransformPresetDelete, presets.delete);
    h.implement(imageTransformPresetPreview, delivery.preview);
    h.implement(assetTransformUrl, delivery.transformUrl);
    h.implement(assetSrcset, delivery.srcset);
    h.implement(assetPreviewUrls, delivery.previewUrls);
    h.implement(mediaSrcset, delivery.storefrontSrcset);
    h.implement(mediaAsset, delivery.storefrontAsset);
    h.implement(mediaAssets, delivery.storefrontAssets);

    if (pipelineIntervalMs !== undefined) {
      const runner = new MediaPipelineRunner(deps, audit);
      const renditions = new RenditionRunner(deps);
      const imports = new ImportRunner(deps, audit);
      const log = new Logger('media-pipeline');
      this.#timer = setInterval(() => {
        if (this.#running) return;
        this.#running = true;
        runner
          .tick()
          .then(() => imports.tick())
          .then(() => renditions.tick())
          .catch((error: unknown) => {
            log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
          })
          .finally(() => {
            this.#running = false;
          });
      }, pipelineIntervalMs);
      this.#timer.unref();
    }
  }

  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    const audit = this.options.audit ?? new DatabaseAuditWriter();
    const log = new Logger('media-jobs');
    const onError = (error: unknown) => {
      log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    };
    this.#jobs.push(
      startJobProcessor(
        MEDIA_PURGE_JOB,
        async () => {
          await purgeDueAssets(this.deps, audit);
        },
        { connection, onError },
      ),
      startJobProcessor(
        MEDIA_VERSION_PURGE_JOB,
        async () => {
          await purgeExpiredVersions(this.deps);
        },
        { connection, onError },
      ),
      startJobProcessor(
        MEDIA_USAGE_RECONCILE_JOB,
        async () => {
          const outcome = await reconcileAllUsages();
          if (outcome.drift > 0) log.warn(`media.usage_drift ${String(outcome.drift)}`);
        },
        { connection, onError },
      ),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    await Promise.all(this.#jobs.map((job) => job.stop()));
  }
}
