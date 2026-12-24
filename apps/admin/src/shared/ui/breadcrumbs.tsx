import { useRouter } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useT } from '../i18n';
import { uiMessages } from './messages';

export type Crumb = { label: string; href: string };

/** The pages above the current one, in front of the page title, which is the last step of the path. */
export function Breadcrumbs({ crumbs }: { crumbs: readonly Crumb[] }) {
  const t = useT();
  const router = useRouter();
  return (
    <nav aria-label={t(uiMessages.breadcrumbs)} className="min-w-0">
      <ol className="text-muted-fg flex flex-wrap items-center gap-x-1.5 text-sm">
        {crumbs.map((crumb) => (
          <li key={crumb.href} className="flex items-center gap-1.5">
            <a
              href={crumb.href}
              className="hover:text-fg focus-visible:glow-focus rounded outline-none hover:underline"
              onClick={(event) => {
                if (event.button !== 0) return;
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                void router.navigate({ href: crumb.href });
              }}
            >
              {crumb.label}
            </a>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
          </li>
        ))}
      </ol>
    </nav>
  );
}
