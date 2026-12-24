import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { mediaSettingsGet } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { kindOfFile, precheckFile, useProblemText, useUploadQueue, useUploads } from '../uploads';
import { inputMessages as m } from './messages';

type Options = {
  client: ApiClientOptions;
  onUploaded: (assetId: string) => void;
  minWidth?: number | undefined;
  minHeight?: number | undefined;
};

/** The pixel size of a raster image, or null when the browser cannot tell (SVG, no support). */
async function sizeOf(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

/** Sends one image through the dashboard's upload queue and reports the asset it became. */
export function useImageUpload({ client, onUploaded, minWidth, minHeight }: Options) {
  const t = useT();
  const queue = useUploadQueue();
  const uploads = useUploads();
  const problemText = useProblemText();
  const settings = useQuery({
    ...operationQueryOptions(client, mediaSettingsGet, {}),
    enabled: queue !== null,
    retry: false,
  });
  const [current, setCurrent] = useState<{ id: string; url: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  // The queue outlives this field: stop listening when the field goes away.
  useEffect(() => () => stop.current?.(), []);
  const previewUrl = current?.url;
  // Object URLs hold the file in memory until they are released.
  useEffect(
    () => () => {
      if (previewUrl !== undefined) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  const upload = async (file: File) => {
    if (!queue) return;
    setProblem(null);
    if (kindOfFile(file) !== 'image') {
      setProblem(t(m.assetWrongKind));
      return;
    }
    const rejected = precheckFile(file, settings.data);
    if (rejected) {
      setProblem(problemText(rejected, file));
      return;
    }
    const size = await sizeOf(file);
    if (size && minWidth !== undefined && size.width < minWidth) {
      setProblem(t(m.assetTooSmall, { width: minWidth }));
      return;
    }
    if (size && minHeight !== undefined && size.height < minHeight) {
      setProblem(t(m.assetTooShort, { height: minHeight }));
      return;
    }
    stop.current?.();
    const [id] = queue.add([file], { visibility: 'public', dedupe: settings.data?.dedupe_mode });
    if (id === undefined) return;
    setCurrent({ id, url: URL.createObjectURL(file) });
    const check = () => {
      const item = queue.getSnapshot().find((entry) => entry.id === id);
      const failed = item === undefined || item.state === 'failed' || item.state === 'canceled';
      // An asset can be used while it is still being processed; only its bytes must have arrived.
      const arrived =
        item?.state === 'processing' || item?.state === 'ready' || item?.state === 'duplicate';
      const assetId = arrived ? (item.assetId ?? item.duplicateOf) : null;
      if (!failed && assetId === null) return;
      stop.current?.();
      stop.current = null;
      if (assetId !== null) onUploaded(assetId);
    };
    stop.current = queue.subscribe(check);
    check();
  };

  const item = current ? uploads.find((entry) => entry.id === current.id) : undefined;
  const assetId = item?.assetId ?? item?.duplicateOf ?? null;
  const failed = item?.state === 'failed';
  const sending =
    item !== undefined && ['queued', 'hashing', 'uploading', 'paused'].includes(item.state);
  return {
    /** False outside a store dashboard, where there is nothing to upload to. */
    available: queue !== null,
    upload,
    /** 0–1 while the bytes move, else null. */
    progress: sending ? item.progress : null,
    /** The file itself, shown until the store has a thumbnail of the asset. */
    localPreview: (value: string | null) =>
      current && !failed && (sending || (value !== null && value === assetId))
        ? current.url
        : undefined,
    problem: problem ?? (failed ? t(m.imageUploadFailed) : null),
  };
}
