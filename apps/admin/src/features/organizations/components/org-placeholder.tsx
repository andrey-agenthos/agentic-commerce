import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { orgLayoutMessages } from '../layout-messages';
import { OrgSectionTabs, type OrgTab } from './org-section-tabs';

export type { OrgTab } from './org-section-tabs';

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
  return (
    <>
      <PageHeader title={t(title)} />
      {tabs && current ? <OrgSectionTabs tabs={tabs} current={current} orgSlug={orgSlug} /> : null}
      <p className="text-muted-fg p-4 text-sm">{t(orgLayoutMessages.placeholder, { owner })}</p>
    </>
  );
}
