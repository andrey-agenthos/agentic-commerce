import {
  ApiError,
  renderErrorMessages,
  storefrontMessagesGet,
  uiI18nBootstrap,
  uiI18nLocales,
  uiI18nRender,
  type ErrorBody,
} from '@commerce/contracts';
import { currentScope, runInScope } from '@commerce/db';
import { RenderError } from '@commerce/messages/runtime';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import type { ErrorLocalizer } from '../gateway/errors.js';
import { ERROR_LOCALIZER } from '../gateway/tokens.js';
import { CatalogService } from './catalog-service.js';
import { MemoryCatalogStorage, type CatalogStorage } from './catalog-storage.js';
import { lookupLocale, parseAcceptLanguage } from './negotiation.js';
import { ServerMessages } from './server-messages.js';

export type I18nModuleOptions = {
  /** Where compiled catalogs are read from and, in tests, written. Defaults to memory. */
  storage?: CatalogStorage;
  /** The platform version whose published catalogs are served. Without it, English sources only. */
  version?: string | (() => string | undefined);
};

export const SERVER_MESSAGES = Symbol('SERVER_MESSAGES');

/** Binds the UI localization operations (`ui_i18n.locales`, `ui_i18n.render`) and the error localizer (F26.4). */
@Module({})
export class I18nModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CatalogService) private readonly catalogs: CatalogService,
    @Inject(SERVER_MESSAGES) private readonly messages: ServerMessages,
  ) {}

  static forRoot(options: I18nModuleOptions = {}): DynamicModule {
    const storage = options.storage ?? new MemoryCatalogStorage();
    const catalogs = new CatalogService(storage);
    const messages = new ServerMessages({
      storage,
      ...(options.version === undefined ? {} : { version: options.version }),
      // `ui_locale` is global: read in the scope of the request, or in an own one outside of it (the
      // error filter).
      usableLocales: async () => {
        const read = async () =>
          (await catalogs.usableLocales('api_messages')).map((locale) => locale.code);
        return currentScope() ? read() : runInScope({ kind: 'platform' }, read);
      },
    });
    const localizer: ErrorLocalizer = {
      localize: (body: ErrorBody, header: string | undefined) =>
        messages.localizeError(body, header),
    };
    return {
      module: I18nModule,
      global: true,
      providers: [
        { provide: CatalogService, useValue: catalogs },
        { provide: SERVER_MESSAGES, useValue: messages },
        { provide: ERROR_LOCALIZER, useValue: localizer },
      ],
      exports: [SERVER_MESSAGES, ERROR_LOCALIZER],
    };
  }

  onModuleInit(): void {
    this.handlers.implement(uiI18nLocales, async (input) => {
      const rows = await this.catalogs.usableLocales(input.surface);
      return {
        items: rows.map((row) => ({
          code: row.code,
          native_name: row.native_name,
          english_name: row.english_name,
          direction: row.direction,
          // Only beta and ga locales are offered (usableLocales).
          status: row.status as 'beta' | 'ga',
          is_beta: row.status === 'beta',
          completeness_dashboard: row.completeness['_dashboard'] ?? 0,
          is_pseudo: row.is_pseudo,
        })),
      };
    });

    this.handlers.implement(uiI18nBootstrap, async (input, context) => {
      const rows = await this.catalogs.usableLocales('dashboard');
      const codes = rows.map((row) => row.code);
      if (input.locale !== undefined && !codes.includes(input.locale)) {
        throw new ApiError({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
      }
      // F26.5 puts the user's and the organization's language in front of this (§8.1).
      const language =
        input.locale ??
        lookupLocale(parseAcceptLanguage(context.request.acceptLanguage), codes) ??
        'en';
      const location = await this.messages.catalogLocation(language);
      return {
        ui_language: language,
        formatting_locale: language,
        timezone: null,
        numbering_system: null,
        direction: rows.find((row) => row.code === language)?.direction ?? 'ltr',
        platform_version: location?.version ?? null,
        manifest_url: location?.manifestUrl ?? null,
        overrides: null,
        fallback_chain: [...(location?.fallbackChain ?? [])],
      };
    });

    // F26 §9.2 (F26.8 part): storefront and hosted checkout texts for client-side rendering.
    // Environment overrides (§12.5) are not built yet: the catalog texts are served as published.
    this.handlers.implement(storefrontMessagesGet, async (input) => {
      const rows = await this.catalogs.usableLocales('storefront_messages');
      const codes = rows.map((row) => row.code);
      const language = lookupLocale(parseAcceptLanguage(input.locale), codes) ?? 'en';
      const row = rows.find((candidate) => candidate.code === language);
      const all = await this.messages.namespaceMessages(language, input.namespace);
      const messages: Record<string, string> = {};
      for (const key of input.keys ?? Object.keys(all)) {
        const text = all[key];
        if (text !== undefined) messages[key] = text;
      }
      return {
        locale_resolved: language,
        namespace: input.namespace,
        messages,
        plural_rules: {
          cardinal: row?.plural_categories ?? ['one', 'other'],
          ordinal: row?.ordinal_categories ?? ['one', 'two', 'few', 'other'],
        },
      };
    });

    this.handlers.implement(uiI18nRender, async (input, context) => {
      const usable = await this.messages.usable();
      if (input.locale !== undefined && !usable.includes(input.locale)) {
        throw new ApiError({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
      }
      const language =
        input.locale ?? (await this.messages.negotiate(context.request.acceptLanguage));
      try {
        const text = await this.messages.render(
          { message_key: input.message_key, params: input.params },
          { language },
        );
        if (text === undefined) throw unknownKey();
        return { text, locale: language };
      } catch (error) {
        if (error instanceof RenderError) {
          throw error.code === 'MESSAGE_KEY_UNKNOWN' ? unknownKey() : mismatch(error);
        }
        throw error;
      }
    });
  }
}

const unknownKey = () =>
  new ApiError(
    {
      code: 'MESSAGE_KEY_UNKNOWN',
      field: 'message_key',
      message: renderErrorMessages.MESSAGE_KEY_UNKNOWN.source,
    },
    { status: 404 },
  );

const mismatch = (error: RenderError) =>
  new ApiError(
    {
      code: 'PLACEHOLDER_MISMATCH',
      field: 'params',
      message: renderErrorMessages.PLACEHOLDER_MISMATCH.source,
      details: { reason: error.code },
    },
    { status: 422 },
  );
