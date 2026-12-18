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
  pagePublish,
  pageRestore,
  pageTranslate,
  pageTypeCreate,
  pageTypeDelete,
  pageTypeGet,
  pageTypeList,
  pageTypeUpdate,
  pageUnpublish,
  pageUpdate,
  storefrontPageGet,
  storefrontMenuGet,
  storefrontRedirectLookup,
  storefrontRobotsTxt,
  storefrontSitemapEntries,
  storefrontSitemapIndex,
  urlRedirectCreate,
  urlRedirectDelete,
  urlRedirectGet,
  urlRedirectList,
  urlRedirectTest,
  urlRedirectUpdate,
  storefrontPageList,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { OperationStorefrontReads } from '../layouts/storefront-reads.js';
import { menuHandlers } from './menu.handlers.js';
import { pageHandlers } from './page.handlers.js';
import { pageTypeHandlers } from './page-type.handlers.js';
import {
  resolveContentDependencies,
  type ContentDependencies,
  type ContentModuleOptions,
} from './ports.js';
import { storefrontMenuHandlers } from './storefront-menus.js';
import { redirectHandlers } from './redirect.handlers.js';
import { sitemapHandlers } from './sitemaps.js';
import { storefrontPageHandlers } from './storefront.js';
import { storefrontRedirectHandlers } from './storefront-redirects.js';

const CONTENT_DEPENDENCIES = Symbol('CONTENT_DEPENDENCIES');

/**
 * Binds the F21 page type, page, menu and redirect operations and their Storefront reads (F21.3,
 * F21.5, F21.7), sitemaps and robots.txt (F21.9).
 */
@Module({})
export class ContentModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CONTENT_DEPENDENCIES) private readonly deps: ContentDependencies,
  ) {}

  static forRoot(options: ContentModuleOptions = {}): DynamicModule {
    const deps = resolveContentDependencies(options);
    return {
      module: ContentModule,
      providers: [
        { provide: CONTENT_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const types = pageTypeHandlers(this.deps);
    this.handlers.implement(pageTypeCreate, types.create);
    this.handlers.implement(pageTypeUpdate, types.update);
    this.handlers.implement(pageTypeGet, types.get);
    this.handlers.implement(pageTypeList, types.list);
    this.handlers.implement(pageTypeDelete, types.delete);
    const pages = pageHandlers(this.deps);
    this.handlers.implement(pageCreate, pages.create);
    this.handlers.implement(pageUpdate, pages.update);
    this.handlers.implement(pageGet, pages.get);
    this.handlers.implement(pageList, pages.list);
    this.handlers.implement(pagePublish, pages.publish);
    this.handlers.implement(pageUnpublish, pages.unpublish);
    this.handlers.implement(pageDelete, pages.delete);
    this.handlers.implement(pageRestore, pages.restore);
    this.handlers.implement(pageTranslate, pages.translate);
    const storefront = storefrontPageHandlers();
    this.handlers.implement(storefrontPageGet, storefront.get);
    this.handlers.implement(storefrontPageList, storefront.list);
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
    const storefrontRedirects = storefrontRedirectHandlers(
      this.deps,
      new OperationStorefrontReads(this.handlers),
      this.handlers,
    );
    this.handlers.implement(storefrontRedirectLookup, storefrontRedirects.lookup);
    const sitemaps = sitemapHandlers(this.handlers);
    this.handlers.implement(storefrontSitemapIndex, sitemaps.index);
    this.handlers.implement(storefrontSitemapEntries, sitemaps.entries);
    this.handlers.implement(storefrontRobotsTxt, sitemaps.robots);
  }
}
