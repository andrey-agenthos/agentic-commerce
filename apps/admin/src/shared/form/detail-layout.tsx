import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Button, usePageCrumbs } from '../ui';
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
  // The shell knows the pages above (Settings); the page may name some of them too.
  const trail: readonly Crumb[] = usePageCrumbs().filter(
    (above) => !breadcrumbs.some((crumb) => crumb.href === above.href),
  );
  const crumbs = [...trail, ...breadcrumbs];
  return (
    <header className="bg-bg border-border sticky top-0 z-30 flex flex-col gap-1 border-b px-6 py-2.5">
      <nav aria-label={t(formMessages.breadcrumbs)}>
        <ol className="text-muted-fg flex flex-wrap items-center gap-x-1.5 text-sm">
          {crumbs.map((crumb, index) => (
            <li
              key={crumb.label}
              aria-current={index === crumbs.length - 1 ? 'page' : undefined}
              className="flex items-center gap-1.5"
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
              {index === crumbs.length - 1 ? null : (
                <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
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
          {onHistory ? <Button onClick={onHistory}>{t(formMessages.history)}</Button> : null}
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
    // A page header given here spans the page, over the padding, so it can stay at the top.
    <div className="flex flex-col gap-4 p-6 [&>header]:-mx-6 [&>header]:-mt-6">
      {header}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">{main}</div>
        {rail ? <aside className="flex flex-col gap-4">{rail}</aside> : null}
      </div>
    </div>
  );
}
