import type { ReactNode } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { authMessages } from '../messages';

/** The centred panel of the auth screens (F01 §12.1). */
export function AuthCard({ title, children }: { title: MessageDescriptor; children: ReactNode }) {
  const t = useT();
  return (
    <main className="bg-panel flex min-h-screen items-center justify-center px-4">
      <section
        aria-labelledby="page-title"
        className="bg-bg border-border flex w-full max-w-sm flex-col gap-5 rounded-lg border p-6"
      >
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold">{t(authMessages.brand)}</p>
          <h1 id="page-title" className="mt-3 text-base font-semibold">
            {t(title)}
          </h1>
        </div>
        {children}
      </section>
    </main>
  );
}
