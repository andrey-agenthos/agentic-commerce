import type { Navigation } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { PageHeaderSlots, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import type { StoreLocation } from '../../dashboard';
import { navItemLabel } from '../lib/nav-label';
import { navItemHref, settingsTrail } from '../lib/nav-links';
import { relatedPages, type RelatedPages } from '../lib/related-pages';
import { navUiMessages } from '../messages';

type Props = { navigation: Navigation; location: StoreLocation };

/**
 * Puts the pages that have no sidebar link of their own into the page header as tabs next to the
 * title (F25 12.2). Pages under Settings get the way back up as breadcrumbs.
 */
export function RelatedPagesProvider({
  navigation,
  location,
  children,
}: Props & { children: ReactNode }) {
  const t = useT();
  const { pathname, searchStr } = useLocation();
  const related = relatedPages(navigation, location, pathname, searchStr);
  const settings = navigation.sections.find((section) => section.key === 'settings')?.items ?? [];
  return (
    <PageHeaderSlots
      value={{
        crumbs: settingsTrail(settings, location, pathname, related?.area.key).map((item) => ({
          label: navItemLabel(item, t),
          href: navItemHref(location, item),
        })),
        tabs: related ? <RelatedTabs related={related} location={location} /> : null,
      }}
    >
      {children}
    </PageHeaderSlots>
  );
}

type RelatedProps = { related: RelatedPages; location: StoreLocation };

function RelatedTabs({ related, location }: RelatedProps) {
  const t = useT();
  const router = useRouter();
  return (
    <Tabs
      value={related.activeKey}
      onValueChange={(key) => {
        const page = related.pages.find((item) => item.key === key);
        if (page) void router.navigate({ href: navItemHref(location, page) });
      }}
    >
      <TabsList aria-label={t(navUiMessages.related)}>
        {related.pages.map((page) => (
          <TabsTrigger key={page.key} value={page.key}>
            {navItemLabel(page, t)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
