import { useRouter } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader, cn } from '../../../shared/ui';
import { orgLayoutMessages } from '../layout-messages';

export type OrgTab = { label: MessageDescriptor; path: string };

type OrgPlaceholderProps = {
  title: MessageDescriptor;
  /** The slice that builds the content, named for the reader. */
  owner: string;
  orgSlug: string;
  /** Sibling pages of one section (security, billing). */
  tabs?: readonly OrgTab[];
  current?: string;
};

/**
 * A page of the organization IA whose content a later slice builds (F01–F04): its route, title,
 * section tabs and permission frame exist, so the whole IA is reachable (F25.3).
 */
export function OrgPlaceholder({ title, owner, orgSlug, tabs, current }: OrgPlaceholderProps) {
  const t = useT();
  const router = useRouter();
  return (
    <>
      <PageHeader title={t(title)} />
      {tabs ? (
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
      ) : null}
      <p className="text-muted-fg p-4 text-sm">{t(orgLayoutMessages.placeholder, { owner })}</p>
    </>
  );
}
