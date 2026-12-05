import { URL_TEMPLATE_KEYS, type Channel } from '@commerce/contracts';

/** `a, b ,c` → `['a','b','c']`; blank → `[]`. */
export function splitList(text: string, separator: RegExp = /[\s,]+/): string[] {
  return text
    .split(separator)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

const blankToNull = (value: string | undefined) =>
  value === undefined || value.trim() === '' ? null : value.trim();

export function generalValues(channel: Channel): Record<string, string> {
  return {
    name: channel.name,
    slug: channel.slug,
    code: channel.code,
    channel_type: channel.channel_type,
    description: channel.description ?? '',
    color: channel.color ?? '',
    timezone: channel.timezone ?? '',
    external_reference: channel.external_reference ?? '',
  };
}

export function generalPayload(values: Record<string, string>, changed: string[]) {
  const nullable = ['description', 'color', 'timezone', 'external_reference'];
  return Object.fromEntries(
    changed.map((key) => [key, nullable.includes(key) ? blankToNull(values[key]) : values[key]]),
  );
}

export function marketsValues(channel: Channel): Record<string, string> {
  return {
    currency_code: channel.currency_code,
    countries: channel.countries.map((country) => country.code).join(', '),
    default_country: channel.default_country,
    locales: channel.locales.join(', '),
    default_locale: channel.default_locale,
  };
}

export function storefrontValues(channel: Channel): Record<string, string> {
  return {
    storefront_base_url: channel.storefront_base_url ?? '',
    allowed_origins: channel.allowed_origins.join('\n'),
    ...Object.fromEntries(
      URL_TEMPLATE_KEYS.map((key) => [`url_templates.${key}`, channel.url_templates[key] ?? '']),
    ),
  };
}

/** The `channel.update` input of the storefront tab: a blank template removes the override. */
export function storefrontPayload(values: Record<string, string>, changed: string[]) {
  const payload: Record<string, unknown> = {};
  const templates: Record<string, string | null> = {};
  for (const key of changed) {
    const value = values[key] ?? '';
    if (key === 'storefront_base_url') payload[key] = blankToNull(value);
    else if (key === 'allowed_origins') payload[key] = splitList(value, /\n+/);
    else if (key.startsWith('url_templates.')) {
      templates[key.slice('url_templates.'.length)] = blankToNull(value);
    }
  }
  if (Object.keys(templates).length > 0) payload['url_templates'] = templates;
  return payload;
}
