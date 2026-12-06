import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { ActivityCard } from '../components/security/activity-card';
import { PasswordCard } from '../components/security/password-card';
import { RecoveryCodesCard } from '../components/security/recovery-codes';
import { TwoStepCard } from '../components/security/two-step-card';
import { useMe } from '../hooks/use-account';
import { accountMessages } from '../messages';

/** Account → Security (F01 §12.8): password, two-step verification, recovery codes, activity. */
export function SecurityPage() {
  const t = useT();
  const user = useMe();
  return (
    <>
      <PageHeader title={t(accountMessages.sections.security)} />
      <div className="flex max-w-3xl flex-col gap-4 p-4">
        <PasswordCard user={user} />
        <TwoStepCard user={user} />
        <RecoveryCodesCard user={user} />
        <ActivityCard />
      </div>
    </>
  );
}
