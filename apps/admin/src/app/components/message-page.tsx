import type { ReactNode } from 'react';

type MessagePageProps = { title: string; children?: ReactNode; actions?: ReactNode };

/** The frame of every system page: a heading, a sentence, and the way out. */
export function MessagePage({ title, children, actions }: MessagePageProps) {
  return (
    <section
      className="mx-auto flex max-w-lg flex-col gap-3 px-4 py-16"
      aria-labelledby="page-title"
    >
      <h1 id="page-title" className="text-xl font-semibold">
        {title}
      </h1>
      <div className="text-muted-fg flex flex-col gap-2">{children}</div>
      {actions ? <div className="mt-2 flex gap-2">{actions}</div> : null}
    </section>
  );
}

type ActionButtonProps = { onClick: () => void; children: ReactNode };

export function ActionButton({ onClick, children }: ActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="border-border-strong bg-subtle rounded-md border px-3 py-1.5 text-sm font-medium"
    >
      {children}
    </button>
  );
}
