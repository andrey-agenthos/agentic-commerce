import type { Attribute } from '@commerce/contracts';
import type { MessageDescriptor, MessageParams } from '../../../../shared/i18n';
import { rendererMessages as m } from './messages';
import { plaintextLength } from './rich-text-blocks';
import { isEmptyDraft, satisfiesRequired, type AttributeDraft } from './value';

/** A client-side check that failed (§12.4.2 "Client validation messages"). */
export type Problem = { message: MessageDescriptor; params?: MessageParams };

const num = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** `YYYY-MM-DD`, `today`, `today-30d`, `today+7d` → ISO date, relative to `today`. */
export function resolveDateBound(bound: unknown, today: Date): string | undefined {
  if (typeof bound !== 'string' || bound === '') return undefined;
  const relative = /^today(?:([+-])(\d+)d)?$/.exec(bound);
  if (!relative) return /^\d{4}-\d{2}-\d{2}$/.test(bound) ? bound : undefined;
  const days = Number(relative[2] ?? '0') * (relative[1] === '-' ? -1 : 1);
  const date = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days),
  );
  return date.toISOString().slice(0, 10);
}

/** `*.vimeo.com` matches subdomains; a bare domain matches itself and its subdomains. */
export function domainAllowed(host: string, domains: readonly string[]): boolean {
  const lower = host.toLowerCase();
  return domains.some((domain) => {
    const bare = domain.toLowerCase().replace(/^\*\./, '');
    return lower === bare || lower.endsWith(`.${bare}`);
  });
}

function decimals(value: string): number {
  return value.includes('.') ? (value.split('.')[1] ?? '').length : 0;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The first problem of a draft, or null. Missing required values are a problem only when
 * `publish` is set: drafts save without them (§12.4.1 publish gate).
 */
export function validateDraft(
  attribute: Attribute,
  draft: AttributeDraft,
  options: { publish: boolean; required: boolean; today?: Date },
): Problem | null {
  const config = attribute.input_config;
  const type = attribute.input_type;
  if (options.publish && options.required && !satisfiesRequired(attribute, draft)) {
    if (type === 'swatch') return { message: m.errors.selectColor };
    if (type === 'dropdown' || type === 'multiselect') return { message: m.errors.selectValue };
    if (type === 'reference' || type === 'multi_reference') {
      return { message: m.errors.selectEntity, params: { entity: attribute.entity_type ?? '' } };
    }
    return { message: m.errors.required };
  }
  if (isEmptyDraft(draft)) return null;
  switch (draft.kind) {
    case 'choice': {
      const max = num(config['max_values']);
      const min = num(config['min_values']);
      if (max !== undefined && draft.values.length > max) {
        return { message: m.errors.tooMany, params: { max } };
      }
      if (options.publish && options.required && min !== undefined && draft.values.length < min) {
        return { message: m.errors.tooFew, params: { min } };
      }
      return null;
    }
    case 'reference': {
      const max = num(config['max_values']);
      if (max !== undefined && draft.values.length > max) {
        return { message: m.errors.tooManyEntities, params: { max } };
      }
      return null;
    }
    case 'boolean':
    case 'file':
      return null;
    case 'rich': {
      const max = num(config['max_length']) ?? 10_000;
      const count = plaintextLength(draft.value);
      return count > max ? { message: m.errors.richTooLong, params: { count, max } } : null;
    }
    case 'numeric':
      return validateNumber(attribute, draft.value, draft.unit);
    case 'text':
      return validateText(attribute, draft.value, options.today ?? new Date());
  }
}

function validateNumber(attribute: Attribute, raw: string, unit: string | null): Problem | null {
  const config = attribute.input_config;
  const text = raw.trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { message: m.errors.number };
  // An entry in another unit is converted and rounded on blur, so only the attribute's unit is checked.
  if (unit !== null && unit !== attribute.unit) return null;
  const value = Number(text);
  const label = attribute.unit_label ?? attribute.unit ?? '';
  const integer = config['integer_only'] === true;
  const places = integer ? 0 : (num(config['decimal_places']) ?? 2);
  if (integer && !Number.isInteger(value)) return { message: m.errors.whole };
  if (decimals(text) > places) return { message: m.errors.decimals, params: { count: places } };
  const min = num(config['min']);
  const max = num(config['max']);
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    if (min !== undefined && max !== undefined) {
      return { message: m.errors.range, params: { min, max, unit: label } };
    }
    return min !== undefined
      ? { message: m.errors.min, params: { min, unit: label } }
      : { message: m.errors.max, params: { max: max ?? 0, unit: label } };
  }
  const step = num(config['step']);
  if (step !== undefined && step > 0) {
    const k = (value - (min ?? 0)) / step;
    if (Math.abs(k - Math.round(k)) > 1e-9) return { message: m.errors.step, params: { step } };
  }
  return null;
}

function validateText(attribute: Attribute, raw: string, today: Date): Problem | null {
  const config = attribute.input_config;
  const type: string = attribute.input_type;
  switch (type) {
    case 'plain_text': {
      const value = config['trim'] === false ? raw : raw.trim();
      if (config['multiline'] !== true && value.includes('\n'))
        return { message: m.errors.lineBreaks };
      const min = num(config['min_length']) ?? 0;
      const max = num(config['max_length']) ?? 255;
      const length = Array.from(value.normalize('NFC')).length;
      if (length < min) return { message: m.errors.tooShort, params: { min } };
      if (length > max) return { message: m.errors.tooLong, params: { max } };
      const regex = config['regex'];
      if (typeof regex === 'string' && regex !== '') {
        let matches: boolean;
        try {
          matches = new RegExp(`^(?:${regex})$`, 'u').test(value);
        } catch {
          // RE2 syntax the browser does not know: the server decides.
          matches = true;
        }
        if (!matches) {
          const custom = config['regex_message'];
          return typeof custom === 'string' && custom !== ''
            ? { message: { key: 'catalog.attribute_renderer.custom', source: custom } }
            : { message: m.errors.pattern };
        }
      }
      return null;
    }
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw))) {
        return { message: m.errors.date };
      }
      const min = resolveDateBound(config['min_date'], today);
      const max = resolveDateBound(config['max_date'], today);
      if (min !== undefined && raw < min) return { message: m.errors.dateMin, params: { min } };
      if (max !== undefined && raw > max) return { message: m.errors.dateMax, params: { max } };
      return null;
    }
    case 'date_time':
      return Number.isNaN(Date.parse(raw)) ? { message: m.errors.dateTime } : null;
    case 'url': {
      let url: URL;
      try {
        url = new URL(raw.trim());
      } catch {
        return { message: m.errors.url };
      }
      const schemes = list(config['allowed_schemes']);
      const allowed = schemes.length > 0 ? schemes : ['https'];
      if (!allowed.includes(url.protocol.replace(/:$/, ''))) {
        return { message: m.errors.urlScheme, params: { schemes: allowed.join(', ') } };
      }
      const domains = list(config['allowed_domains']);
      if (domains.length > 0 && !domainAllowed(url.hostname, domains)) {
        return { message: m.errors.urlDomain, params: { domains: domains.join(', ') } };
      }
      return null;
    }
    case 'email': {
      const value = raw.trim();
      if (value.length > 254 || !EMAIL.test(value)) return { message: m.errors.email };
      const domains = list(config['allowed_domains']);
      const domain = value.split('@')[1] ?? '';
      if (domains.length > 0 && !domainAllowed(domain, domains)) {
        return { message: m.errors.emailDomain, params: { domains: domains.join(', ') } };
      }
      return null;
    }
    default:
      return null;
  }
}
