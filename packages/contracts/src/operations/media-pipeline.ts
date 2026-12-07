// F09 media library, slice F09.3 (ingestion pipeline): the events of §14 that the pipeline emits.
// The pipeline has no operations of its own; its state shows on `asset.get` (`status`,
// `processing`, `scan_status`, `failure_code`) and on the upload session.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { AssetSchema, SAMPLE_ASSET } from './media.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);

export const assetReady = eventRegistry.define({
  type: 'asset.ready',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'The pipeline finished the first version of an asset: it is checked, scanned, cleaned and can be delivered.',
  data: AssetSchema,
  sample: { ...SAMPLE_ASSET, status: 'ready', scan_status: 'clean' },
  requiredPermission: 'assets:read',
});

export const assetProcessingFailed = eventRegistry.define({
  type: 'asset.processing_failed',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'A version could not be processed. `failure_code` says why (F09 §13); a first version leaves the asset `failed`, a replacement leaves the previous version current.',
  data: z.object({
    asset: AssetSchema,
    version_number: z.number().int(),
    failure_code: z.string(),
    failure_message: z.string(),
    step: z.string(),
  }),
  sample: {
    asset: { ...SAMPLE_ASSET, status: 'failed', failure_code: 'FORBIDDEN_FILE_TYPE' },
    version_number: 1,
    failure_code: 'FORBIDDEN_FILE_TYPE',
    failure_message: 'Executable files cannot be stored in the media library.',
    step: 'sniff',
  },
  requiredPermission: 'assets:read',
});

export const assetQuarantined = eventRegistry.define({
  type: 'asset.quarantined',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'The virus scan flagged the file. It was moved out of the delivery path and is not retrievable.',
  data: z.object({
    asset_id: AssetRef,
    signature: z.string(),
    uploaded_by: z.string().nullable(),
  }),
  sample: {
    asset_id: 'ast_0000000000000000000000',
    signature: 'Win.Test.EICAR_HDB-1',
    uploaded_by: null,
  },
  requiredPermission: 'assets:read',
});

export const assetFileReplaced = eventRegistry.define({
  type: 'asset.file_replaced',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'A new version became the current one (the pipeline finished a replacement). Delivery URLs change with `delivery_rev`.',
  data: z.object({
    asset: AssetSchema,
    previous_version_number: z.number().int(),
    new_version_number: z.number().int(),
    delivery_rev: z.number().int(),
    /** Set when the change was `asset.revert_version`: the version number that was current before. */
    reverted_from: z.number().int().optional(),
  }),
  sample: {
    asset: { ...SAMPLE_ASSET, status: 'ready' },
    previous_version_number: 1,
    new_version_number: 2,
    delivery_rev: 2,
  },
  requiredPermission: 'assets:read',
});
