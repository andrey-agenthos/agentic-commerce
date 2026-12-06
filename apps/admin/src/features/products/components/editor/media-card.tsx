import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import {
  MAX_MEDIA_PER_PRODUCT,
  MEDIA_ROLE_VALUES,
  productAddMedia,
  productRemoveMedia,
  productReorderMedia,
  productUpdateMedia,
  type Asset,
  type Product,
  type ProductMedia,
} from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useReadOnly } from '../../../../shared/access';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { AssetPicker } from '../../../../shared/inputs';
import { Button, Checkbox, Dialog, StatusBadge, inputClass } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';

type MediaCardProps = {
  client: ApiClientOptions;
  product: Product;
  /** The product after a media operation (the page keeps the cache and the form base in step). */
  onChanged: (product: Product) => void;
};

const nameOf = (media: ProductMedia) => media.alt ?? media.asset;

/**
 * The media of the product (§12.3.2). Each change is its own operation, saved at once; the order
 * moves with buttons so it works without a pointer.
 */
export function MediaCard({ client, product, onChanged }: MediaCardProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<ProductMedia | null>(null);
  const [announce, setAnnounce] = useState('');
  const media = [...product.media].sort((a, b) => a.sort_order - b.sort_order);
  const saved = product.id !== '';

  const run = useMutation({
    mutationFn: (action: () => Promise<Product>) => action(),
    onSuccess: (next) => {
      onChanged(next);
    },
  });
  const failure = run.error instanceof ApiRequestError ? run.error.message : t(m.media.failed);

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    const item = media[index];
    if (!item || target < 0 || target >= media.length) return;
    const order = media.map((entry) => entry.id);
    order.splice(index, 1);
    order.splice(target, 0, item.id);
    setAnnounce(t(m.media.moved, { name: nameOf(item), position: target + 1 }));
    run.mutate(() =>
      callOperation(client, productReorderMedia, { id: product.id, media_ids: order }),
    );
  };

  return (
    <Card title={t(m.cards.media)}>
      {!saved ? <p className="text-muted-fg text-sm">{t(m.media.saveFirst)}</p> : null}
      {saved && media.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.media.empty)}</p>
      ) : null}
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      <ul className="flex flex-col gap-2">
        {media.map((item, index) => (
          <li
            key={item.id}
            className="border-border flex items-center gap-3 rounded-md border p-2 text-sm"
          >
            <span
              aria-hidden="true"
              className="bg-subtle text-muted-fg flex size-12 items-center justify-center rounded text-xs"
            >
              {item.asset_kind ?? ''}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">{nameOf(item)}</span>
              <span className="text-muted-fg flex flex-wrap items-center gap-2 text-xs">
                {t(m.media.roles[item.role])}
                {index === 0 ? <StatusBadge tone="info">{t(m.media.main)}</StatusBadge> : null}
                {item.is_asset_missing ? (
                  <StatusBadge tone="warn">{t(m.media.missing)}</StatusBadge>
                ) : null}
                {item.alt === null || item.alt === '' ? (
                  <span className="text-warn-fg">{t(m.media.altHint)}</span>
                ) : null}
              </span>
            </span>
            {readOnly ? null : (
              <span className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  disabled={index === 0 || run.isPending}
                  aria-label={t(m.media.moveEarlier, { name: nameOf(item) })}
                  onClick={() => {
                    move(index, -1);
                  }}
                >
                  {t(m.media.moveEarlierShort)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={index === media.length - 1 || run.isPending}
                  aria-label={t(m.media.moveLater, { name: nameOf(item) })}
                  onClick={() => {
                    move(index, 1);
                  }}
                >
                  {t(m.media.moveLaterShort)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  aria-label={t(m.media.edit, { name: nameOf(item) })}
                  onClick={() => {
                    setEditing(item);
                  }}
                >
                  {t(m.media.editShort)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={run.isPending}
                  aria-label={t(m.media.remove, { name: nameOf(item) })}
                  onClick={() => {
                    run.mutate(() =>
                      callOperation(client, productRemoveMedia, {
                        id: product.id,
                        media_ids: [item.id],
                      }),
                    );
                  }}
                >
                  {t(m.media.removeShort)}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {run.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {failure}
        </p>
      ) : null}
      {saved && !readOnly ? (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            disabled={media.length >= MAX_MEDIA_PER_PRODUCT}
            onClick={() => {
              setPicking(true);
            }}
          >
            {t(m.media.addFromLibrary)}
          </Button>
          <span className="text-muted-fg text-xs">
            {media.length >= MAX_MEDIA_PER_PRODUCT
              ? t(m.media.limit)
              : t(m.mediaExtra.count, { count: media.length })}
          </span>
        </div>
      ) : null}
      <AssetPicker
        api={client}
        open={picking}
        onOpenChange={setPicking}
        max={Math.min(50, MAX_MEDIA_PER_PRODUCT - media.length)}
        acceptKinds={['image', 'video']}
        onConfirm={(assets: Asset[]) => {
          setPicking(false);
          run.mutate(() =>
            callOperation(client, productAddMedia, {
              id: product.id,
              items: assets.map((asset) => ({ asset: asset.id })),
            }),
          );
        }}
      />
      {editing ? (
        <MediaDialog
          key={editing.id}
          media={editing}
          busy={run.isPending}
          onClose={() => {
            setEditing(null);
          }}
          onSave={(patch) => {
            run.mutate(() =>
              callOperation(client, productUpdateMedia, {
                id: product.id,
                media: editing.id,
                ...patch,
              }),
            );
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

type Patch = {
  role: ProductMedia['role'];
  alt: string | null;
  caption: string | null;
  is_hidden_from_gallery: boolean;
};

function MediaDialog({
  media,
  busy,
  onClose,
  onSave,
}: {
  media: ProductMedia;
  busy: boolean;
  onClose: () => void;
  onSave: (patch: Patch) => void;
}) {
  const t = useT();
  const [role, setRole] = useState(media.role);
  const [alt, setAlt] = useState(media.alt ?? '');
  const [caption, setCaption] = useState(media.caption ?? '');
  const [hidden, setHidden] = useState(media.is_hidden_from_gallery);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.media.editTitle)}
      footer={
        <Button
          type="button"
          variant="primary"
          disabled={busy}
          onClick={() => {
            onSave({
              role,
              alt: alt.trim() === '' ? null : alt.trim(),
              caption: caption.trim() === '' ? null : caption.trim(),
              is_hidden_from_gallery: hidden,
            });
          }}
        >
          {t(m.media.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          {t(m.media.role)}
          <select
            className={inputClass}
            value={role}
            onChange={(event) => {
              const next = MEDIA_ROLE_VALUES.find((value) => value === event.target.value);
              if (next) setRole(next);
            }}
          >
            {MEDIA_ROLE_VALUES.map((value) => (
              <option key={value} value={value}>
                {t(m.media.roles[value])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          {t(m.media.alt)}
          <input
            className={inputClass}
            value={alt}
            maxLength={250}
            onChange={(event) => {
              setAlt(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t(m.media.caption)}
          <input
            className={inputClass}
            value={caption}
            maxLength={500}
            onChange={(event) => {
              setCaption(event.target.value);
            }}
          />
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={hidden} onCheckedChange={setHidden} />
          {t(m.media.hidden)}
        </label>
      </div>
    </Dialog>
  );
}
