import { useRouter } from '@tanstack/react-router';
import { Pin } from 'lucide-react';
import { cn, useSidebar } from '../../../shared/ui';
import { useT } from '../../../shared/i18n';
import type { PinnedItem } from '../../../shared/preferences';
import { navSectionMessages } from '../messages';

type PinnedNavProps = { items: readonly PinnedItem[] };

/** The user's pinned pages, saved views and records, above the sections (F25 12.2). `ref` is an in-app link. */
export function PinnedNav({ items }: PinnedNavProps) {
  const t = useT();
  const router = useRouter();
  const { collapsed } = useSidebar();
  const heading = navSectionMessages.pinned;
  if (items.length === 0 || !heading) return null;
  return (
    <section aria-labelledby="nav-section-pinned" className="mb-3 px-2">
      <h2
        id="nav-section-pinned"
        className={cn(
          'text-muted-fg px-2 py-1 text-[11px] font-medium uppercase',
          collapsed && 'sr-only',
        )}
      >
        {t(heading)}
      </h2>
      <ul className="flex flex-col gap-px">
        {items.map((item) => (
          <li key={`${item.type}:${item.ref}`}>
            <a
              href={item.ref}
              title={collapsed ? item.label : undefined}
              onClick={(event) => {
                if (event.defaultPrevented || event.button !== 0) return;
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                void router.navigate({ href: item.ref });
              }}
              className={cn(
                'text-muted-fg hover:bg-subtle hover:text-fg flex h-8 items-center gap-2.5 rounded-md px-2 text-sm',
                collapsed && 'justify-center',
              )}
            >
              <Pin aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
              <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{item.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
