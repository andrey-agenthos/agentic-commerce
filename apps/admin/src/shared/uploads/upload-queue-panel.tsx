import { ChevronDown, ChevronUp, Pause, Play, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT } from '../i18n';
import { Button } from '../ui/button';
import { StatusBadge, type StatusTone } from '../ui/status-badge';
import { Tooltip } from '../ui/tooltip';
import { uploadMessages as m } from './messages';
import type { UploadItem, UploadState } from './queue';
import { useUploadQueue, useUploads } from './upload-queue-provider';

const TONE: Record<UploadState, StatusTone> = {
  queued: 'neutral',
  hashing: 'info',
  uploading: 'info',
  paused: 'warn',
  processing: 'info',
  duplicate: 'warn',
  ready: 'ok',
  failed: 'bad',
  canceled: 'neutral',
};

function errorText(t: ReturnType<typeof useT>, code: string): string {
  return code === 'TRANSFER' ? t(m.errors.TRANSFER) : t(m.errors.generic, { code });
}

function Row({ item }: { item: UploadItem }) {
  const t = useT();
  const format = useFormat();
  const queue = useUploadQueue();
  if (!queue) return null;
  const elapsed =
    item.startedAt !== null && item.progressAt !== null ? item.progressAt - item.startedAt : 0;
  const sent = item.progress * item.bytes;
  const speed = elapsed > 0 ? sent / (elapsed / 1000) : 0;
  const showSpeed = item.state === 'uploading' && speed > 0 && item.progress < 1;
  return (
    <li className="border-border flex flex-col gap-1 border-b px-3 py-2 last:border-b-0">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{item.name}</span>
        <StatusBadge tone={TONE[item.state]}>{t(m.states[item.state])}</StatusBadge>
        {item.state === 'uploading' && item.multipart ? (
          <Tooltip content={t(m.pause, { name: item.name })}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t(m.pause, { name: item.name })}
              onClick={() => {
                queue.pause(item.id);
              }}
            >
              <Pause className="size-3.5" />
            </Button>
          </Tooltip>
        ) : null}
        {item.state === 'paused' ? (
          <Tooltip content={t(m.resume, { name: item.name })}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t(m.resume, { name: item.name })}
              onClick={() => {
                queue.resume(item.id);
              }}
            >
              <Play className="size-3.5" />
            </Button>
          </Tooltip>
        ) : null}
        {item.state === 'failed' ? (
          <Tooltip content={t(m.retry, { name: item.name })}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t(m.retry, { name: item.name })}
              onClick={() => {
                queue.retry(item.id);
              }}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          </Tooltip>
        ) : null}
        {['queued', 'hashing', 'uploading', 'paused'].includes(item.state) ? (
          <Tooltip content={t(m.cancel, { name: item.name })}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t(m.cancel, { name: item.name })}
              onClick={() => {
                void queue.cancel(item.id);
              }}
            >
              <X className="size-3.5" />
            </Button>
          </Tooltip>
        ) : null}
      </div>
      {item.state === 'uploading' || item.state === 'paused' ? (
        <div
          role="progressbar"
          aria-label={item.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(item.progress * 100)}
          className="bg-subtle h-1 overflow-hidden rounded"
        >
          <div
            className="bg-inverse-bg h-full"
            style={{ width: `${String(item.progress * 100)}%` }}
          />
        </div>
      ) : null}
      {showSpeed ? (
        <span className="text-muted-fg num text-xs">
          {t(m.speed, {
            speed: format.bytes(Math.round(speed)),
            eta: format.duration(Math.ceil((item.bytes - sent) / speed)),
          })}
        </span>
      ) : null}
      {item.state === 'failed' && item.error !== null ? (
        <span className="text-bad-fg text-xs">{errorText(t, item.error)}</span>
      ) : null}
      {item.state === 'duplicate' ? (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-fg flex-1">{t(m.duplicate)}</span>
          <Button
            size="sm"
            onClick={() => {
              void queue.useExisting(item.id);
            }}
          >
            {t(m.useExisting)}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              queue.keepBoth(item.id);
            }}
          >
            {t(m.keepBoth)}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** The upload queue tray (F09 §12.3): visible on every store screen while it has rows. */
export function UploadQueuePanel() {
  const t = useT();
  const items = useUploads();
  const queue = useUploadQueue();
  const [open, setOpen] = useState(true);
  if (!queue || items.length === 0) return null;
  const done = items.filter((item) => item.state === 'ready' || item.state === 'processing').length;
  return (
    <section
      aria-label={t(m.panel)}
      className="bg-bg border-border fixed right-4 bottom-20 z-30 flex w-96 flex-col rounded-lg border shadow-lg"
    >
      <header className="border-border flex items-center gap-2 border-b px-3 py-2">
        <span className="text-sm font-medium">{t(m.panel)}</span>
        <span className="text-muted-fg num text-xs">
          {t(m.summary, { done, total: items.length })}
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => {
            queue.clearFinished();
          }}
        >
          {t(m.clear)}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t(open ? m.collapse : m.expand)}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
        </Button>
      </header>
      {open ? (
        <ul className="max-h-72 overflow-auto">
          {items.map((item) => (
            <Row key={item.id} item={item} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
