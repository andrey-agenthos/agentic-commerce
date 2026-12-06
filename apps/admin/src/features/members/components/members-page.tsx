import { getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { useOrg } from '../../../shared/org-access';
import { Button, PageHeader, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import type { MembersSearch } from '../lib/search';
import { memberMessages } from '../messages';
import { InvitationsPanel } from './invitations-panel';
import { InviteDialog } from './invite-dialog';
import { MembersPanel } from './members-panel';

const route = getRouteApi('/o/$orgSlug/members/');

/** `/o/{org}/members` (F02 12.11): the Members and Invitations tabs, the tab in the URL. */
export function MembersPage() {
  const t = useT();
  const { orgSlug } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const org = useOrg(orgSlug);
  const [inviting, setInviting] = useState(false);
  const tab = search.tab ?? 'members';

  function update(next: Partial<MembersSearch>) {
    void navigate({
      search: (previous) =>
        Object.fromEntries(
          Object.entries({ ...previous, ...next }).filter(
            ([, value]) => value !== undefined && value !== '',
          ),
        ),
      replace: true,
    });
  }

  return (
    <>
      <PageHeader
        title={t(memberMessages.title)}
        actions={
          org.can('org.members:invite') ? (
            <Button
              variant="primary"
              onClick={() => {
                setInviting(true);
              }}
            >
              {t(memberMessages.invite)}
            </Button>
          ) : null
        }
      >
        <Tabs
          value={tab}
          onValueChange={(value) => {
            update({ tab: value === 'invitations' ? 'invitations' : undefined });
          }}
        >
          <TabsList aria-label={t(memberMessages.tabsLabel)}>
            <TabsTrigger value="members">{t(memberMessages.tabMembers)}</TabsTrigger>
            {org.can('org.members:invite') ? (
              <TabsTrigger value="invitations">{t(memberMessages.tabInvitations)}</TabsTrigger>
            ) : null}
          </TabsList>
        </Tabs>
      </PageHeader>
      {tab === 'invitations' ? (
        <InvitationsPanel org={org} search={search} update={update} />
      ) : (
        <MembersPanel org={org} orgSlug={orgSlug} search={search} update={update} />
      )}
      <InviteDialog org={org} open={inviting} onOpenChange={setInviting} />
    </>
  );
}
