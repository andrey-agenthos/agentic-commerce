import type { Navigation } from '@commerce/contracts';
import { useLocation, useRouter } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  PageHeaderSlots,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import type { StoreLocation } from '../../dashboard';
import { navItemLabel } from '../lib/nav-label';
import { navItemHref } from '../lib/nav-links';
import { relatedPages, type RelatedPages } from '../lib/related-pages';
import { navUiMessages } from '../messages';

type Props = { navigation: Navigation; location: StoreLocation };

/**
 * Puts the pages that have no sidebar link of their own into the page header (F25 12.2): tabs next
 * to the title for Discounts and Inventory, a *More* menu for Products and Campaigns.
 */
export function RelatedPagesProvider({
  navigation,
  location,
  children,
}: Props & { children: ReactNode }) {
  const { pathname } = useLocation();
  const related = relatedPages(navigation, location, pathname);
  return (
    <PageHeaderSlots
      value={{
        start:
          related?.kind === 'tabs' ? <RelatedTabs related={related} location={location} /> : null,
        actions:
          related?.kind === 'menu' ? <RelatedMenu related={related} location={location} /> : null,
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

function RelatedMenu({ related, location }: RelatedProps) {
  const t = useT();
  const router = useRouter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost">
          {t(navUiMessages.more)}
          <ChevronDown aria-hidden="true" className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {related.pages
          .filter((page) => page.key !== related.activeKey)
          .map((page) => (
            <DropdownMenuItem
              key={page.key}
              onSelect={() => {
                void router.navigate({ href: navItemHref(location, page) });
              }}
            >
              {navItemLabel(page, t)}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
