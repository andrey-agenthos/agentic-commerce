import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetGet } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../i18n';
import { Button } from '../ui';
import { usePreviews } from '../uploads';
import { AssetPicker } from './asset-picker';
import { inputMessages as m } from './messages';

type Props = {
  label: string;
  client: ApiClientOptions;
  /** `ast_…` or null. */
  value: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  minWidth?: number;
  minHeight?: number;
};

/** One image (a logo, an icon, a share image), chosen in the F09 asset picker. */
export function ImageField({
  label,
  client,
  value,
  onChange,
  disabled,
  minWidth,
  minHeight,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const asset = useQuery({
    queryKey: ['image-field', 'asset', client, value],
    queryFn: () => callOperation(client, assetGet, { id: value ?? '' }),
    enabled: value !== null,
    staleTime: 60_000,
  });
  const previews = usePreviews(client, asset.data ? [asset.data] : []);
  const url = asset.data ? previews.get(asset.data.id) : undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex items-center gap-3">
        <div
          className="border-border bg-subtle flex h-14 w-28 items-center justify-center overflow-hidden rounded-md border"
          data-testid={`image-${label}`}
        >
          {url ? (
            <img
              src={url}
              alt={asset.data?.alt ?? ''}
              className="max-h-full max-w-full object-contain"
            />
          ) : null}
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => {
            setOpen(true);
          }}
        >
          {value === null ? t(m.imageChoose) : t(m.imageReplace)}
        </Button>
        {value === null ? null : (
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              onChange(null);
            }}
          >
            {t(m.imageRemove)}
          </Button>
        )}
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
