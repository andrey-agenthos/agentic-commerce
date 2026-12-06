import type { ReactNode } from 'react';

/** The centred card of the pages outside the organization shell (F02 12.18, 12.19), like sign-in. */
export function PublicCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="bg-panel flex min-h-screen items-center justify-center px-4">
      <section
        aria-labelledby="public-title"
        className="bg-bg border-border flex w-full max-w-md flex-col gap-4 rounded-lg border p-6"
      >
        <h1 id="public-title" className="text-base font-semibold">
          {title}
        </h1>
        {children}
      </section>
    </main>
  );
}
