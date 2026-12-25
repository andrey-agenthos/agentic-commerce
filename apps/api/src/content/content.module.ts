import {
  menuCreate,
  menuDelete,
  menuGet,
  menuItemTranslate,
  menuList,
  menuReplaceTree,
  menuUpdate,
  pageCreate,
  pageDelete,
  pageGet,
  pageList,
  pagePreviewToken,
  pagePublish,
  pageReorder,
  pageRestore,
  pageRotatePreviewSecret,
  pageTranslate,
  pageTypeAssignAttributes,
  pageTypeCreate,
  pageTypeDelete,
  pageTypeGet,
  pageTypeInstallStarter,
  pageTypeList,
  pageTypeReorderAttributes,
  pageTypeUnassignAttributes,
  pageTypeUpdate,
  pageBulkArchive,
  pageBulkDelete,
  pageBulkPublish,
  pageBulkSetChannels,
  pageBulkUnpublish,
  pageUnpublish,
  pageUpdate,
  storefrontPageGet,
  storefrontMenuGet,
  storefrontRedirectLookup,
  storefrontRouteResolve,
  contentRouteDebug,
  seoFixIssues,
  contentDraftPage,
  redirectsFromCsvText,
  storefrontRobotsTxt,
  storefrontSitemapEntries,
  storefrontSitemapIndex,
  urlRedirectBulkCreate,
  urlRedirectBulkDelete,
  urlRedirectBulkDisable,
  urlRedirectBulkEnable,
  urlRedirectCreate,
  urlRedirectDelete,
  urlRedirectGet,
  urlRedirectList,
  urlRedirectExportEdge,
  urlRedirectPurgeUnused,
  urlRedirectTest,
  urlRedirectUpdate,
  storefrontPageList,
  seoAuditExport,
  seoAuditIgnore,
  seoAuditIssues,
  seoAuditRunOp,
  seoAuditRuns,
  seoAuditUnignore,
  seoSettingsGet,
  seoSettingsPreviewTitle,
  seoSettingsUpdate,
  storefrontPageGet as storefrontPageGetOp,
  storefrontPageTypeGet,
  storefrontSeoMeta,
} from '@commerce/contracts';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  Optional,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { z } from 'zod';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers, type OperationContext } from '../gateway/handlers.js';
import { SERVER_MESSAGES } from '../i18n/i18n.module.js';
import type { ServerMessages } from '../i18n/server-messages.js';
import { OperationStorefrontReads } from '../layouts/storefront-reads.js';
import { menuHandlers } from './menu.handlers.js';
import { pagePreviewHandlers, previewedPage } from './page-preview.js';
import { pageHandlers } from './page.handlers.js';
import { findPage } from './pages.js';
import { AttributeReader } from './page-type-attributes.js';
import { pageTypeHandlers } from './page-type.handlers.js';
import {
  resolveContentDependencies,
  type ContentDependencies,
  type ContentModuleOptions,
} from './ports.js';
import { storefrontMenuHandlers } from './storefront-menus.js';
import { redirectHandlers } from './redirect.handlers.js';
import { redirectExportHandler } from './redirect-export.js';
import { seoMetaHandlers } from './seo-meta.js';
import { seoAuditHandlers } from './seo-audit.js';
import { SEO_AUDIT_JOB, seoAuditTick } from './seo-audit-job.js';
import { seoFixHandlers } from './seo-fix.js';
import { seoSettingsHandlers } from './seo-settings.js';
import { sitemapHandlers } from './sitemaps.js';
import { englishStarterTexts, installStarterHandler } from './starters.js';
import { pageRenderer } from './page-render.js';
import { storefrontPageHandlers } from './storefront.js';
import { storefrontRedirectHandlers } from './storefront-redirects.js';

const CONTENT_DEPENDENCIES = Symbol('CONTENT_DEPENDENCIES');
const CONTENT_JOBS = Symbol('CONTENT_JOBS');

/** `jobsConnection`: Redis for the nightly SEO audit; without it the job does not run. */
export type ContentModuleConfig = ContentModuleOptions & { jobsConnection?: Redis | undefined };

/**
 * Binds the F21 page type, page, menu and redirect operations and their Storefront reads (F21.3,
 * F21.5, F21.7), sitemaps and robots.txt (F21.9), SEO settings and meta (F21.4, F21.8).
 */
@Module({})
export class ContentModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(ContentModule.name);
  #audits: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CONTENT_DEPENDENCIES) private readonly deps: ContentDependencies,
    @Inject(CONTENT_JOBS) private readonly jobs: Redis | null,
    @Optional() @Inject(SERVER_MESSAGES) private readonly messages?: ServerMessages,
  ) {}

  static forRoot({ jobsConnection, ...options }: ContentModuleConfig = {}): DynamicModule {
    const deps = resolveContentDependencies(options);
    return {
      module: ContentModule,
      providers: [
        { provide: CONTENT_DEPENDENCIES, useValue: deps },
        { provide: CONTENT_JOBS, useValue: jobsConnection ?? null },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onApplicationBootstrap(): void {
    if (!this.jobs) return;
    this.#audits = startJobProcessor(SEO_AUDIT_JOB, () => this.auditDue(), {
      connection: this.jobs,
      onError: (error) => {
        this.#logError(error);
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#audits?.stop();
  }

  readonly #logError = (error: unknown) => {
    this.#log.error(error instanceof Error ? error.stack : String(error));
  };

  /** F21.10: one tick of the nightly SEO audit (also called by tests). */
  auditDue(now?: () => Date): Promise<number> {
    return seoAuditTick(this.#audit().scheduled, {
      onError: this.#logError,
      ...(now === undefined ? {} : { now }),
    });
  }

  readonly #redirects = () =>
    storefrontRedirectHandlers(
      this.deps,
      new OperationStorefrontReads(this.handlers),
      this.handlers,
    );
  readonly #audit = () => seoAuditHandlers(this.deps, this.handlers, this.#redirects().debugRoute);

  onModuleInit(): void {
    const types = pageTypeHandlers(this.deps, this.handlers);
    this.handlers.implement(pageTypeCreate, types.create);
    this.handlers.implement(pageTypeUpdate, types.update);
    this.handlers.implement(pageTypeGet, types.get);
    this.handlers.implement(pageTypeList, types.list);
    this.handlers.implement(pageTypeDelete, types.delete);
    this.handlers.implement(pageTypeAssignAttributes, types.assignAttributes);
    this.handlers.implement(pageTypeUnassignAttributes, types.unassignAttributes);
    this.handlers.implement(pageTypeReorderAttributes, types.reorderAttributes);
    const messages = this.messages;
    this.handlers.implement(
      pageTypeInstallStarter,
      installStarterHandler({
        reader: new AttributeReader(this.handlers),
        handlers: this.handlers,
        texts: messages
          ? {
              render: (message, acceptLanguage) =>
                messages
                  .negotiate(acceptLanguage)
                  .then((language) =>
                    messages.renderPlain(message.key, {}, { language }, message.source),
                  ),
            }
          : englishStarterTexts,
        createType: (input, context) => types.create(pageTypeCreate.input.parse(input), context),
      }),
    );
    const pages = pageHandlers(this.deps);
    this.handlers.implement(pageCreate, pages.create);
    this.handlers.implement(contentDraftPage, pages.draft);
    this.handlers.implement(pageUpdate, pages.update);
    this.handlers.implement(pageGet, pages.get);
    this.handlers.implement(pageList, pages.list);
    this.handlers.implement(pagePublish, pages.publish);
    this.handlers.implement(pageUnpublish, pages.unpublish);
    this.handlers.implement(pageBulkPublish, pages.bulkPublish);
    this.handlers.implement(pageBulkUnpublish, pages.bulkUnpublish);
    this.handlers.implement(pageBulkArchive, pages.bulkArchive);
    this.handlers.implement(pageBulkSetChannels, pages.bulkSetChannels);
    this.handlers.implement(pageBulkDelete, pages.bulkDelete);
    this.handlers.implement(pageReorder, pages.reorder);
    this.handlers.implement(pageDelete, pages.delete);
    this.handlers.implement(pageRestore, pages.restore);
    this.handlers.implement(pageTranslate, pages.translate);
    const previews = pagePreviewHandlers(this.deps, this.handlers);
    this.handlers.implement(pagePreviewToken, previews.previewToken);
    this.handlers.implement(pageRotatePreviewSecret, previews.rotateSecret);
    const storefront = storefrontPageHandlers(
      this.deps.attributes,
      (environmentId, channelId, token) =>
        previewedPage(this.deps, environmentId, channelId, token),
      pageRenderer(this.handlers, new OperationStorefrontReads(this.handlers)),
    );
    this.handlers.implement(storefrontPageGet, storefront.get);
    this.handlers.implement(storefrontPageList, storefront.list);
    this.handlers.implement(storefrontPageTypeGet, storefront.type);
    const menus = menuHandlers(this.deps);
    this.handlers.implement(menuCreate, menus.create);
    this.handlers.implement(menuUpdate, menus.update);
    this.handlers.implement(menuGet, menus.get);
    this.handlers.implement(menuList, menus.list);
    this.handlers.implement(menuDelete, menus.delete);
    this.handlers.implement(menuReplaceTree, menus.replaceTree);
    this.handlers.implement(menuItemTranslate, menus.translate);
    const storefrontMenus = storefrontMenuHandlers(
      new OperationStorefrontReads(this.handlers),
      this.handlers,
    );
    this.handlers.implement(storefrontMenuGet, storefrontMenus.get);
    const redirects = redirectHandlers(this.deps, this.handlers);
    this.handlers.implement(urlRedirectCreate, redirects.create);
    this.handlers.implement(urlRedirectUpdate, redirects.update);
    this.handlers.implement(urlRedirectGet, redirects.get);
    this.handlers.implement(urlRedirectList, redirects.list);
    this.handlers.implement(urlRedirectDelete, redirects.delete);
    this.handlers.implement(urlRedirectTest, redirects.test);
    this.handlers.implement(urlRedirectBulkCreate, redirects.bulkCreate);
    this.handlers.implement(redirectsFromCsvText, redirects.fromCsv);
    this.handlers.implement(urlRedirectBulkDelete, redirects.bulkDelete);
    this.handlers.implement(urlRedirectPurgeUnused, redirects.purgeUnused);
    this.handlers.implement(urlRedirectBulkEnable, redirects.bulkEnable);
    this.handlers.implement(urlRedirectBulkDisable, redirects.bulkDisable);
    const storefrontRedirects = this.#redirects();
    this.handlers.implement(
      urlRedirectExportEdge,
      redirectExportHandler(this.handlers, new OperationStorefrontReads(this.handlers)),
    );
    this.handlers.implement(storefrontRedirectLookup, storefrontRedirects.lookup);
    this.handlers.implement(storefrontRouteResolve, storefrontRedirects.route);
    const sitemaps = sitemapHandlers(this.handlers, this.deps.productStock);
    this.handlers.implement(storefrontSitemapIndex, sitemaps.index);
    this.handlers.implement(storefrontSitemapEntries, sitemaps.entries);
    this.handlers.implement(storefrontRobotsTxt, sitemaps.robots);
    const seo = seoSettingsHandlers(this.deps);
    this.handlers.implement(seoSettingsGet, seo.get);
    this.handlers.implement(seoSettingsUpdate, seo.update);
    const audit = this.#audit();
    this.handlers.implement(seoAuditRunOp, audit.run);
    this.handlers.implement(seoAuditRuns, audit.runs);
    this.handlers.implement(seoAuditIssues, audit.issues);
    this.handlers.implement(seoAuditExport, audit.export);
    this.handlers.implement(seoAuditIgnore, audit.ignore);
    this.handlers.implement(seoAuditUnignore, audit.unignore);
    const fixes = seoFixHandlers(this.handlers, storefrontRedirects.debugRoute);
    this.handlers.implement(contentRouteDebug, fixes.routeDebug);
    this.handlers.implement(seoFixIssues, fixes.fixIssues);
    // The dashboard previews a page by its id, whatever its status.
    const anyPage = storefrontPageHandlers(this.deps.attributes, (environmentId, _, id) =>
      findPage(environmentId, id),
    );
    const read =
      (get: typeof storefront.get) =>
      (input: z.input<typeof storefrontPageGetOp.input>, context: OperationContext) =>
        get(storefrontPageGetOp.input.parse(input), {
          ...context,
          operation: storefrontPageGetOp.name,
          response: { append: () => undefined },
        });
    const meta = seoMetaHandlers({
      handlers: this.handlers,
      reads: new OperationStorefrontReads(this.handlers),
      page: read(storefront.get),
      anyPage: (input, context) =>
        read(anyPage.get)({ ...input, preview_token: input.id }, context),
    });
    this.handlers.implement(storefrontSeoMeta, meta.meta);
    this.handlers.implement(seoSettingsPreviewTitle, meta.previewTitle);
  }
}
