import {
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
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import type { AuditWriter } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { folderHandlers, settingsHandlers, tagHandlers } from './folders.handlers.js';
import { deliveryHandlers } from './delivery.handlers.js';
import { assetHandlers } from './media.handlers.js';
import { presetHandlers } from './presets.handlers.js';
import { uploadHandlers } from './uploads.handlers.js';
import { MediaDeliveryController } from './delivery.controller.js';
import { MEDIA_DEPENDENCIES, MEDIA_OPTIONS } from './media.tokens.js';
import { MediaPipelineRunner } from './pipeline.js';
import { RenditionRunner } from './renditions.js';
import { defaultMediaDependencies, type MediaDependencies } from './ports.js';

export type MediaModuleOptions = Partial<MediaDependencies> & {
  audit?: AuditWriter;
  /** Runs the F09.3 ingestion pipeline in this process every so many milliseconds (off when unset). */
  pipelineIntervalMs?: number;
};

/** Binds the F09.1 operations (assets, folders, tags, translations, media settings) and the F09.2 upload sessions. */
@Module({})
export class MediaModule implements OnModuleInit, OnApplicationShutdown {
  #timer: NodeJS.Timeout | undefined;
  #running = false;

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
    const folders = folderHandlers(audit);
    const tags = tagHandlers(audit);
    const uploads = uploadHandlers(deps, audit);
    const presets = presetHandlers(audit, deps);
    const delivery = deliveryHandlers(deps);
    const h = this.handlers;
    h.implement(assetGet, assets.get);
    h.implement(assetList, assets.list);
    h.implement(assetFacets, assets.facets);
    h.implement(assetUpdate, assets.update);
    h.implement(assetBulkUpdate, assets.bulkUpdate);
    h.implement(assetMove, assets.move);
    h.implement(assetTranslate, assets.translate);
    h.implement(assetTranslations, assets.translations);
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
    h.implement(imageTransformPresetList, presets.list);
    h.implement(imageTransformPresetGet, presets.get);
    h.implement(imageTransformPresetCreate, presets.create);
    h.implement(imageTransformPresetUpdate, presets.update);
    h.implement(imageTransformPresetDelete, presets.delete);
    h.implement(imageTransformPresetPreview, delivery.preview);
    h.implement(assetTransformUrl, delivery.transformUrl);
    h.implement(assetSrcset, delivery.srcset);
    h.implement(mediaSrcset, delivery.storefrontSrcset);
    h.implement(mediaAsset, delivery.storefrontAsset);
    h.implement(mediaAssets, delivery.storefrontAssets);

    if (pipelineIntervalMs !== undefined) {
      const runner = new MediaPipelineRunner(deps, audit);
      const renditions = new RenditionRunner(deps);
      const log = new Logger('media-pipeline');
      this.#timer = setInterval(() => {
        if (this.#running) return;
        this.#running = true;
        runner
          .tick()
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

  onApplicationShutdown(): void {
    if (this.#timer) clearInterval(this.#timer);
  }
}
