import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetGet } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { ImagePlus } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useFormat, useT } from '../i18n';
import { Button, Input, cn } from '../ui';
import { usePreviews } from '../uploads';
import { AssetPicker } from './asset-picker';
import { inputMessages as m } from './messages';
import { useImageUpload } from './use-image-upload';

type Props = {
  label: string;
  /** Where the image is used and what works best. */
  help?: string;
  client: ApiClientOptions;
  /** `ast_…` or null. */
  value: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  minWidth?: number;
  minHeight?: number;
  error?: string | undefined;
  /** A dark tile, for an image made for dark backgrounds. */
  onDark?: boolean;
};

/**
 * One image (a logo, an icon, a share image) as a rounded tile: click it or drop a file on it to
 * upload, or take one from the library (F09 asset picker).
 */
export function ImageField({
  label,
  help,
  client,
  value,
  onChange,
  disabled,
  minWidth,
  minHeight,
  error,
  onDark = false,
}: Props) {
  const t = useT();
  const format = useFormat();
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const { available, upload, progress, localPreview, problem } = useImageUpload({
    client,
    onUploaded: onChange,
    minWidth,
    minHeight,
  });
  const asset = useQuery({
    queryKey: ['image-field', 'asset', client, value],
    queryFn: () => callOperation(client, assetGet, { id: value ?? '' }),
    enabled: value !== null,
    staleTime: 60_000,
    // A fresh upload has no thumbnail until it is processed.
    refetchInterval: (query) => (query.state.data?.status === 'processing' ? 3000 : false),
  });
  const previews = usePreviews(client, asset.data ? [asset.data] : []);
  const url = localPreview(value) ?? (asset.data ? previews.get(asset.data.id) : undefined);
  const message = problem ?? error;
  const requirement =
    minWidth !== undefined && minHeight !== undefined
      ? t(m.imageMinSize, { width: minWidth, height: minHeight })
      : minWidth !== undefined
        ? t(m.assetTooSmall, { width: minWidth })
        : minHeight !== undefined
          ? t(m.assetTooShort, { height: minHeight })
          : null;
  const browse = () => {
    if (available) fileInput.current?.click();
    else setOpen(true);
  };
  const action = value === null ? t(m.imageChoose) : t(m.imageReplace);

  return (
    <div
      role="group"
      aria-labelledby={id}
      aria-describedby={`${id}-help`}
      className="flex items-start gap-4"
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${action}`}
        data-testid={`image-${label}`}
        className={cn(
          'group border-border-strong bg-subtle focus-visible:glow-focus relative flex size-28 shrink-0 items-center justify-center overflow-hidden rounded-xl border outline-none disabled:cursor-default',
          url === undefined && 'border-dashed',
          !disabled && 'hover:border-fg',
          onDark && url !== undefined && 'bg-neutral-900',
          over && 'border-accent glow-focus',
        )}
        onClick={browse}
        onDragOver={(event) => {
          if (!available || disabled) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => {
          setOver(false);
        }}
        onDrop={(event) => {
          if (!available || disabled) return;
          event.preventDefault();
          setOver(false);
          const file = event.dataTransfer.files[0];
          if (file) void upload(file);
        }}
      >
        {url === undefined ? (
          <span className="text-muted-fg flex flex-col items-center gap-1.5 px-2 text-center text-xs">
            <ImagePlus aria-hidden="true" className="size-5" strokeWidth={1.75} />
            {disabled ? null : t(available ? m.imageDrop : m.imageChoose)}
          </span>
        ) : (
          <>
            <img src={url} alt={asset.data?.alt ?? ''} className="size-full object-contain p-2" />
            {disabled || progress !== null ? null : (
              <span className="bg-inverse-bg text-inverse-fg absolute inset-x-0 bottom-0 py-1 text-center text-xs opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                {t(m.imageReplace)}
              </span>
            )}
          </>
        )}
        {progress === null ? null : (
          <span
            role="progressbar"
            aria-label={t(m.assetUploading)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="bg-border absolute inset-x-2 bottom-2 h-1.5 overflow-hidden rounded-full"
          >
            <span
              className="bg-fg block h-full rounded-full transition-[width]"
              style={{ width: `${String(progress * 100)}%` }}
            />
          </span>
        )}
      </button>
      <Input
        ref={fileInput}
        type="file"
        accept="image/*"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again after it was removed.
          event.target.value = '';
          if (file) void upload(file);
        }}
      />
      <div className="flex min-w-0 flex-col gap-1.5">
        <span id={id} className="text-sm font-medium">
          {label}
        </span>
        <div id={`${id}-help`} className="text-muted-fg text-xs leading-relaxed">
          {help === undefined ? null : <p>{help}</p>}
          {requirement === null ? null : <p>{requirement}</p>}
        </div>
        {disabled ? null : (
          <div className="flex flex-wrap items-center gap-1.5">
            {available ? (
              <Button size="sm" disabled={progress !== null} onClick={browse}>
                {progress === null
                  ? t(m.imageUpload)
                  : t(m.imageUploading, { percent: format.percent(progress) })}
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => {
                setOpen(true);
              }}
            >
              {t(m.imageLibrary)}
            </Button>
            {value === null ? null : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onChange(null);
                }}
              >
                {t(m.imageRemove)}
              </Button>
            )}
          </div>
        )}
        {message ? (
          <p role="alert" className="text-bad-fg text-xs">
            {message}
          </p>
        ) : null}
      </div>
      <AssetPicker
        api={client}
        open={open}
        onOpenChange={setOpen}
        acceptKinds={['image']}
        allowUpload
        {...(minWidth === undefined ? {} : { minWidth })}
        {...(minHeight === undefined ? {} : { minHeight })}
        onConfirm={(assets) => {
          const chosen = assets[0];
          if (chosen) onChange(chosen.id);
          setOpen(false);
        }}
      />
    </div>
  );
}
