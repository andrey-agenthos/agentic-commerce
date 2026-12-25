import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { assetGet, type Asset } from '@commerce/contracts';
import { useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { AssetPicker } from '../../../shared/inputs';
import { Button } from '../../../shared/ui';
import { usePreviews } from '../../../shared/uploads';
import { returnMessages as m } from '../lib/return-messages';

const MAX_PHOTOS = 5;

type Client = ApiClientOptions & { environmentId: string };

/** The photos of a return line as tiles; each opens the full image in a new tab. */
export function ReturnPhotos({ client, ids }: { client: Client; ids: readonly string[] }) {
  const t = useT();
  const assets = useQueries({
    queries: ids.map((id) => ({
      ...operationQueryOptions(client, assetGet, { id }),
      staleTime: 60_000,
      retry: false,
    })),
    combine: (results) => results.flatMap((result): Asset[] => (result.data ? [result.data] : [])),
  });
  const previews = usePreviews(client, assets);
  return (
    <ul className="flex flex-wrap gap-2">
      {assets.map((asset, index) => {
        const url = previews.get(asset.id);
        return url === undefined ? null : (
          <li key={asset.id}>
            <a href={url} target="_blank" rel="noreferrer">
              <img
                src={url}
                alt={t(m.photos.alt, { index: index + 1 })}
                className="border-border size-16 rounded-md border object-cover"
              />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** Up to five photos of a line, uploaded or taken from the library. */
export function ReturnPhotosField({
  client,
  value,
  onChange,
}: {
  client: Client;
  value: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.length > 0 ? <ReturnPhotos client={client} ids={value} /> : null}
      <Button
        size="sm"
        onClick={() => {
          setOpen(true);
        }}
      >
        {value.length === 0 ? t(m.photos.add) : t(m.photos.change)}
      </Button>
      <AssetPicker
        api={client}
        open={open}
        onOpenChange={setOpen}
        acceptKinds={['image']}
        min={0}
        max={MAX_PHOTOS}
        visibility="any"
        allowUpload
        initialSelection={value}
        onConfirm={(assets) => {
          onChange(assets.map((asset) => asset.id));
          setOpen(false);
        }}
      />
    </div>
  );
}
