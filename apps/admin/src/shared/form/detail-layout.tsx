import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { formMessages } from './messages';

export type Crumb = { label: string; href?: string };

type DetailHeaderProps = {
  breadcrumbs: readonly Crumb[];
  title: string;
  /** Status pills next to the title. */
  pills?: ReactNode;
  /** The prefixed public ID (BR-F25-54). */
  id: string;
  externalReference?: string | null;
  /** Primary and secondary action buttons. */
  actions?: ReactNode;
  /** Opens the history drawer (also the `H` key, handled by the page). */
  onHistory?: () => void;
  onOpen: (href: string) => void;
  /** Banner for an archived entity, with its Restore action. */
  archivedAction?: ReactNode;
};

/** Breadcrumbs, title, pills, ID with copy button, external reference, actions, History (12.8). */
export function DetailHeader({
  breadcrumbs,
  title,
  pills,
  id,
  externalReference,
  actions,
  onHistory,
  onOpen,
  archivedAction,
}: DetailHeaderProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <header className="flex flex-col gap-2">
      <nav aria-label={t(formMessages.breadcrumbs)}>
        <ol className="text-muted-fg flex gap-1 text-sm">
          {breadcrumbs.map((crumb, index) => (
            <li
              key={crumb.label}
              aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
            >
              {crumb.href ? (
                <a
                  href={crumb.href}
                  className="hover:underline"
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                    event.preventDefault();
                    onOpen(crumb.href ?? '');
                  }}
                >
                  {crumb.label}
                </a>
              ) : (
                crumb.label
              )}
            </li>
          ))}
        </ol>
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{title}</h1>
        {pills}
        <button
          type="button"
          className="text-muted-fg font-mono text-xs underline"
          aria-label={t(formMessages.copyId, { id })}
          onClick={() => {
            void navigator.clipboard.writeText(id).then(() => {
              setCopied(true);
            });
          }}
        >
          {id}
        </button>
        {copied ? (
          <span role="status" className="text-ok-fg text-xs">
            {t(formMessages.copyId, { id })}
          </span>
        ) : null}
        {externalReference ? (
          <span className="text-muted-fg text-xs">
            {t(formMessages.externalReference, { reference: externalReference })}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {onHistory ? (
            <button
              type="button"
              className="border-border rounded border px-3 py-1.5 text-sm"
              onClick={onHistory}
            >
              {t(formMessages.history)}
            </button>
          ) : null}
          {actions}
        </span>
      </div>
      {archivedAction ? (
        <p
          role="status"
          className="bg-warn-bg text-warn-fg flex items-center gap-3 rounded px-3 py-2 text-sm"
        >
          {t(formMessages.deletedBanner)}
          {archivedAction}
        </p>
      ) : null}
    </header>
  );
}

type DetailLayoutProps = { header: ReactNode; main: ReactNode; rail?: ReactNode };

/** Main column (about two thirds) and right rail (about one third) under the header (12.8). */
export function DetailLayout({ header, main, rail }: DetailLayoutProps) {
  return (
    // A page header given here is inset, so it shows the page behind it and not a strip of its own.
    <div className="flex flex-col gap-4 p-6 [&>header]:bg-transparent">
      {header}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">{main}</div>
        {rail ? <aside className="flex flex-col gap-4">{rail}</aside> : null}
      </div>
    </div>
  );
}
