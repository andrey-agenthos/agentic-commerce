import type { ApiClientOptions } from '@commerce/api-client';
import { useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { SignInForm } from '../components/sign-in-form';
import { authMessages } from '../messages';

type SignInPageProps = { api: ApiClientOptions; redirectTo: string | undefined };

/** The sign-in screen: the dashboard's tokens on a quiet page, one centred panel (design README §1). */
export function SignInPage({ api, redirectTo }: SignInPageProps) {
  const t = useT();
  const router = useRouter();
  return (
    <main className="bg-panel flex min-h-screen items-center justify-center px-4">
      <section
        aria-labelledby="page-title"
        className="bg-bg border-border flex w-full max-w-sm flex-col gap-5 rounded-lg border p-6"
      >
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <span
              aria-hidden="true"
              className="bg-inverse-bg text-inverse-fg flex size-6 items-center justify-center rounded-md text-xs"
            >
              {t(authMessages.brand).slice(0, 1)}
            </span>
            {t(authMessages.brand)}
          </p>
          <h1 id="page-title" className="mt-3 text-base font-semibold">
            {t(authMessages.title)}
          </h1>
          <p className="text-muted-fg">{t(authMessages.intro)}</p>
        </div>
        <SignInForm
          api={api}
          onSignedIn={() => {
            // Stale answers belong to the signed-out user; start from a clean cache and router.
            void router.invalidate().then(() => router.navigate({ href: redirectTo ?? '/' }));
          }}
        />
      </section>
    </main>
  );
}
