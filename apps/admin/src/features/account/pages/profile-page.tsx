import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { ProfileForm } from '../components/profile/profile-form';
import { useMe } from '../hooks/use-account';
import { accountMessages } from '../messages';

/** Account → Profile (F01 §12.8). A reload after a conflict starts a clean form on the latest version. */
export function ProfilePage() {
  const t = useT();
  const user = useMe();
  const [epoch, setEpoch] = useState(0);
  return (
    <>
      <PageHeader title={t(accountMessages.sections.profile)} />
      <ProfileForm
        key={epoch}
        user={user}
        onReloaded={() => {
          setEpoch(epoch + 1);
        }}
      />
    </>
  );
}
