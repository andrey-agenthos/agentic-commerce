import { useRouter } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { cn } from '../../../shared/ui';
import { orgLayoutMessages } from '../layout-messages';

export type OrgTab = { label: MessageDescriptor; path: string };

type OrgSectionTabsProps = { tabs: readonly OrgTab[]; current: string; orgSlug: string };

/** Sibling pages of one section (security, billing) as links under the page header. */
export function OrgSectionTabs({ tabs, current, orgSlug }: OrgSectionTabsProps) {
  const t = useT();
  const router = useRouter();
  return (
    <nav
      aria-label={t(orgLayoutMessages.tabsLabel)}
      className="border-border flex gap-1 border-b px-4 py-1.5"
    >
      {tabs.map((tab) => (
        <a
          key={tab.path}
          href={`/o/${orgSlug}${tab.path}`}
          onClick={(event) => {
            if (event.defaultPrevented || event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void router.navigate({ href: `/o/${orgSlug}${tab.path}` });
          }}
          aria-current={tab.path === current ? 'page' : undefined}
          className={cn(
            'text-muted-fg hover:text-fg rounded-md px-2.5 py-1 text-sm',
            tab.path === current && 'bg-subtle text-fg font-medium',
          )}
        >
          {t(tab.label)}
        </a>
      ))}
    </nav>
  );
}
