import { getRouteApi } from '@tanstack/react-router';
import type { MessageDescriptor } from '../../../shared/i18n';
import { OrgPlaceholder, type OrgTab } from '../components/org-placeholder';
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
export function MembersPage() {
  return <OrgPage title={pages.members} owner="F02" />;
}
export function MemberDetailPage() {
  return <OrgPage title={pages.memberDetail} owner="F02" />;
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
export function PoliciesPage() {
  return (
    <OrgPage
      title={pages.policies}
      owner="F01"
      section={{ tabs: SECURITY_TABS, current: '/security/policies' }}
    />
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
export function AuditLogPage() {
  return <OrgPage title={pages.auditLog} owner="F02" />;
}
export function OrgSettingsPage() {
  return <OrgPage title={pages.settings} owner="F02" />;
}
