import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  assetPreviewUrls,
  channelList,
  productList,
  type EmailBlock,
  type LinkTarget,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { AssetPicker } from '../../../shared/inputs/asset-picker';
import { useDebounced } from '../../../shared/inputs/use-debounced';
import { Button, Combobox, Input, Select, Switch } from '../../../shared/ui';
import { builderMessages as m } from '../lib/builder-messages';
import { RichTextField } from './rich-text-field';

/** The F09 preset sized for email clients. */
const EMAIL_PRESET = 'email_600';

export type BuilderContext = {
  client: ApiClientOptions;
  environmentId: string;
  disabled: boolean;
  technical: boolean;
};

type Props<Type extends EmailBlock['type']> = {
  block: Extract<EmailBlock, { type: Type }>;
  onChange: (block: EmailBlock) => void;
  context: BuilderContext;
};

function TextInput(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  maxLength?: number;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {props.label}
      <Input
        maxLength={props.maxLength ?? 100}
        disabled={props.disabled}
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </label>
  );
}

async function emailImageUrl(context: BuilderContext, assetId: string): Promise<string | null> {
  const answer = await callOperation(
    { ...context.client, environmentId: context.environmentId },
    assetPreviewUrls,
    { ids: [assetId], preset: EMAIL_PRESET },
  );
  return answer.items[0]?.url ?? null;
}

function ImageFields({ block, onChange, context }: Props<'image'>) {
  const t = useT();
  const [picking, setPicking] = useState(false);
  const { disabled } = context;
  return (
    <>
      {block.url ? (
        <img src={block.url} alt={block.alt} className="max-h-40 self-start rounded" />
      ) : null}
      <Button
        className="self-start"
        disabled={disabled}
        onClick={() => {
          setPicking(true);
        }}
      >
        {t(m.field.choosePicture)}
      </Button>
      {picking ? (
        <AssetPicker
          api={{ ...context.client, environmentId: context.environmentId }}
          open
          onOpenChange={setPicking}
          acceptKinds={['image']}
          visibility="public"
          onConfirm={(assets) => {
            const asset = assets[0];
            setPicking(false);
            if (!asset) return;
            void emailImageUrl(context, asset.id).then((url) => {
              if (url) onChange({ ...block, url, alt: block.alt || (asset.alt ?? '') });
            });
          }}
        />
      ) : null}
      <TextInput
        label={t(m.field.alt)}
        maxLength={200}
        disabled={disabled}
        value={block.alt}
        onChange={(alt) => {
          onChange({ ...block, alt });
        }}
      />
      <TextInput
        label={t(m.field.link)}
        maxLength={2000}
        disabled={disabled}
        value={block.link ?? ''}
        onChange={(link) => {
          onChange({ ...block, link: link === '' ? null : link });
        }}
      />
    </>
  );
}

function ButtonFields({ block, onChange, context }: Props<'button'>) {
  const t = useT();
  const { disabled } = context;
  const target = block.target;
  return (
    <>
      <TextInput
        label={t(m.field.label)}
        disabled={disabled}
        value={block.label}
        onChange={(label) => {
          onChange({ ...block, label });
        }}
      />
      <div className="flex flex-col gap-1 text-sm">
        <span>{t(m.field.target)}</span>
        <Select
          aria-label={t(m.field.target)}
          disabled={disabled}
          value={target.kind}
          onValueChange={(kind) => {
            const next: LinkTarget =
              kind === 'url' ? { kind, url: '' } : { kind: kind === 'store' ? 'store' : 'cart' };
            onChange({ ...block, target: next });
          }}
          options={[
            { value: 'cart', label: t(m.field.targetCart) },
            { value: 'store', label: t(m.field.targetStore) },
            { value: 'url', label: t(m.field.targetUrl) },
          ]}
        />
      </div>
      {target.kind === 'url' ? (
        <TextInput
          label={t(m.field.url)}
          maxLength={2000}
          disabled={disabled}
          value={target.url}
          onChange={(url) => {
            onChange({ ...block, target: { kind: 'url', url } });
          }}
        />
      ) : null}
    </>
  );
}

/** Picking a product fills in its name, picture and page address; all stay editable. */
function ProductFields({ block, onChange, context }: Props<'product'>) {
  const t = useT();
  const { disabled, client, environmentId } = context;
  const [text, setText] = useState('');
  const search = useDebounced(text, 250);
  const products = useQuery(
    operationQueryOptions({ ...client, environmentId }, productList, {
      first: 20,
      ...(search === '' ? {} : { search }),
    }),
  );
  // The first channel with a storefront address says where product pages live (F05).
  const channels = useQuery(operationQueryOptions({ ...client, environmentId }, channelList, {}));
  const items = products.data?.items ?? [];

  const choose = async (id: string | undefined) => {
    const product = items.find((item) => item.id === id);
    if (!product) return;
    const channel = channels.data?.items.find((item) => item.storefront_base_url);
    const template = channel?.effective_url_templates['product'];
    const url =
      channel?.storefront_base_url && template
        ? template
            .replace('{base_url}', channel.storefront_base_url.replace(/\/$/, ''))
            .replace(/\{(product_)?slug\}/, product.slug)
        : '';
    const image = product.thumbnail ? await emailImageUrl(context, product.thumbnail) : null;
    onChange({ ...block, product_id: product.id, title: product.name, image_url: image, url });
  };

  return (
    <>
      <div className="flex flex-col gap-1 text-sm">
        <span>{t(m.field.product)}</span>
        <Combobox
          label={t(m.field.product)}
          placeholder={t(m.field.search)}
          emptyLabel={t(m.field.noResults)}
          disabled={disabled}
          options={items.map((item) => ({ value: item.id, label: item.name }))}
          value={block.product_id === '' ? [] : [block.product_id]}
          labelOf={() => block.title}
          onQueryChange={setText}
          onChange={([id]) => {
            void choose(id);
          }}
        />
      </div>
      {block.image_url ? (
        <img src={block.image_url} alt={block.title} className="max-h-32 self-start rounded" />
      ) : null}
      <TextInput
        label={t(m.field.productTitle)}
        maxLength={200}
        disabled={disabled}
        value={block.title}
        onChange={(title) => {
          onChange({ ...block, title });
        }}
      />
      <TextInput
        label={t(m.field.productUrl)}
        maxLength={2000}
        disabled={disabled}
        value={block.url}
        onChange={(url) => {
          onChange({ ...block, url });
        }}
      />
      <TextInput
        label={t(m.field.label)}
        disabled={disabled}
        value={block.button_label}
        onChange={(button_label) => {
          onChange({ ...block, button_label });
        }}
      />
    </>
  );
}

/** The fields of one block. */
export function BlockFields({ block, onChange, context }: Props<EmailBlock['type']>) {
  const t = useT();
  const { disabled } = context;
  switch (block.type) {
    case 'text':
      return (
        <>
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.field.style)}</span>
            <Select
              aria-label={t(m.field.style)}
              className="w-44!"
              disabled={disabled}
              value={block.style}
              onValueChange={(style) => {
                onChange({ ...block, style: style === 'heading' ? 'heading' : 'normal' });
              }}
              options={[
                { value: 'normal', label: t(m.field.styleNormal) },
                { value: 'heading', label: t(m.field.styleHeading) },
              ]}
            />
          </div>
          <RichTextField
            label={t(m.field.text)}
            multiline
            disabled={disabled}
            value={block.text}
            onChange={(text) => {
              onChange({ ...block, text });
            }}
          />
        </>
      );
    case 'image':
      return <ImageFields block={block} onChange={onChange} context={context} />;
    case 'button':
      return <ButtonFields block={block} onChange={onChange} context={context} />;
    case 'product':
      return <ProductFields block={block} onChange={onChange} context={context} />;
    case 'cart_items':
      return (
        <>
          <TextInput
            label={t(m.field.totalLabel)}
            disabled={disabled}
            value={block.total_label}
            onChange={(total_label) => {
              onChange({ ...block, total_label });
            }}
          />
          <TextInput
            label={t(m.field.label)}
            disabled={disabled}
            value={block.button_label}
            onChange={(button_label) => {
              onChange({ ...block, button_label });
            }}
          />
        </>
      );
    case 'discount_code':
      return (
        <>
          <RichTextField
            label={t(m.field.heading)}
            disabled={disabled}
            value={block.title}
            onChange={(title) => {
              onChange({ ...block, title });
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            <Switch
              disabled={disabled}
              checked={block.show_expiry}
              onCheckedChange={(show_expiry) => {
                onChange({ ...block, show_expiry });
              }}
            />
            {t(m.field.showExpiry)}
          </label>
          {block.show_expiry ? (
            <TextInput
              label={t(m.field.expiryLabel)}
              disabled={disabled}
              value={block.expiry_label}
              onChange={(expiry_label) => {
                onChange({ ...block, expiry_label });
              }}
            />
          ) : null}
          {context.technical ? (
            <TextInput
              label={t(m.field.stepKey)}
              maxLength={40}
              disabled={disabled}
              value={block.step_key ?? ''}
              onChange={(step_key) => {
                onChange({ ...block, step_key: step_key === '' ? null : step_key });
              }}
            />
          ) : null}
        </>
      );
    case 'divider':
      return null;
    case 'footer':
      return (
        <>
          <RichTextField
            label={t(m.field.footerText)}
            disabled={disabled}
            value={block.text}
            onChange={(text) => {
              onChange({ ...block, text });
            }}
          />
          <TextInput
            label={t(m.field.unsubscribeLabel)}
            disabled={disabled}
            value={block.unsubscribe_label}
            onChange={(unsubscribe_label) => {
              onChange({ ...block, unsubscribe_label });
            }}
          />
          <TextInput
            label={t(m.field.preferencesLabel)}
            disabled={disabled}
            value={block.preferences_label}
            onChange={(preferences_label) => {
              onChange({ ...block, preferences_label });
            }}
          />
          <p className="text-muted-fg text-xs">{t(m.field.footerNote)}</p>
        </>
      );
  }
}
