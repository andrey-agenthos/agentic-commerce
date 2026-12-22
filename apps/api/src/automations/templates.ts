import {
  ApiError,
  automationError,
  decodePublicId,
  encodePublicId,
  TEMPLATE_CONTENT_SCHEMAS,
  TEMPLATE_CONTEXT_OBJECTS,
  type EmailBlock,
  type Template,
  type TemplateRender,
  type TemplateVersion,
} from '@commerce/contracts';
import { and, db, desc, eq, inArray, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';
import {
  checkSyntax,
  renderLiquid,
  rootCause,
  snippetsOf,
  TemplateAbort,
  TemplateLimitError,
  variablesOf,
  type RenderEnvironment,
} from './liquid.js';
import { compileEmailBlocks } from './email-blocks.js';
import { TEMPLATE_LINT_MESSAGES, type TemplateLintCode } from './template-lint-messages.js';
import type { RenderScope } from './template-context.js';

// F19 §5.17–5.18, §8.12.1: template rows, presentation, content validation, lint and rendering
// (slice F19.9).

export type TemplateRow = schema.MessageTemplateRow;
export type VersionRow = schema.MessageTemplateVersionRow;
type Finding = schema.TemplateLintFinding;
type Content = Record<string, unknown>;

export const MAX_CONTENTS_BYTES = 2 * 1024 * 1024;
export const GMAIL_CLIP_BYTES = 102 * 1024;

export const templateId = (id: string) => encodePublicId('tpl', id);

// ---------------------------------------------------------------------------------------------
// Lookup and presentation

/** `tpl_…` or `key:<key>`. */
export async function findTemplate(
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<TemplateRow> {
  const field = options.field ?? 'id';
  const where = ref.startsWith('key:')
    ? eq(schema.messageTemplate.key, ref.slice(4))
    : (() => {
        const id = decodePublicId('tpl', ref);
        if (id === undefined) throw notFound(field);
        return eq(schema.messageTemplate.id, id);
      })();
  const query = db.select().from(schema.messageTemplate).where(where).limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(field);
  return row;
}

export async function versionsById(
  ids: readonly (string | null)[],
): Promise<Map<string, VersionRow>> {
  const wanted = ids.filter((id): id is string => id !== null);
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.messageTemplateVersion)
    .where(inArray(schema.messageTemplateVersion.id, wanted));
  return new Map(rows.map((row) => [row.id, row]));
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

function versionSummary(row: VersionRow | undefined) {
  if (!row) return null;
  return {
    version_number: row.version_number,
    status: row.status,
    locales: Object.keys(row.contents).sort(),
    published_at: iso(row.published_at),
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentVersion(row: VersionRow): TemplateVersion {
  return {
    template_id: templateId(row.template_id),
    version_number: row.version_number,
    status: row.status,
    default_locale: row.default_locale,
    contents: row.contents,
    required_objects: row.required_objects,
    variables_used: row.variables_used,
    lint: row.lint,
    change_note: row.change_note,
    published_at: iso(row.published_at),
    published_by: row.published_by_type
      ? { type: row.published_by_type, id: row.published_by_id }
      : null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentTemplate(row: TemplateRow, versions: Map<string, VersionRow>): Template {
  const usage = row.usage;
  return {
    id: templateId(row.id),
    key: row.key,
    name: row.name,
    kind: row.kind,
    channel: row.channel,
    category: row.category,
    editor: row.editor,
    layout_template_id: row.layout_template_id ? templateId(row.layout_template_id) : null,
    is_system: row.is_system,
    system_key: row.system_key,
    description: row.description,
    folder: row.folder,
    tags: row.tags,
    usage: {
      journeys: usage.journeys ?? [],
      broadcasts: usage.broadcasts ?? [],
      notifications: usage.notifications ?? [],
    },
    status: row.archived_at ? 'archived' : 'active',
    published: versionSummary(
      row.published_version_id ? versions.get(row.published_version_id) : undefined,
    ),
    draft: versionSummary(row.draft_version_id ? versions.get(row.draft_version_id) : undefined),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function presentDetail(row: TemplateRow) {
  const versions = await versionsById([row.draft_version_id, row.published_version_id]);
  const draft = row.draft_version_id ? versions.get(row.draft_version_id) : undefined;
  const published = row.published_version_id ? versions.get(row.published_version_id) : undefined;
  return {
    ...presentTemplate(row, versions),
    draft_version: draft ? presentVersion(draft) : null,
    published_version: published ? presentVersion(published) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Contents

/** An empty Content of the channel (the draft of a new template). */
export function emptyContent(
  channel: schema.TemplateChannel,
  kind: schema.TemplateKind,
  editor: schema.TemplateEditor,
): Content {
  switch (channel) {
    case 'email':
      if (editor === 'visual') {
        return { subject: '', preheader: null, body: { type: 'visual', blocks: [] }, text: null };
      }
      return kind === 'message'
        ? { subject: '', preheader: null, body: { type: 'code', html: '' }, text: null }
        : { body: { type: 'code', html: kind === 'layout' ? '{{ content }}' : '' } };
    case 'sms':
      return { body: '' };
    case 'push':
      return { title: '', body: '' };
    case 'in_app':
      return { layout: 'modal', body_html: '' };
    case 'whatsapp':
      return { provider_template_name: 'template', language: 'en', parameters: [] };
    case 'viber':
      return { type: 'text', text: '' };
    case 'webhook':
      return { method: 'POST', url: 'https://example.com', body: null };
  }
}

/** Validates each locale's Content against the channel schema; INVALID `contents.<locale>.<path>`. */
export function parseContents(
  channel: schema.TemplateChannel,
  contents: Record<string, Content>,
  editor: schema.TemplateEditor,
): Record<string, Content> {
  const parsed: Record<string, Content> = {};
  for (const [locale, content] of Object.entries(contents)) {
    const result = TEMPLATE_CONTENT_SCHEMAS[channel].safeParse(content);
    if (!result.success) {
      const issue = result.error.issues[0];
      const path = ['contents', locale, ...(issue?.path ?? []).map(String)].join('.');
      throw new ApiError({
        code: 'INVALID',
        field: path,
        details: { reason: issue?.code ?? 'invalid', message: issue?.message ?? '' },
      });
    }
    if (channel === 'email' && isVisual(result.data) !== (editor === 'visual')) {
      throw new ApiError({
        code: 'INVALID',
        field: `contents.${locale}.body.type`,
        details: { reason: 'editor_mismatch' },
      });
    }
    parsed[locale] = result.data;
  }
  if (Buffer.byteLength(JSON.stringify(parsed)) > MAX_CONTENTS_BYTES) {
    throw automationError('TEMPLATE_TOO_LARGE', 'contents');
  }
  return parsed;
}

/** Every Liquid string of a Content with its field path (`subject`, `body.html`, `data.x`). */
export function liquidFields(content: Content, prefix = ''): { field: string; source: string }[] {
  const out: { field: string; source: string }[] = [];
  for (const [key, value] of Object.entries(content)) {
    const field = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.push({ field, source: value });
    else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === 'string')
          out.push({ field: `${field}.${String(index)}`, source: item });
        else if (item && typeof item === 'object')
          out.push(...liquidFields(item as Content, `${field}.${String(index)}`));
      });
    } else if (value && typeof value === 'object')
      out.push(...liquidFields(value as Content, field));
  }
  return out;
}

const emailHtml = (content: Content): string =>
  (content['body'] as { html?: string } | undefined)?.html ?? '';

/** A visual body compiled to the HTML the rest of the pipeline works on; others as they are. */
function compiled(content: Content, category: schema.TemplateCategory | null): Content {
  const body = content['body'] as { type?: unknown; blocks?: EmailBlock[] } | undefined;
  if (body?.type !== 'visual' || !body.blocks) return content;
  const marketing = category === 'marketing';
  return {
    ...content,
    body: { type: 'code', html: compileEmailBlocks(body.blocks, { marketing }) },
  };
}

export const isVisual = (content: Content) =>
  (content['body'] as { type?: unknown } | undefined)?.type === 'visual';

// ---------------------------------------------------------------------------------------------
// Lint (§5.18 `lint`, §12.13 lint panel)

function finding(
  code: TemplateLintCode,
  locale: string | null,
  field: string | null,
  details?: Record<string, unknown>,
): Finding {
  const message = TEMPLATE_LINT_MESSAGES[code];
  return {
    code,
    locale,
    field,
    message: message.source,
    message_key: message.key,
    ...(details ? { details } : {}),
  };
}

const UNSUBSCRIBE = /links\.unsubscribe_url|\blinks\s*\[\s*['"]unsubscribe_url['"]\s*\]/;
const ADDRESS = /store\.address/;
const SMS_OPT_OUT = /\b(STOP|STOPP|NIE|UNSUBSCRIBE|ODJAVA|STOPALL)\b/;

/** `<img …>` tags without an `alt` attribute. */
function imagesWithoutAlt(html: string): number {
  return [...html.matchAll(/<img\b[^>]*>/gi)].filter((m) => !/\salt\s*=/i.test(m[0])).length;
}

export type LintInput = {
  template: Pick<TemplateRow, 'kind' | 'channel' | 'category'>;
  defaultLocale: string;
  contents: Record<string, Content>;
  /** Source of the layout's HTML (published, default locale): unsubscribe and address may live there. */
  layoutHtml: string | null;
  /** Keys of published snippets of the environment. */
  publishedSnippets: ReadonlySet<string>;
};

export type LintResult = {
  lint: schema.TemplateLint;
  required_objects: string[];
  variables_used: string[];
};

export function lintContents(input: LintInput): LintResult {
  const { template, contents } = input;
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const variables = new Set<string>();
  if (!(input.defaultLocale in contents)) {
    errors.push(finding('default_locale_missing', input.defaultLocale, null));
  }
  const isEmailMessage = template.channel === 'email' && template.kind === 'message';
  const marketing = template.category === 'marketing';
  for (const [locale, stored] of Object.entries(contents)) {
    const content = compiled(stored, template.category);
    for (const { field, source } of liquidFields(content)) {
      const error = checkSyntax(source);
      if (error) {
        errors.push(
          finding('liquid_syntax', locale, field, {
            error: error.message,
            line: error.line,
            column: error.column,
          }),
        );
        continue;
      }
      for (const variable of variablesOf(source)) variables.add(variable);
      for (const key of snippetsOf(source)) {
        if (!input.publishedSnippets.has(key)) {
          warnings.push(finding('snippet_unknown', locale, field, { snippet: key }));
        }
      }
      if (/\b(?:href|src)\s*=\s*["']http:\/\//i.test(source)) {
        warnings.push(finding('insecure_link', locale, field));
      }
    }
    if (template.channel === 'email') {
      const html = emailHtml(content);
      if (/^\s*<mjml\b/i.test(html)) errors.push(finding('mjml_unsupported', locale, 'body.html'));
      const missingAlt = imagesWithoutAlt(html);
      if (missingAlt > 0) {
        errors.push(finding('missing_alt', locale, 'body.html', { count: missingAlt }));
      }
      if (Buffer.byteLength(html) > GMAIL_CLIP_BYTES) {
        warnings.push(finding('gmail_clipping', locale, 'body.html'));
      }
      if (template.kind === 'layout' && !/\{\{-?\s*content\s*-?\}\}/.test(html)) {
        errors.push(finding('layout_missing_content', locale, 'body.html'));
      }
    }
    if (isEmailMessage) {
      const subject = content['subject'];
      if (typeof subject !== 'string' || subject.trim() === '') {
        errors.push(finding('missing_subject', locale, 'subject'));
      }
      if (marketing) {
        // BR-F19-77: the unsubscribe link and the postal address, in the body or its layout.
        const html = `${emailHtml(content)}\n${input.layoutHtml ?? ''}`;
        if (!UNSUBSCRIBE.test(html))
          errors.push(finding('missing_unsubscribe', locale, 'body.html'));
        if (!ADDRESS.test(html)) errors.push(finding('missing_address', locale, 'body.html'));
      }
    }
    if (template.channel === 'sms' && marketing) {
      const body = typeof content['body'] === 'string' ? content['body'] : '';
      if (!SMS_OPT_OUT.test(body)) warnings.push(finding('sms_opt_out_missing', locale, 'body'));
    }
  }
  const objects = new Set<string>();
  for (const variable of variables) {
    const root = variable.split('.')[0] ?? '';
    if ((TEMPLATE_CONTEXT_OBJECTS as readonly string[]).includes(root) && root !== 'customer') {
      objects.add(root);
    }
  }
  return {
    lint: { errors, warnings },
    required_objects: [...objects].sort(),
    variables_used: [...variables].sort(),
  };
}

/** Published snippet keys of the environment. */
export async function publishedSnippetKeys(): Promise<Set<string>> {
  const rows = await db
    .select({ key: schema.messageTemplate.key })
    .from(schema.messageTemplate)
    .where(
      and(
        eq(schema.messageTemplate.kind, 'snippet'),
        sql`${schema.messageTemplate.published_version_id} IS NOT NULL`,
        sql`${schema.messageTemplate.archived_at} IS NULL`,
      ),
    );
  return new Set(rows.map((row) => row.key));
}

/** The published version of a template, or null. */
export async function publishedVersionOf(row: TemplateRow): Promise<VersionRow | null> {
  if (!row.published_version_id) return null;
  const [version] = await db
    .select()
    .from(schema.messageTemplateVersion)
    .where(eq(schema.messageTemplateVersion.id, row.published_version_id))
    .limit(1);
  return version ?? null;
}

/** Content of `version` in `locale`, else in its default locale. */
export function contentIn(
  version: VersionRow,
  locale: string,
): { locale: string; content: Content } {
  const exact = version.contents[locale];
  if (exact) return { locale, content: exact };
  const language = locale.split('-')[0];
  const sameLanguage = Object.keys(version.contents).find((l) => l.split('-')[0] === language);
  if (sameLanguage)
    return { locale: sameLanguage, content: version.contents[sameLanguage] as Content };
  return {
    locale: version.default_locale,
    content: version.contents[version.default_locale] ?? {},
  };
}

/** The `{% snippet %}` source loader of one render: published email snippets, cached per key. */
export function snippetResolver(locale: string): (key: string) => Promise<string | null> {
  const cache = new Map<string, string | null>();
  return async (key) => {
    if (cache.has(key)) return cache.get(key) ?? null;
    const [snippet] = await db
      .select()
      .from(schema.messageTemplate)
      .where(and(eq(schema.messageTemplate.key, key), eq(schema.messageTemplate.kind, 'snippet')))
      .limit(1);
    const published = snippet ? await publishedVersionOf(snippet) : null;
    const content = published ? contentIn(published, locale).content : null;
    const body = content ? (content['body'] as { html?: string } | undefined)?.html : undefined;
    const source = typeof body === 'string' ? body : null;
    cache.set(key, source);
    return source;
  };
}

/** The published layout HTML of a template (default locale), for lint. */
export async function layoutHtmlOf(layoutId: string | null): Promise<string | null> {
  if (!layoutId) return null;
  const [layout] = await db
    .select()
    .from(schema.messageTemplate)
    .where(eq(schema.messageTemplate.id, layoutId))
    .limit(1);
  if (!layout) return null;
  const version = await publishedVersionOf(layout);
  return version ? emailHtml(contentIn(version, version.default_locale).content) : null;
}

/** The next version number of a template. */
export async function nextVersionNumber(templateRowId: string): Promise<number> {
  const [last] = await db
    .select({ n: schema.messageTemplateVersion.version_number })
    .from(schema.messageTemplateVersion)
    .where(eq(schema.messageTemplateVersion.template_id, templateRowId))
    .orderBy(desc(schema.messageTemplateVersion.version_number))
    .limit(1);
  return (last?.n ?? 0) + 1;
}

// ---------------------------------------------------------------------------------------------
// Rendering

/** The reason of a failed render (`TEMPLATE_RENDER_ERROR` details, BR-F19-83 drop reasons). */
export type RenderFailure = {
  reason: 'render_error' | 'aborted_by_template' | 'limit_exceeded';
  message: string;
  locale: string;
  field: string | null;
  abort_reason?: string;
  limit?: string;
};

export class TemplateRenderFailure extends Error {
  constructor(readonly failure: RenderFailure) {
    super(failure.message);
    this.name = 'TemplateRenderFailure';
  }
}

async function renderField(
  source: string,
  scope: RenderScope,
  env: RenderEnvironment,
  locale: string,
  field: string,
): Promise<string> {
  try {
    return await renderLiquid(source, scope, env);
  } catch (error) {
    const cause = rootCause(error);
    if (cause instanceof TemplateAbort) {
      throw new TemplateRenderFailure({
        reason: 'aborted_by_template',
        message: cause.message,
        locale,
        field,
        abort_reason: cause.reason,
      });
    }
    if (cause instanceof TemplateLimitError) {
      throw new TemplateRenderFailure({
        reason: 'limit_exceeded',
        message: cause.message,
        locale,
        field,
        limit: cause.limit,
      });
    }
    throw new TemplateRenderFailure({
      reason: 'render_error',
      message: (error as Error).message,
      locale,
      field,
    });
  }
}

/** Renders every string of a Content (non-email channels), keeping its shape. */
async function renderDeep(
  value: unknown,
  scope: RenderScope,
  env: RenderEnvironment,
  locale: string,
  field: string,
): Promise<unknown> {
  if (typeof value === 'string') return renderField(value, scope, env, locale, field);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const [index, item] of value.entries()) {
      out.push(await renderDeep(item, scope, env, locale, `${field}.${String(index)}`));
    }
    return out;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = await renderDeep(item, scope, env, locale, field ? `${field}.${key}` : key);
    }
    return out;
  }
  return value;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/** Plain-text part from HTML: block breaks, `text (url)` links, entities decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, '')
    .replace(
      /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_, href: string, text: string) => {
        const label = text.replace(/<[^>]+>/g, '').trim();
        return label && label !== href ? `${label} (${href})` : href;
      },
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|section)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#39|[a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENDED = '^{}\\[~]|€\f';

/** SMS encoding and segment count (GSM-7: 160/153, UCS-2: 70/67). */
export function smsSegments(text: string): {
  encoding: 'gsm7' | 'ucs2';
  characters: number;
  segments: number;
} {
  let gsmLength = 0;
  let gsm = true;
  for (const char of text) {
    if (GSM7.includes(char)) gsmLength += 1;
    else if (GSM7_EXTENDED.includes(char)) gsmLength += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    return {
      encoding: 'gsm7',
      characters: gsmLength,
      segments: gsmLength === 0 ? 0 : gsmLength <= 160 ? 1 : Math.ceil(gsmLength / 153),
    };
  }
  const units = text.length;
  return {
    encoding: 'ucs2',
    characters: units,
    segments: units <= 70 ? 1 : Math.ceil(units / 67),
  };
}

export type RenderRequest = {
  template: TemplateRow;
  version: VersionRow;
  locale: string;
  scope: RenderScope;
  env: Omit<RenderEnvironment, 'locale'>;
  /** The layout's published version, when the template has one. */
  layout: VersionRow | null;
};

/** Renders one version in one locale (§8.12.1). Throws TemplateRenderFailure. */
export async function renderVersion(request: RenderRequest): Promise<TemplateRender> {
  const { template, version } = request;
  const found = contentIn(version, request.locale);
  const { locale } = found;
  const content = compiled(found.content, template.category);
  const env: RenderEnvironment = { ...request.env, locale };
  const scope = request.scope;
  const warnings: Finding[] = [];
  if (template.channel === 'email') {
    const subject =
      typeof content['subject'] === 'string'
        ? (await renderField(content['subject'], scope, env, locale, 'subject')).trim()
        : null;
    const preheader =
      typeof content['preheader'] === 'string'
        ? (await renderField(content['preheader'], scope, env, locale, 'preheader')).trim()
        : null;
    const messageScope = { ...scope, message: { ...(scope['message'] as object), subject } };
    let html = await renderField(emailHtml(content), messageScope, env, locale, 'body.html');
    if (request.layout && !isVisual(found.content)) {
      const layoutContent = contentIn(request.layout, locale).content;
      html = await renderField(
        emailHtml(layoutContent),
        { ...messageScope, content: html },
        env,
        locale,
        'layout.body.html',
      );
    }
    if (preheader) {
      const hidden = `<div style="display:none;max-height:0;overflow:hidden">${preheader}</div>`;
      html = /<body\b[^>]*>/i.test(html)
        ? html.replace(/<body\b[^>]*>/i, (tag) => `${tag}${hidden}`)
        : `${hidden}${html}`;
    }
    const text =
      typeof content['text'] === 'string' && content['text'].trim() !== ''
        ? await renderField(content['text'], messageScope, env, locale, 'text')
        : htmlToText(html);
    const size = Buffer.byteLength(html);
    if (size > GMAIL_CLIP_BYTES) warnings.push(finding('gmail_clipping', locale, 'body.html'));
    return {
      locale,
      subject,
      preheader,
      html,
      text,
      content: null,
      sms_segments: null,
      size_bytes: size,
      warnings,
    };
  }
  const rendered = (await renderDeep(content, scope, env, locale, '')) as Record<string, unknown>;
  const sms =
    template.channel === 'sms' && typeof rendered['body'] === 'string'
      ? smsSegments(rendered['body'])
      : null;
  return {
    locale,
    subject: null,
    preheader: null,
    html: null,
    text: template.channel === 'sms' ? (rendered['body'] as string) : null,
    content: rendered,
    sms_segments: sms,
    size_bytes: Buffer.byteLength(JSON.stringify(rendered)),
    warnings,
  };
}

/** The F26-style API error of a failed render. */
export function renderError(failure: RenderFailure): ApiError {
  return automationError(
    'TEMPLATE_RENDER_ERROR',
    failure.field ? `contents.${failure.locale}.${failure.field}` : undefined,
    {
      ...failure,
    },
  );
}

// ---------------------------------------------------------------------------------------------
// HTML import (§9.7 `template.render_html_import`)

/** Removes scripts, forms, event handlers and `javascript:` URLs; the `<title>` as subject. */
export function sanitizeImportedHtml(html: string): { subject: string | null; html: string } {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? null;
  const cleaned = html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<\/?form\b[^>]*>/gi, '')
    .replace(/<(input|button|select|textarea|iframe|object|embed)\b[\s\S]*?(<\/\1\s*>|\/?>)/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
  return { subject: title === '' ? null : title, html: cleaned };
}
