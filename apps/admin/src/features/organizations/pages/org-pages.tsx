import { getRouteApi } from '@tanstack/react-router';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { useOrg } from '../../../shared/org-access';
import { PageHeader } from '../../../shared/ui';
import { OrgSectionTabs } from '../components/org-section-tabs';
import { OrgPlaceholder, type OrgTab } from '../components/org-placeholder';
import { OwnershipTransferCard, SecurityPolicyForm, securityMessages } from '../../security';
import { orgLayoutMessages } from '../layout-messages';

const orgRoute = getRouteApi('/o/$orgSlug');

const SECURITY_TABS: readonly OrgTab[] = [
  { label: orgLayoutMessages.pages.ssoDomains, path: '/security/sso' },
  { label: orgLayoutMessages.pages.policies, path: '/security/policies' },
];
const BILLING_TABS: readonly OrgTab[] = [
  { label: orgLayoutMessages.pages.plan, path: '/billing' },
  { label: orgLayoutMessages.pages.usage, path: '/billing/usage' },
  { label: orgLayoutMessages.pages.invoices, path: '/billing/invoices' },
  { label: orgLayoutMessages.pages.payment, path: '/billing/payment' },
];

type SectionTabs = { tabs: readonly OrgTab[]; current: string };

function OrgPage({
  title,
  owner,
  section,
}: {
  title: MessageDescriptor;
  owner: string;
  section?: SectionTabs;
}) {
  const { orgSlug } = orgRoute.useParams();
  return (
    <OrgPlaceholder
      title={title}
      owner={owner}
      orgSlug={orgSlug}
      {...(section ? { tabs: section.tabs, current: section.current } : {})}
    />
  );
}

const pages = orgLayoutMessages.pages;

// Content owners: F01 sign-in and security, F02 organizations and members, F03 billing, F04 API keys.
export function StoreNewPage() {
  return <OrgPage title={pages.storeNew} owner="F02" />;
}
export function SsoPage() {
  return (
    <OrgPage
      title={pages.ssoDomains}
      owner="F01"
      section={{ tabs: SECURITY_TABS, current: '/security/sso' }}
    />
  );
}
/** Security > Policies (F02.9): the section tabs and the policy form. */
export function PoliciesPage() {
  const t = useT();
  const { orgSlug } = orgRoute.useParams();
  const org = useOrg(orgSlug);
  return (
    <>
      <PageHeader title={t(pages.policies)} />
      <OrgSectionTabs tabs={SECURITY_TABS} current="/security/policies" orgSlug={orgSlug} />
      <SecurityPolicyForm key={org.organization.version} org={org} />
    </>
  );
}
export function BillingPlanPage() {
  return (
    <OrgPage title={pages.plan} owner="F03" section={{ tabs: BILLING_TABS, current: '/billing' }} />
  );
}
export function BillingUsagePage() {
  return (
    <OrgPage
      title={pages.usage}
      owner="F03"
      section={{ tabs: BILLING_TABS, current: '/billing/usage' }}
    />
  );
}
export function BillingInvoicesPage() {
  return (
    <OrgPage
      title={pages.invoices}
      owner="F03"
      section={{ tabs: BILLING_TABS, current: '/billing/invoices' }}
    />
  );
}
export function BillingPaymentPage() {
  return (
    <OrgPage
      title={pages.payment}
      owner="F03"
      section={{ tabs: BILLING_TABS, current: '/billing/payment' }}
    />
  );
}
export function ApiKeysPage() {
  return <OrgPage title={pages.apiKeys} owner="F04" />;
}
/** Organization settings: the general fields come with F02.2; the danger zone holds the ownership transfer (F02.9). */
export function OrgSettingsPage() {
  const t = useT();
  const { orgSlug } = orgRoute.useParams();
  const org = useOrg(orgSlug);
  return (
    <>
      <OrgPlaceholder title={pages.settings} owner="F02" orgSlug={orgSlug} />
      {org.can('org.ownership:transfer') ? (
        <section aria-labelledby="danger-zone" className="flex max-w-2xl flex-col gap-3 p-4">
          <h2 id="danger-zone" className="text-bad-fg text-sm font-semibold">
            {t(securityMessages.dangerTitle)}
          </h2>
          <OwnershipTransferCard org={org} />
        </section>
      ) : null}
    </>
  );
}
