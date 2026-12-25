import type { StorefrontPage } from '@commerce/contracts';

// F21 §5.1.1 and §8.8: what the role attributes of a page type add to the JSON-LD of its pages.

type Json = Record<string, unknown>;
type Value = StorefrontPage['attributes'][number]['values'][number];

/** The person behind a reference value, as `author`. */
export type Author = { name: string; url: string | null };

const ARTICLES = new Set(['article', 'blog_posting', 'news_article']);
const PLACES = new Set(['local_business', 'store']);
const DURATION: Record<string, string> = { h: 'H', min: 'M', s: 'S' };

/** The values of the attribute a role names; none when the role is not mapped or empty. */
export function roleValues(page: StorefrontPage, role: string): Value[] {
  const slug = page.page_type.roles[role];
  if (slug === undefined) return [];
  return page.attributes.find((entry) => entry.attribute.slug === slug)?.values ?? [];
}

export const roleText = (page: StorefrontPage, role: string): string | null =>
  roleValues(page, role)[0]?.name ?? null;

/** The images of a `file` role; other files are left out. */
export function roleImages(page: StorefrontPage, role: string): string[] {
  return roleValues(page, role).flatMap((value) => {
    const file = value['file'] as { url: string; content_type: string } | undefined;
    return file?.content_type.startsWith('image/') === true ? [file.url] : [];
  });
}

/** The page a reference role points at (`author`). */
export function rolePage(page: StorefrontPage, role: string): string | null {
  const reference = roleValues(page, role)[0]?.['reference'] as
    { entity_type: string; id: string } | undefined;
  return reference?.entity_type === 'page' ? reference.id : null;
}

function dateOf(page: StorefrontPage, role: string): string | null {
  const [value] = roleValues(page, role);
  return ((value?.['date_time'] ?? value?.['date']) as string | null | undefined) ?? null;
}

function numberOf(page: StorefrontPage, role: string): { value: string; unit: string } | null {
  const numeric = roleValues(page, role)[0]?.['numeric'] as
    { value: string | null; unit: string | null } | undefined;
  return numeric?.value ? { value: numeric.value, unit: numeric.unit ?? '' } : null;
}

/** An object without its empty entries; null when nothing is left. */
function filled(entries: Json): Json | null {
  const kept = Object.entries(entries).filter(([, value]) => value !== null && value !== undefined);
  return kept.length === 0 ? null : Object.fromEntries(kept);
}

/** The properties of the role attributes for the structured data type of the page. */
export function roleProperties(structured: string, page: StorefrontPage, author: Author | null) {
  if (ARTICLES.has(structured)) {
    const reading = numberOf(page, 'reading_time');
    const duration = reading ? DURATION[reading.unit] : undefined;
    const tags = roleValues(page, 'tags').map((value) => value.name);
    return (
      filled({
        datePublished: dateOf(page, 'date_published'),
        dateModified: dateOf(page, 'date_modified'),
        author: author && filled({ '@type': 'Person', name: author.name, url: author.url }),
        keywords: tags.length > 0 ? tags.join(', ') : null,
        articleSection: roleText(page, 'category'),
        timeRequired: reading && duration ? `PT${reading.value}${duration}` : null,
      }) ?? {}
    );
  }
  if (PLACES.has(structured)) {
    const address = filled({
      streetAddress: roleText(page, 'address_street'),
      addressLocality: roleText(page, 'address_city'),
      postalCode: roleText(page, 'address_postal_code'),
      addressRegion: roleText(page, 'address_region'),
      addressCountry: roleText(page, 'address_country'),
    });
    const latitude = numberOf(page, 'geo_latitude')?.value;
    const longitude = numberOf(page, 'geo_longitude')?.value;
    const hours = (roleText(page, 'opening_hours') ?? '')
      .split(/[\n;,]/)
      .map((part) => part.trim())
      .filter((part) => part !== '');
    return (
      filled({
        address: address && { '@type': 'PostalAddress', ...address },
        geo: latitude && longitude ? { '@type': 'GeoCoordinates', latitude, longitude } : null,
        telephone: roleText(page, 'telephone'),
        openingHours: hours.length > 0 ? hours : null,
      }) ?? {}
    );
  }
  if (structured === 'person') {
    const bio = roleValues(page, 'bio')[0];
    return (
      filled({
        jobTitle: roleText(page, 'job_title'),
        description: bio ? (bio['plaintext'] ?? bio['plain_text'] ?? bio.name) : null,
      }) ?? {}
    );
  }
  return {};
}
