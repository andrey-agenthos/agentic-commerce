import type { assetReplaceFile, assetRevertVersion, assetVersions } from '@commerce/contracts';
import { ApiError } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { requireAsset } from './assets.js';
import type { MediaDependencies } from './ports.js';
import { presentAssets } from './present.js';
import { actorFromContext } from './trash.js';
import { createSession, presentSession } from './uploads.js';
import { listVersions, revertVersion } from './versions.js';

export function versionHandlers(deps: MediaDependencies, audit: AuditWriter) {
  return {
    replaceFile: (async (input, context) => {
      await requireAsset(input.id);
      const created = await createSession(
        {
          ...input.upload,
          replace_asset_id: input.id,
          ...(input.change_note === undefined ? {} : { change_note: input.change_note }),
        },
        context,
        deps,
        audit,
      );
      if (created.upload.mode === 'none') throw new ApiError({ code: 'INTERNAL' });
      const session = presentSession(created.row);
      if (session.asset_id === null) throw new ApiError({ code: 'INTERNAL' });
      return { session, asset_id: session.asset_id, upload: created.upload };
    }) satisfies OperationHandler<typeof assetReplaceFile>,

    list: (async (input) => ({
      items: await listVersions(input.id),
    })) satisfies OperationHandler<typeof assetVersions>,

    revert: (async (input, context) => {
      const row = await revertVersion(
        input.id,
        input.version_number,
        actorFromContext(context),
        deps,
        audit,
      );
      const [asset] = await presentAssets([row]);
      if (!asset) throw new ApiError({ code: 'INTERNAL' });
      return asset;
    }) satisfies OperationHandler<typeof assetRevertVersion>,
  };
}
