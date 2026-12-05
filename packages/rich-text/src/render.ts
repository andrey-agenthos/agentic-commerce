import { escapeAttribute, escapeText } from './inline.js';
import type { Block, EntityRef, RichTextDocument } from './types.js';

/** What the renderer needs from F09 to turn an `asset_id` into markup. */
export type RenderAsset = {
  url: string;
  /** `srcset` of the image presets, when the asset is an image. */
  srcset?: string;
  alt?: string | null;
  width?: number | null;
  height?: number | null;
  mime_type?: string | null;
  poster_url?: string | null;
};
export type RenderContext = {
  /** The storefront path of an entity for the channel and locale, or null when it has none (BR-F21-22). */
  entityHref?: (ref: Pick<EntityRef, 'entity_type' | 'id'>) => string | null;
  asset?: (id: string) => RenderAsset | null;
};

/** §8.1.5 `sizes` per `width`. */
export const IMAGE_SIZES: Record<string, string> = {
  full: '100vw',
  wide: '(min-width:1280px) 1200px, 100vw',
  content: '(min-width:768px) 720px, 100vw',
  small: '360px',
};

const text = (value: unknown): string => escapeText(typeof value === 'string' ? value : '');
const attr = (value: unknown): string => escapeAttribute(typeof value === 'string' ? value : '');
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? (value as Record<string, unknown>[]) : [];

/** Rewrites the `entity:` links of already sanitized inline HTML (BR-F21-22). */
function links(html: string, context: RenderContext): string {
  return html.replace(
    /<a href="entity:([a-z]+)\/([A-Za-z0-9_]+)"/g,
    (_whole, type: string, id: string) => {
      const href =
        context.entityHref?.({ entity_type: type as EntityRef['entity_type'], id }) ?? null;
      return href === null ? '<a data-broken="true"' : `<a href="${escapeAttribute(href)}"`;
    },
  );
}

export function renderHtml(
  document: Pick<RichTextDocument, 'blocks'>,
  context: RenderContext = {},
): string {
  const inline = (value: unknown): string => links(str(value), context);
  const one = (block: Block): string => {
    const d = block.data;
    const idAttr = `data-block-id="${attr(block.id)}"`;
    switch (block.type) {
      case 'paragraph':
        return `<p>${inline(d['text'])}</p>`;
      case 'header': {
        const level = typeof d['level'] === 'number' ? Math.min(6, Math.max(1, d['level'])) : 2;
        const anchor = str(d['anchor']);
        return `<h${String(level)}${anchor ? ` id="${attr(anchor)}"` : ''}>${inline(d['text'])}</h${String(level)}>`;
      }
      case 'list': {
        const style = str(d['style']);
        const tag = style === 'ordered' ? 'ol' : 'ul';
        const render = (items: unknown): string =>
          list(items)
            .map((item) => {
              const checked =
                style === 'checklist'
                  ? `<input type="checkbox" disabled${item['checked'] === true ? ' checked' : ''}> `
                  : '';
              const children = list(item['items']);
              return `<li>${checked}${inline(item['content'])}${
                children.length > 0 ? `<${tag}>${render(children)}</${tag}>` : ''
              }</li>`;
            })
            .join('');
        return `<${tag}${style === 'checklist' ? ' class="checklist"' : ''}>${render(d['items'])}</${tag}>`;
      }
      case 'quote': {
        const caption = str(d['caption']);
        return `<blockquote data-alignment="${attr(d['alignment'])}"><p>${inline(d['text'])}</p>${
          caption ? `<footer>${text(caption)}</footer>` : ''
        }</blockquote>`;
      }
      case 'delimiter':
        return '<hr>';
      case 'image': {
        const asset = context.asset?.(str(d['asset_id'])) ?? null;
        const size = str(d['width']) || 'content';
        const alt = str(d['alt_override']) || asset?.alt || '';
        const img = asset
          ? `<img src="${attr(asset.url)}"${asset.srcset ? ` srcset="${attr(asset.srcset)}" sizes="${attr(IMAGE_SIZES[size])}"` : ''} alt="${attr(alt)}"${
              asset.width ? ` width="${String(asset.width)}"` : ''
            }${asset.height ? ` height="${String(asset.height)}"` : ''} loading="lazy">`
          : `<img data-asset-id="${attr(d['asset_id'])}" alt="${attr(alt)}" loading="lazy">`;
        const link = str(d['link']);
        const caption = str(d['caption']);
        return `<figure ${idAttr} data-width="${attr(size)}" data-alignment="${attr(d['alignment'])}">${
          link
            ? `<a href="${attr(
                links(`<a href="${link}"`, context)
                  .replace(/^<a href="/, '')
                  .replace(/"$/, ''),
              )}">${img}</a>`
            : img
        }${caption ? `<figcaption>${inline(caption)}</figcaption>` : ''}</figure>`;
      }
      case 'gallery': {
        const figures = list(d['items'])
          .map((item) => {
            const asset = context.asset?.(str(item['asset_id'])) ?? null;
            const alt = str(item['alt_override']) || asset?.alt || '';
            const img = asset
              ? `<img src="${attr(asset.url)}"${asset.srcset ? ` srcset="${attr(asset.srcset)}" sizes="(min-width:768px) 33vw, 50vw"` : ''} alt="${attr(alt)}" loading="lazy">`
              : `<img data-asset-id="${attr(item['asset_id'])}" alt="${attr(alt)}" loading="lazy">`;
            const caption = str(item['caption']);
            return `<figure>${img}${caption ? `<figcaption>${inline(caption)}</figcaption>` : ''}</figure>`;
          })
          .join('');
        return `<div ${idAttr} data-block="gallery" data-layout="${attr(d['layout'])}" data-columns="${String(d['columns'])}">${figures}</div>`;
      }
      case 'video': {
        const asset = context.asset?.(str(d['asset_id'])) ?? null;
        const caption = str(d['caption']);
        const flags = `${d['controls'] === true ? ' controls' : ''}${d['loop'] === true ? ' loop' : ''}${d['autoplay_muted'] === true ? ' autoplay muted playsinline' : ''}`;
        const body = asset
          ? `<video src="${attr(asset.url)}"${asset.poster_url ? ` poster="${attr(asset.poster_url)}"` : ''}${flags}></video>`
          : '';
        return `<figure ${idAttr} data-block="video" data-asset-id="${attr(d['asset_id'])}">${body}${
          caption ? `<figcaption>${inline(caption)}</figcaption>` : ''
        }</figure>`;
      }
      case 'model_3d': {
        const caption = str(d['caption']);
        return `<figure ${idAttr} data-block="model_3d" data-asset-id="${attr(d['asset_id'])}" data-ar="${d['ar'] === true ? 'true' : 'false'}">${
          caption ? `<figcaption>${inline(caption)}</figcaption>` : ''
        }</figure>`;
      }
      case 'file': {
        const asset = context.asset?.(str(d['asset_id'])) ?? null;
        const label = str(d['label']);
        return `<p ${idAttr} data-block="file"><a ${asset ? `href="${attr(asset.url)}" ` : ''}data-asset-id="${attr(d['asset_id'])}" download>${text(label)}</a></p>`;
      }
      case 'embed': {
        const caption = str(d['caption']);
        const size = `${typeof d['width'] === 'number' ? ` width="${String(d['width'])}"` : ''}${typeof d['height'] === 'number' ? ` height="${String(d['height'])}"` : ''}`;
        return `<figure ${idAttr} data-block="embed" data-service="${attr(d['service'])}"><iframe src="${attr(d['embed'])}"${size} loading="lazy" allowfullscreen></iframe>${
          caption ? `<figcaption>${inline(caption)}</figcaption>` : ''
        }</figure>`;
      }
      case 'table': {
        const rows = Array.isArray(d['content']) ? (d['content'] as unknown[][]) : [];
        const headings = d['with_headings'] === true;
        const body = rows
          .map((row, y) => {
            const tag = headings && y === 0 ? 'th' : 'td';
            return `<tr>${row.map((cell) => `<${tag}>${inline(cell)}</${tag}>`).join('')}</tr>`;
          })
          .join('');
        return `<table ${idAttr}>${body}</table>`;
      }
      case 'code': {
        const language = str(d['language']);
        return `<pre ${idAttr}><code${language ? ` class="language-${attr(language.replace(/[^\w+-]/g, ''))}"` : ''}>${text(d['code'])}</code></pre>`;
      }
      case 'button': {
        const href = str(d['href']);
        const resolved = href.startsWith('entity:')
          ? links(`<a href="${href}"`, context).replace(
              /^<a (?:href="(.*)"|data-broken="true")$/,
              '$1',
            )
          : href;
        const broken = href.startsWith('entity:') && resolved.startsWith('<a');
        return `<a ${idAttr} class="button button-${attr(d['style'])}"${broken ? ' data-broken="true"' : ` href="${attr(resolved)}"`}${
          d['open_in_new_tab'] === true ? ' target="_blank" rel="noopener noreferrer"' : ''
        }>${text(d['label'])}</a>`;
      }
      case 'callout': {
        const title = str(d['title']);
        return `<aside ${idAttr} class="callout callout-${attr(d['style'])}">${
          title ? `<strong>${text(title)}</strong>` : ''
        }<p>${inline(d['text'])}</p></aside>`;
      }
      case 'product':
        return `<div ${idAttr} data-block="product" data-product-id="${attr(d['product_id'])}"${
          d['variant_id'] ? ` data-variant-id="${attr(d['variant_id'])}"` : ''
        } data-display="${attr(d['display'])}"></div>`;
      case 'product_grid':
        return `<div ${idAttr} data-block="product_grid" data-source="${attr(d['source'])}"${
          Array.isArray(d['product_ids'])
            ? ` data-product-ids="${attr((d['product_ids'] as string[]).join(','))}"`
            : ''
        }${d['collection_id'] ? ` data-collection-id="${attr(d['collection_id'])}"` : ''}${
          d['category_id'] ? ` data-category-id="${attr(d['category_id'])}"` : ''
        } data-limit="${String(d['limit'])}" data-sort="${attr(d['sort'])}"></div>`;
      case 'collection':
      case 'category':
      case 'brand': {
        const key = `${block.type}_id`;
        return `<div ${idAttr} data-block="${block.type}" data-${block.type}-id="${attr(d[key])}" data-display="${attr(d['display'])}"></div>`;
      }
      case 'page_link':
        return `<div ${idAttr} data-block="page_link" data-page-id="${attr(d['page_id'])}" data-display="${attr(d['display'])}"></div>`;
      case 'faq':
        return `<div ${idAttr} data-block="faq">${list(d['items'])
          .map(
            (item) =>
              `<details><summary>${text(item['question'])}</summary>${inline(item['answer'])}</details>`,
          )
          .join('')}</div>`;
      case 'accordion':
        return `<div ${idAttr} data-block="accordion">${list(d['items'])
          .map(
            (item) =>
              `<details><summary>${text(item['title'])}</summary>${blocks(item['blocks'])}</details>`,
          )
          .join('')}</div>`;
      case 'columns':
        return `<div ${idAttr} class="columns">${list(d['columns'])
          .map(
            (column) =>
              `<div class="column" data-width="${String(column['width'])}">${blocks(column['blocks'])}</div>`,
          )
          .join('')}</div>`;
      case 'spacer':
        return `<div ${idAttr} class="spacer spacer-${attr(d['size'])}" aria-hidden="true"></div>`;
      case 'html':
        return `<div ${idAttr} data-block="html">${links(str(d['html']), context)}</div>`;
      default:
        // `custom:` blocks are rendered by their app on the storefront: a placeholder only.
        return `<div ${idAttr} data-block="${attr(block.type)}"></div>`;
    }
  };
  const blocks = (value: unknown): string =>
    Array.isArray(value) ? (value as Block[]).map(one).join('') : '';
  return blocks(document.blocks);
}
