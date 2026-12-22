import { EmailBlockSchema, type EmailBlock, type EmailBlockType } from '@commerce/contracts';
import type { Translate } from '../../../shared/i18n';
import { builderMessages as m } from './builder-messages';

/** A new block with its starting words, in the dashboard's language. */
export function newBlock(type: EmailBlockType, t: Translate, id: string): EmailBlock {
  switch (type) {
    case 'text':
      return {
        id,
        type,
        style: 'normal',
        text: [
          { type: 'text', value: t(m.defaults.greeting) },
          { type: 'detail', detail: 'first_name', fallback: t(m.defaults.there) },
        ],
      };
    case 'image':
      return { id, type, url: '', alt: '', link: null };
    case 'button':
      return { id, type, label: t(m.defaults.button), target: { kind: 'cart' } };
    case 'product':
      return {
        id,
        type,
        product_id: '',
        title: '',
        image_url: null,
        url: '',
        button_label: t(m.defaults.productButton),
      };
    case 'cart_items':
      return {
        id,
        type,
        total_label: t(m.defaults.total),
        button_label: t(m.defaults.button),
      };
    case 'discount_code':
      return {
        id,
        type,
        title: [{ type: 'text', value: t(m.defaults.discount) }],
        step_key: null,
        show_expiry: true,
        expiry_label: t(m.defaults.expiry),
      };
    case 'divider':
      return { id, type };
    case 'footer':
      return {
        id,
        type,
        text: [],
        unsubscribe_label: t(m.defaults.unsubscribe),
        preferences_label: t(m.defaults.preferences),
      };
  }
}

export const isComplete = (block: EmailBlock) => EmailBlockSchema.safeParse(block).success;

export const nextBlockId = (blocks: readonly EmailBlock[]) => {
  let n = blocks.length + 1;
  while (blocks.some((block) => block.id === `b${String(n)}`)) n += 1;
  return `b${String(n)}`;
};
