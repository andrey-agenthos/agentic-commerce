import { randomUUID } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  automationError,
  encodePublicId,
  resolveList,
  type templateArchive,
  type templateCreate,
  type templateDelete,
  type templateDraftSave,
  type templateDuplicate,
  type templateGet,
  type templateList,
  type templatePreview,
  type templatePublish,
  type templateRenderHtmlImport,
  type templateTestSend,
  type templateUpdate,
  type templateVersions,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { inOrder, likeTerm, pageIds } from './list.js';
import { requireActiveProvider, resolveSender } from './messaging.js';
import type { AutomationDependencies } from './ports.js';
import { ensureSettings, findProfile } from './store.js';
import { baseScope, fixtureScope, type FixtureKey, type RenderScope } from './template-context.js';
import {
  contentIn,
  emptyContent,
  findTemplate,
  layoutHtmlOf,
  lintContents,
  nextVersionNumber,
  parseContents,
  presentDetail,
  presentTemplate,
  presentVersion,
  publishedSnippetKeys,
  publishedVersionOf,
  renderError,
  renderVersion,
  sanitizeImportedHtml,
  TemplateRenderFailure,
  versionsById,
  type TemplateRow,
  type VersionRow,
} from './templates.js';

// F19 §9.7 template operations (slice F19.9).

const MAX_TEMPLATES = 2000;

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** Active locales of the environment and the default one (F05 `environment_locale`). */
async function environmentLocales(): Promise<{ locales: Set<string>; fallback: string }> {
  const rows = await db
    .select({
      locale: schema.environmentLocale.locale,
      is_default: schema.environmentLocale.is_default,
    })
    .from(schema.environmentLocale)
    .where(eq(schema.environmentLocale.is_active, true));
  const fallback = rows.find((row) => row.is_default)?.locale ?? rows[0]?.locale ?? 'en';
  return { locales: new Set(rows.map((row) => row.locale)), fallback };
}

async function assertLocales(locales: readonly string[], field: string): Promise<void> {
  const { locales: active } = await environmentLocales();
  if (active.size === 0) return;
  const unknown = locales.find((locale) => !active.has(locale));
  if (unknown !== undefined) throw invalid(field, 'locale_not_enabled', { locale: unknown });
}

async function findLayout(ref: string | null | undefined): Promise<string | null> {
  if (ref === undefined || ref === null) return null;
  const layout = await findTemplate(ref, { field: 'layout_template_id' });
  if (layout.kind !== 'layout' || layout.channel !== 'email') {
    throw invalid('layout_template_id', 'not_a_layout');
  }
  return layout.id;
}

/** Templates that use `row` as their layout. */
async function layoutUsers(row: TemplateRow): Promise<number> {
  if (row.kind !== 'layout') return 0;
  const [found] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.messageTemplate)
    .where(eq(schema.messageTemplate.layout_template_id, row.id));
  return found?.n ?? 0;
}

async function assertNotInUse(row: TemplateRow): Promise<void> {
  const usage = row.usage;
  const uses =
    (usage.journeys?.length ?? 0) +
    (usage.broadcasts?.length ?? 0) +
    (usage.notifications?.length ?? 0);
  const layoutUses = await layoutUsers(row);
  if (uses > 0 || layoutUses > 0) {
    throw automationError('TEMPLATE_IN_USE', 'id', { usage, layout_users: layoutUses });
  }
}

export function templateHandlers(deps: AutomationDependencies) {
  async function audit(
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: object | null,
    after: object | null,
    row: TemplateRow,
    extra?: Record<string, unknown>,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'message_template', id: row.id, display: row.key },
      before,
      after,
      ...(extra ? { context: extra } : {}),
    });
  }

  /** Lints `contents` for `row` and returns the computed version columns. */
  async function lintFor(
    row: TemplateRow,
    defaultLocale: string,
    contents: Record<string, Record<string, unknown>>,
  ) {
    return lintContents({
      template: row,
      defaultLocale,
      contents,
      layoutHtml: await layoutHtmlOf(row.layout_template_id),
      publishedSnippets: await publishedSnippetKeys(),
    });
  }

  async function insertVersion(
    context: OperationContext,
    row: TemplateRow,
    defaultLocale: string,
    contents: Record<string, Record<string, unknown>>,
  ): Promise<VersionRow> {
    const linted = await lintFor(row, defaultLocale, contents);
    const [version] = await db
      .insert(schema.messageTemplateVersion)
      .values({
        environment_id: row.environment_id,
        template_id: row.id,
        version_number: await nextVersionNumber(row.id),
        status: 'draft',
        default_locale: defaultLocale,
        contents,
        ...linted,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .returning();
    if (!version) throw new ApiError({ code: 'INTERNAL' });
    return version;
  }

  async function createTemplate(
    context: OperationContext,
    values: {
      key: string;
      name: string;
      kind: schema.TemplateKind;
      channel: schema.TemplateChannel;
      category: schema.TemplateCategory;
      editor: schema.TemplateEditor;
      layoutId: string | null;
      description: string | null;
      folder: string | null;
      tags: string[];
      defaultLocale: string;
      contents: Record<string, Record<string, unknown>>;
    },
  ): Promise<TemplateRow> {
    const environment = environmentOf(context);
    const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.messageTemplate);
    if ((count?.n ?? 0) >= MAX_TEMPLATES) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        field: 'key',
        details: { limit: MAX_TEMPLATES },
      });
    }
    const inserted = await db
      .insert(schema.messageTemplate)
      .values({
        environment_id: environment.id,
        key: values.key,
        name: values.name,
        kind: values.kind,
        channel: values.channel,
        category: values.category,
        editor: values.editor,
        layout_template_id: values.layoutId,
        description: values.description,
        folder: values.folder,
        tags: values.tags,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        ...actorColumns(context),
      })
      .onConflictDoNothing()
      .returning();
    const row = inserted[0];
    if (!row) throw new ApiError({ code: 'UNIQUE', field: 'key' });
    const version = await insertVersion(context, row, values.defaultLocale, values.contents);
    const [updated] = await db
      .update(schema.messageTemplate)
      .set({ draft_version_id: version.id })
      .where(eq(schema.messageTemplate.id, row.id))
      .returning();
    if (!updated) throw new ApiError({ code: 'INTERNAL' });
    return updated;
  }

  /** The version a preview or test send renders: `number`, else the draft, else the published. */
  async function versionToRender(
    row: TemplateRow,
    number: number | undefined,
  ): Promise<VersionRow> {
    if (number !== undefined) {
      const [version] = await db
        .select()
        .from(schema.messageTemplateVersion)
        .where(
          and(
            eq(schema.messageTemplateVersion.template_id, row.id),
            eq(schema.messageTemplateVersion.version_number, number),
          ),
        )
        .limit(1);
      if (!version) throw notFound('version');
      return version;
    }
    const versions = await versionsById([row.draft_version_id, row.published_version_id]);
    const version =
      (row.draft_version_id ? versions.get(row.draft_version_id) : undefined) ??
      (row.published_version_id ? versions.get(row.published_version_id) : undefined);
    if (!version) throw notFound('version');
    return version;
  }

  /** The §8.12.1 scope of a preview or test send. */
  async function scopeFor(
    context: OperationContext,
    row: TemplateRow,
    input: {
      customer_id?: string | undefined;
      fixture_key?: FixtureKey | undefined;
      trigger_payload?: Record<string, unknown> | undefined;
    },
    locale: string,
  ): Promise<{
    scope: RenderScope;
    timezone: string;
    currency: string | null;
    locale: string | null;
  }> {
    const environment = environmentOf(context);
    const store = await deps.storeInfo.get(context);
    const now = deps.now();
    let scope: RenderScope = {
      ...fixtureScope(input.fixture_key ?? 'generic'),
      ...baseScope({ store, trackingHost: deps.trackingHost, channel: row.channel, now, locale }),
    };
    let timezone = store.timezone;
    let customerLocale: string | null = null;
    if (input.customer_id !== undefined) {
      if (!context.principal.permissions.has('customers:read')) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          field: 'customer_id',
          details: { missing: ['customers:read'] },
        });
      }
      const customer = await deps.customers.find(environment.id, input.customer_id).catch(() => {
        throw notFound('customer_id');
      });
      const profile = await findProfile(customer.id);
      timezone = profile?.timezone ?? timezone;
      customerLocale = profile?.locale ?? customer.locale;
      const fullName = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
      scope = {
        ...scope,
        customer: {
          id: encodePublicId('cus', customer.id),
          email: customer.email,
          first_name: customer.first_name,
          last_name: customer.last_name,
          full_name: fullName === '' ? null : fullName,
          phone: customer.phone,
          locale: customerLocale,
          timezone: profile?.timezone ?? null,
          created_at: customer.created_at.toISOString(),
          is_guest: customer.is_guest_profile,
          attributes: profile?.attributes ?? {},
          traits: profile?.traits ?? {},
          account_url: (scope['links'] as { account_url?: string | null }).account_url ?? null,
        },
      };
    }
    if (input.trigger_payload) {
      scope = { ...scope, trigger: input.trigger_payload, ...input.trigger_payload };
    }
    const currency =
      ((scope['order'] ?? scope['checkout']) as { currency?: string } | undefined)?.currency ??
      store.currency;
    return { scope, timezone, currency, locale: customerLocale };
  }

  async function renderFor(
    context: OperationContext,
    row: TemplateRow,
    input: {
      version?: number | undefined;
      locale?: string | undefined;
      customer_id?: string | undefined;
      fixture_key?: FixtureKey | undefined;
      trigger_payload?: Record<string, unknown> | undefined;
    },
  ) {
    const version = await versionToRender(row, input.version);
    const requested = input.locale ?? version.default_locale;
    const built = await scopeFor(context, row, input, requested);
    // BR-F19-82 without an explicit locale: the customer's, else the template default.
    const locale = input.locale ?? built.locale ?? version.default_locale;
    const layoutRow = row.layout_template_id
      ? (
          await db
            .select()
            .from(schema.messageTemplate)
            .where(eq(schema.messageTemplate.id, row.layout_template_id))
            .limit(1)
        )[0]
      : undefined;
    const layout = layoutRow ? await publishedVersionOf(layoutRow) : null;
    const snippetCache = new Map<string, string | null>();
    try {
      const rendered = await renderVersion({
        template: row,
        version,
        locale,
        scope: built.scope,
        layout,
        env: {
          timezone: built.timezone,
          currency: built.currency,
          now: deps.now(),
          recommendations: deps.recommendations,
          snippet: async (key) => {
            const cacheKey = `${key}\u0000${locale}`;
            if (snippetCache.has(cacheKey)) return snippetCache.get(cacheKey) ?? null;
            const [snippet] = await db
              .select()
              .from(schema.messageTemplate)
              .where(
                and(
                  eq(schema.messageTemplate.key, key),
                  eq(schema.messageTemplate.kind, 'snippet'),
                ),
              )
              .limit(1);
            const published = snippet ? await publishedVersionOf(snippet) : null;
            const content = published ? contentIn(published, locale).content : null;
            const body = content
              ? (content['body'] as { html?: string } | undefined)?.html
              : undefined;
            const source = typeof body === 'string' ? body : null;
            snippetCache.set(cacheKey, source);
            return source;
          },
        },
      });
      return { rendered, version };
    } catch (error) {
      if (error instanceof TemplateRenderFailure) throw renderError(error.failure);
      throw error;
    }
  }

  return {
    list: (async (input, context) => {
      const list = resolveList(input, {
        sortable: ['name', 'key', 'updated_at', 'created_at'],
        defaultSort: [{ field: 'updated_at', direction: 'desc' }],
      });
      const status = input.status ?? 'active';
      const where = sql.join(
        [
          status === 'all'
            ? sql`true`
            : status === 'archived'
              ? sql`archived_at is not null`
              : sql`archived_at is null`,
          input.channel ? sql`channel = ${input.channel}` : sql`true`,
          input.kind ? sql`kind = ${input.kind}` : sql`true`,
          input.category ? sql`category = ${input.category}` : sql`true`,
          input.folder ? sql`folder = ${input.folder}` : sql`true`,
          list.search
            ? sql`(key ilike ${likeTerm(list.search)} or name ilike ${likeTerm(list.search)})`
            : sql`true`,
        ],
        sql` and `,
      );
      const page = await pageIds(context, {
        op: 'template.list',
        table: sql`message_template`,
        list,
        columns: {
          id: sql`id`,
          name: sql`name`,
          key: sql`key`,
          updated_at: sql`updated_at`,
          created_at: sql`created_at`,
        },
        where,
        filter: [status, input.channel, input.kind, input.category, input.folder],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.messageTemplate)
            .where(inArray(schema.messageTemplate.id, page.ids))
        : [];
      const ordered = inOrder(page.ids, rows);
      const versions = await versionsById(
        ordered.flatMap((row) => [row.draft_version_id, row.published_version_id]),
      );
      return {
        items: ordered.map((row) => presentTemplate(row, versions)),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof templateList>,

    get: (async (input) => presentDetail(await findTemplate(input.id))) satisfies OperationHandler<
      typeof templateGet
    >,

    versions: (async (input, context) => {
      const row = await findTemplate(input.id);
      const list = resolveList(input, {
        sortable: ['version_number'],
        defaultSort: [{ field: 'version_number', direction: 'desc' }],
      });
      const page = await pageIds(context, {
        op: 'template.versions',
        table: sql`message_template_version`,
        list,
        columns: { id: sql`id`, version_number: sql`version_number` },
        where: sql`template_id = ${row.id}`,
        filter: [row.id],
      });
      const rows = page.ids.length
        ? await db
            .select()
            .from(schema.messageTemplateVersion)
            .where(inArray(schema.messageTemplateVersion.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(presentVersion), page_info: page.page_info };
    }) satisfies OperationHandler<typeof templateVersions>,

    create: (async (input, context) => {
      const kind = input.kind ?? 'message';
      if (kind !== 'message' && input.channel !== 'email') {
        throw invalid('kind', 'layouts_and_snippets_are_email_only');
      }
      const editor = input.editor ?? (input.channel === 'email' ? 'code' : 'plain');
      if (editor === 'visual') throw invalid('editor', 'visual_builder_not_available');
      if (input.channel === 'email' ? editor !== 'code' : editor !== 'plain') {
        throw invalid('editor', 'not_for_channel');
      }
      if (kind !== 'message' && input.layout_template_id) {
        throw invalid('layout_template_id', 'only_messages_have_layouts');
      }
      if (input.layout_template_id && input.channel !== 'email') {
        throw invalid('layout_template_id', 'only_email_has_layouts');
      }
      const { fallback } = await environmentLocales();
      const defaultLocale = input.default_locale ?? fallback;
      const contents = parseContents(
        input.channel,
        input.contents ?? { [defaultLocale]: emptyContent(input.channel, kind) },
      );
      await assertLocales([defaultLocale, ...Object.keys(contents)], 'contents');
      const row = await createTemplate(context, {
        key: input.key,
        name: input.name,
        kind,
        channel: input.channel,
        category: input.category ?? (kind === 'message' ? 'marketing' : 'transactional'),
        editor,
        layoutId: await findLayout(input.layout_template_id),
        description: input.description ?? null,
        folder: input.folder ?? null,
        tags: input.tags ? [...new Set(input.tags)] : [],
        defaultLocale,
        contents,
      });
      await audit(context, 'template.create', 'create', null, row, row);
      return presentDetail(row);
    }) satisfies OperationHandler<typeof templateCreate>,

    update: (async (input, context) => {
      const before = await findTemplate(input.id, { lock: true });
      assertExpectedVersion(before.version, input.expected_version);
      if (input.layout_template_id && (before.kind !== 'message' || before.channel !== 'email')) {
        throw invalid('layout_template_id', 'only_email_messages_have_layouts');
      }
      const layoutId =
        input.layout_template_id === undefined
          ? undefined
          : await findLayout(input.layout_template_id);
      const [row] = await db
        .update(schema.messageTemplate)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(layoutId === undefined ? {} : { layout_template_id: layoutId }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.folder === undefined ? {} : { folder: input.folder }),
          ...(input.tags === undefined ? {} : { tags: [...new Set(input.tags)] }),
          version: sql`${schema.messageTemplate.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messageTemplate.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      // The category and layout change what the draft must contain: lint it again.
      if (row.draft_version_id && (input.category !== undefined || layoutId !== undefined)) {
        const [draft] = await db
          .select()
          .from(schema.messageTemplateVersion)
          .where(eq(schema.messageTemplateVersion.id, row.draft_version_id))
          .limit(1);
        if (draft) {
          const linted = await lintFor(row, draft.default_locale, draft.contents);
          await db
            .update(schema.messageTemplateVersion)
            .set(linted)
            .where(eq(schema.messageTemplateVersion.id, draft.id));
        }
      }
      await audit(context, 'template.update', 'update', before, row, row);
      return presentDetail(row);
    }) satisfies OperationHandler<typeof templateUpdate>,

    draftSave: (async (input, context) => {
      const row = await findTemplate(input.id, { lock: true });
      const contents = parseContents(row.channel, input.contents);
      await assertLocales([input.default_locale, ...Object.keys(contents)], 'contents');
      const linted = await lintFor(row, input.default_locale, contents);
      if (row.draft_version_id) {
        const [draft] = await db
          .select()
          .from(schema.messageTemplateVersion)
          .where(eq(schema.messageTemplateVersion.id, row.draft_version_id))
          .for('update');
        if (!draft) throw new ApiError({ code: 'INTERNAL' });
        assertExpectedVersion(draft.version, input.expected_version);
        const [saved] = await db
          .update(schema.messageTemplateVersion)
          .set({
            default_locale: input.default_locale,
            contents,
            ...linted,
            version: sql`${schema.messageTemplateVersion.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.messageTemplateVersion.id, draft.id))
          .returning();
        if (!saved) throw new ApiError({ code: 'INTERNAL' });
        await db
          .update(schema.messageTemplate)
          .set({ ...actorColumns(context) })
          .where(eq(schema.messageTemplate.id, row.id));
        await audit(context, 'template.draft_save', 'update', null, null, row, {
          version_number: saved.version_number,
        });
        return presentVersion(saved);
      }
      const version = await insertVersion(context, row, input.default_locale, contents);
      await db
        .update(schema.messageTemplate)
        .set({ draft_version_id: version.id, ...actorColumns(context) })
        .where(eq(schema.messageTemplate.id, row.id));
      await audit(context, 'template.draft_save', 'update', null, null, row, {
        version_number: version.version_number,
      });
      return presentVersion(version);
    }) satisfies OperationHandler<typeof templateDraftSave>,

    publish: (async (input, context) => {
      const row = await findTemplate(input.id, { lock: true });
      if (!row.draft_version_id) throw invalid('id', 'no_draft');
      const [draft] = await db
        .select()
        .from(schema.messageTemplateVersion)
        .where(eq(schema.messageTemplateVersion.id, row.draft_version_id))
        .for('update');
      if (!draft) throw new ApiError({ code: 'INTERNAL' });
      // Lint again: the layout or published snippets may have changed since the draft was saved.
      const linted = await lintFor(row, draft.default_locale, draft.contents);
      const errors = linted.lint.errors;
      const syntax = errors.filter((e) => e.code === 'liquid_syntax');
      if (syntax.length > 0) {
        throw automationError('TEMPLATE_LIQUID_SYNTAX', 'contents', { errors: syntax });
      }
      const compliance = errors.filter(
        (e) => e.code === 'missing_unsubscribe' || e.code === 'missing_address',
      );
      if (compliance.length > 0) {
        throw automationError('TEMPLATE_MISSING_UNSUBSCRIBE', 'contents', { errors: compliance });
      }
      if (errors.length > 0) {
        throw new ApiError({
          code: 'INVALID',
          field: 'contents',
          details: { reason: 'lint_errors', errors },
        });
      }
      const now = deps.now();
      const [published] = await db
        .update(schema.messageTemplateVersion)
        .set({
          ...linted,
          status: 'published',
          change_note: input.change_note ?? null,
          published_at: now,
          published_by_type: context.principal.actor.type,
          published_by_id: context.principal.actor.id,
          version: sql`${schema.messageTemplateVersion.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messageTemplateVersion.id, draft.id))
        .returning();
      if (!published) throw new ApiError({ code: 'INTERNAL' });
      const [after] = await db
        .update(schema.messageTemplate)
        .set({
          published_version_id: published.id,
          draft_version_id: null,
          version: sql`${schema.messageTemplate.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messageTemplate.id, row.id))
        .returning();
      await audit(context, 'template.publish', 'update', row, after ?? null, row, {
        version_number: published.version_number,
      });
      return presentVersion(published);
    }) satisfies OperationHandler<typeof templatePublish>,

    preview: (async (input, context) => {
      const row = await findTemplate(input.id);
      const { rendered } = await renderFor(context, row, input);
      return rendered;
    }) satisfies OperationHandler<typeof templatePreview>,

    testSend: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findTemplate(input.id);
      if (row.kind !== 'message') throw invalid('id', 'not_a_message_template');
      if (row.channel !== 'email' && row.channel !== 'sms') {
        throw invalid('id', 'test_send_channel_not_supported', { channel: row.channel });
      }
      const settings = await ensureSettings(environment.id);
      const allow = settings.sandbox_allowlist as {
        emails?: string[];
        domains?: string[];
        phones?: string[];
      };
      const recipients = [...new Set(input.recipients.map((r) => r.trim()))];
      for (const [index, recipient] of recipients.entries()) {
        const allowed =
          row.channel === 'email'
            ? (allow.emails ?? []).some((e) => e.toLowerCase() === recipient.toLowerCase()) ||
              (allow.domains ?? []).some((d) =>
                recipient.toLowerCase().endsWith(`@${d.toLowerCase().replace(/^@/, '')}`),
              ) ||
              (recipient.includes('@') && (await deps.staff.isStaffEmail(recipient)))
            : (allow.phones ?? []).includes(recipient);
        if (!allowed) {
          throw automationError('TEST_RECIPIENT_NOT_ALLOWED', `recipients.${String(index)}`);
        }
      }
      const { rendered } = await renderFor(context, row, input);
      const sender = await resolveSender(row.channel, row.category, null);
      if (!sender.ok) {
        throw automationError(
          sender.reason === 'sender_unverified' ? 'SENDER_NOT_VERIFIED' : 'CHANNEL_NOT_CONFIGURED',
          'id',
        );
      }
      const identity = sender.identity;
      const configId = identity.channel_config_id;
      const config = configId
        ? (
            await db
              .select()
              .from(schema.messagingChannelConfig)
              .where(eq(schema.messagingChannelConfig.id, configId))
              .limit(1)
          )[0]
        : (
            await db
              .select()
              .from(schema.messagingChannelConfig)
              .where(
                and(
                  eq(schema.messagingChannelConfig.channel, row.channel),
                  eq(schema.messagingChannelConfig.is_default, true),
                ),
              )
              .limit(1)
          )[0];
      const active = requireActiveProvider(config);
      if (!active.integration_connection_id) throw automationError('CHANNEL_NOT_CONFIGURED');
      const items = [];
      for (const recipient of recipients) {
        const messageId = `test_${randomUUID()}`;
        const result =
          row.channel === 'email'
            ? await deps.providers.invoke(active.integration_connection_id, 'send_email', {
                message_id: messageId,
                from: {
                  email: identity.from_email ?? '',
                  ...(identity.from_name ? { name: identity.from_name } : {}),
                },
                ...(identity.reply_to_email ? { reply_to: identity.reply_to_email } : {}),
                to: [{ email: recipient }],
                subject: `[TEST] ${rendered.subject ?? ''}`.trim(),
                html: rendered.html ?? '',
                text: rendered.text ?? '',
                tags: ['test'],
              })
            : await deps.providers.invoke(active.integration_connection_id, 'send_sms', {
                message_id: messageId,
                from: identity.sms_sender?.startsWith('+')
                  ? { number: identity.sms_sender }
                  : { sender_id: identity.sms_sender ?? '' },
                to: recipient,
                body: `[TEST] ${rendered.text ?? ''}`,
              });
        items.push(
          result.ok
            ? {
                recipient,
                status: 'sent' as const,
                provider_message_id:
                  (result.output as { provider_message_id?: string } | null)?.provider_message_id ??
                  null,
                error: null,
              }
            : {
                recipient,
                status: 'failed' as const,
                provider_message_id: null,
                error: { code: result.error.code, message: result.error.message },
              },
        );
      }
      await audit(context, 'template.test_send', 'execute', null, null, row, {
        recipients: recipients.length,
        sent: items.filter((item) => item.status === 'sent').length,
      });
      return { items };
    }) satisfies OperationHandler<typeof templateTestSend>,

    duplicate: (async (input, context) => {
      const source = await findTemplate(input.id);
      const versions = await versionsById([source.draft_version_id, source.published_version_id]);
      const version =
        (source.draft_version_id ? versions.get(source.draft_version_id) : undefined) ??
        (source.published_version_id ? versions.get(source.published_version_id) : undefined);
      const row = await createTemplate(context, {
        key: input.key,
        name: input.name ?? source.name,
        kind: source.kind,
        channel: source.channel,
        category: source.category,
        editor: source.editor,
        layoutId: source.layout_template_id,
        description: source.description,
        folder: source.folder,
        tags: source.tags,
        defaultLocale: version?.default_locale ?? (await environmentLocales()).fallback,
        contents: version?.contents ?? {},
      });
      await audit(context, 'template.duplicate', 'create', null, row, row, {
        source: source.key,
      });
      return presentDetail(row);
    }) satisfies OperationHandler<typeof templateDuplicate>,

    archive: (async (input, context) => {
      const before = await findTemplate(input.id, { lock: true });
      const archive = input.archived !== false;
      if (archive === (before.archived_at !== null)) return presentDetail(before);
      if (archive) {
        if (before.is_system) throw automationError('TEMPLATE_SYSTEM_PROTECTED', 'id');
        await assertNotInUse(before);
      }
      const [row] = await db
        .update(schema.messageTemplate)
        .set({
          archived_at: archive ? deps.now() : null,
          version: sql`${schema.messageTemplate.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.messageTemplate.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'template.archive', 'update', before, row, row);
      return presentDetail(row);
    }) satisfies OperationHandler<typeof templateArchive>,

    delete: (async (input, context) => {
      const row = await findTemplate(input.id, { lock: true });
      if (row.is_system) throw automationError('TEMPLATE_SYSTEM_PROTECTED', 'id');
      await assertNotInUse(row);
      // Versions cascade; the template's own version pointers go first (FK to its versions).
      await db
        .update(schema.messageTemplate)
        .set({ draft_version_id: null, published_version_id: null })
        .where(eq(schema.messageTemplate.id, row.id));
      await db.delete(schema.messageTemplate).where(eq(schema.messageTemplate.id, row.id));
      await audit(context, 'template.delete', 'delete', row, null, row);
      return { id: encodePublicId('tpl', row.id), deleted: true as const };
    }) satisfies OperationHandler<typeof templateDelete>,

    renderHtmlImport: (async (input) => {
      const { subject, html } = sanitizeImportedHtml(input.html);
      const content = {
        subject: subject ?? '',
        preheader: null,
        body: { type: 'code' as const, html },
        text: null,
      };
      const { lint } = lintContents({
        template: { kind: 'message', channel: 'email', category: 'transactional' },
        defaultLocale: 'import',
        contents: { import: content },
        layoutHtml: null,
        publishedSnippets: await publishedSnippetKeys(),
      });
      const strip = (findings: typeof lint.errors) =>
        findings.map((finding) => ({ ...finding, locale: null }));
      return { content, lint: { errors: strip(lint.errors), warnings: strip(lint.warnings) } };
    }) satisfies OperationHandler<typeof templateRenderHtmlImport>,
  };
}
