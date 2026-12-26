import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetUpdate, type Asset } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, useFailureToast } from '../../../shared/ui';
import { mediaMessages as m } from '../lib/messages';
import { refreshAssets } from './delete-dialog';

type FocalPointEditorProps = {
  api: ApiClientOptions;
  asset: Asset;
  url: string | undefined;
  canWrite: boolean;
};

const CROPS = ['1:1', '4:5', '16:9', '16:7'] as const;
const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000;

/**
 * §8.4 / §12.2 focal point: click (or the arrow keys) sets the point crops keep in view; the strip
 * below previews the common aspect ratios with it. Saved at once with `asset.update`.
 */
export function FocalPointEditor({ api, asset, url, canWrite }: FocalPointEditorProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const [point, setPoint] = useState(asset.focal_point ?? { x: 0.5, y: 0.5 });
  const failed = useFailureToast();
  const save = useMutation({
    mutationFn: (next: { x: number; y: number } | null) =>
      callOperation(api, assetUpdate, {
        id: asset.id,
        expected_version: asset.version,
        focal_point: next,
      }),
    onSuccess: () => refreshAssets(queryClient),
    onError: (error) => {
      setPoint(asset.focal_point ?? { x: 0.5, y: 0.5 });
      failed(error);
    },
  });
  const commit = (next: { x: number; y: number }) => {
    const rounded = { x: round(next.x), y: round(next.y) };
    setPoint(rounded);
    save.mutate(rounded);
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    commit({
      x: (event.clientX - box.left) / box.width,
      y: (event.clientY - box.top) / box.height,
    });
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = 0.05;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    commit({ x: point.x + move[0], y: point.y + move[1] });
  };
  const position = `${String(point.x * 100)}% ${String(point.y * 100)}%`;
  const label = t(m.focalValue, { x: Math.round(point.x * 100), y: Math.round(point.y * 100) });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t(m.focalPoint)}</h3>
        {canWrite ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPoint({ x: 0.5, y: 0.5 });
              save.mutate(null);
            }}
          >
            {t(m.focalReset)}
          </Button>
        ) : null}
      </div>
      <Button
        variant="ghost"
        disabled={!canWrite}
        aria-label={label}
        className="bg-subtle relative h-auto w-full overflow-hidden p-0 hover:bg-transparent"
        onClick={onClick}
        onKeyDown={onKey}
      >
        {url ? (
          <img src={url} alt="" className="block max-h-[28rem] w-full object-contain" />
        ) : null}
        <span
          aria-hidden
          className="border-bg pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow"
          style={{ left: `${String(point.x * 100)}%`, top: `${String(point.y * 100)}%` }}
        />
      </Button>
      <p className="text-muted-fg text-xs">{canWrite ? t(m.focalHint) : label}</p>
      {url ? (
        <ul className="flex flex-wrap gap-2">
          {CROPS.map((ratio) => (
            <li key={ratio} className="flex flex-col items-center gap-1">
              <span
                className="bg-subtle block h-20 overflow-hidden rounded"
                style={{ aspectRatio: ratio.replace(':', ' / ') }}
              >
                <img
                  src={url}
                  alt=""
                  className="size-full object-cover"
                  style={{ objectPosition: position }}
                />
              </span>
              <span className="text-muted-fg num text-xs">{t(m.cropPreview, { ratio })}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
