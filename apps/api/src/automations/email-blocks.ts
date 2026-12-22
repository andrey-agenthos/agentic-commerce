import type { EmailBlock, LinkTarget, RichText } from '@commerce/contracts';

// F19 §8.12.2 (slice F19.10 part 1): the block list of a visual email as one HTML document with
// Liquid, which the ordinary template pipeline then lints and renders. Nothing here writes a word
// of its own: every visible string comes from the block or from the render context.

/** Escaped for HTML text and attributes, and inert as Liquid. */
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('{', '&#123;')
    .replaceAll('}', '&#125;');

function rich(parts: RichText): string {
  return parts
    .map((part) => {
      if (part.type === 'text') return escape(part.value).replaceAll('\n', '<br>');
      if (part.detail === 'store_name') return '{{ store.name | escape }}';
      const name = `customer.${part.detail}`;
      return `{% if ${name} and ${name} != "" %}{{ ${name} | escape }}{% else %}${escape(part.fallback)}{% endif %}`;
    })
    .join('');
}

const row = (content: string) => `<tr><td style="padding:8px 24px">${content}</td></tr>`;

const paragraph = (content: string, style = '') =>
  `<p style="margin:0;line-height:1.5;font-size:16px${style}">${content}</p>`;

const image = (url: string, alt: string) =>
  `<img src="${url}" alt="${alt}" width="552" style="display:block;width:100%;max-width:552px;height:auto;border:0">`;

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px auto"><tr><td style="border-radius:6px;background:#111827"><a href="${href}" style="display:inline-block;padding:12px 24px;font-size:16px;color:#ffffff;text-decoration:none">${escape(label)}</a></td></tr></table>`;

const CART_HREF = '{{ cart_url | escape }}';

function href(target: LinkTarget): string {
  if (target.kind === 'cart') return CART_HREF;
  if (target.kind === 'store') return '{{ store.url | escape }}';
  return escape(target.url);
}

const couponOf = (stepKey: string | null) => (stepKey ? `coupons.${stepKey}` : 'coupon');

function compileBlock(block: EmailBlock, marketing: boolean): string {
  switch (block.type) {
    case 'text':
      return row(
        paragraph(
          rich(block.text),
          block.style === 'heading' ? ';font-size:22px;font-weight:700' : '',
        ),
      );
    case 'image': {
      const picture = image(escape(block.url), escape(block.alt));
      return row(block.link ? `<a href="${escape(block.link)}">${picture}</a>` : picture);
    }
    case 'button':
      return row(button(href(block.target), block.label));
    case 'product': {
      const url = escape(block.url);
      const picture = block.image_url
        ? `<a href="${url}">${image(escape(block.image_url), escape(block.title))}</a>`
        : '';
      return row(
        `${picture}${paragraph(escape(block.title), ';text-align:center;font-weight:600;padding-top:8px')}${button(url, block.button_label)}`,
      );
    }
    case 'cart_items':
      return row(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">{% for line in checkout.lines %}<tr><td width="72" style="padding:6px 12px 6px 0">{% if line.image_url %}<img src="{{ line.image_url | escape }}" alt="{{ line.product_name | escape }}" width="64" style="display:block;border:0">{% endif %}</td><td style="padding:6px 0;font-size:15px">{{ line.product_name | escape }}{% if line.variant_name %}<br><span style="color:#6b7280">{{ line.variant_name | escape }}</span>{% endif %}<br>{{ line.quantity }} &times;</td><td align="right" style="padding:6px 0;font-size:15px">{{ line.total | money }}</td></tr>{% endfor %}<tr><td colspan="2" style="padding:8px 0;border-top:1px solid #e5e7eb;font-weight:700">${escape(block.total_label)}</td><td align="right" style="padding:8px 0;border-top:1px solid #e5e7eb;font-weight:700">{{ checkout.total | money }}</td></tr></table>${button(CART_HREF, block.button_label)}`,
      );
    case 'discount_code': {
      const coupon = couponOf(block.step_key);
      const expiry = block.show_expiry
        ? `{% if ${coupon}.expires_at %}${paragraph(`${escape(block.expiry_label)} {{ ${coupon}.expires_at | date: 'long' }}`, ';font-size:13px;color:#6b7280')}{% endif %}`
        : '';
      // BR-F19-169: an email that promises a code is not sent without one.
      return `{% unless ${coupon}.code %}{% abort_message 'no_discount_code' %}{% endunless %}${row(
        `<div style="border:2px dashed #9ca3af;border-radius:8px;padding:16px;text-align:center">${paragraph(rich(block.title))}${paragraph(`{{ ${coupon}.value_display | escape }}`, ';font-size:24px;font-weight:700')}${paragraph(`{{ ${coupon}.code | escape }}`, ';font-size:20px;letter-spacing:2px;font-family:monospace')}${expiry}</div>`,
      )}`;
    }
    case 'divider':
      return row('<hr style="border:0;border-top:1px solid #e5e7eb;margin:8px 0">');
    case 'footer': {
      const small = ';font-size:12px;color:#6b7280;text-align:center';
      const text = block.text.length > 0 ? paragraph(rich(block.text), small) : '';
      const links = marketing
        ? paragraph(
            `<a href="{{ links.unsubscribe_url | escape }}" style="color:#6b7280">${escape(block.unsubscribe_label)}</a> &middot; <a href="{{ links.preferences_url | escape }}" style="color:#6b7280">${escape(block.preferences_label)}</a>`,
            small,
          )
        : '';
      return row(
        `${text}${paragraph('{{ store.name | escape }}<br>{{ store.address | escape }}', small)}${links}`,
      );
    }
  }
}

/** BR-F19-170: with a code in the email, the cart link carries it as `voucher=`. */
function cartUrl(blocks: EmailBlock[]): string {
  const assign = '{% assign cart_url = checkout.recovery_url %}';
  const discount = blocks.find((block) => block.type === 'discount_code');
  if (!discount) return assign;
  const coupon = couponOf(discount.step_key);
  return `${assign}{% if cart_url and ${coupon}.code %}{% assign separator = "?" %}{% if cart_url contains "?" %}{% assign separator = "&" %}{% endif %}{% assign code_value = ${coupon}.code | url_encode %}{% assign cart_url = cart_url | append: separator | append: "voucher=" | append: code_value %}{% endif %}`;
}

export function compileEmailBlocks(blocks: EmailBlock[], options: { marketing: boolean }): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head><body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#111827">${cartUrl(blocks)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px 8px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px">${blocks.map((block) => compileBlock(block, options.marketing)).join('')}</table></td></tr></table></body></html>`;
}
