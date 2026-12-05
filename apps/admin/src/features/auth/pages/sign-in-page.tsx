import { useRouter } from '@tanstack/react-router';
import { MessagePage } from '../../../app/components/message-page';
import { useT } from '../../../shared/i18n';
import type { ApiClientOptions } from '@commerce/api-client';
import { SignInForm } from '../components/sign-in-form';
import { authMessages } from '../messages';

type SignInPageProps = { api: ApiClientOptions; redirectTo: string | undefined };

export function SignInPage({ api, redirectTo }: SignInPageProps) {
  const t = useT();
  const router = useRouter();
  return (
    <MessagePage title={t(authMessages.title)}>
      <SignInForm
        api={api}
        onSignedIn={() => {
          // Stale answers belong to the signed-out user; start from a clean cache and router.
          void router.invalidate().then(() => router.navigate({ href: redirectTo ?? '/' }));
        }}
      />
    </MessagePage>
  );
}
