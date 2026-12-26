import type { UseQueryResult } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { DashboardContext } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { ErrorPanel } from '../../../shared/ui';
import type { Client } from '../api/queries';
import { homeMessages as m } from '../lib/messages';

export type WidgetProps = {
  client: Client;
  /** `/org/store/environment`, in front of every link. */
  base: string;
  /** The channels of the header filter; all of them when it is off. */
  channels: DashboardContext['channels'];
  /** Their ids, or none when the filter is off (the operations then answer for every channel). */
  channelIds: readonly string[];
  config: Record<string, unknown>;
  allowed: (permission: string) => boolean;
};

/** The three states every card shares: loading, failed with Retry, and its data. */
export function WidgetData<T>({
  query,
  children,
}: {
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'refetch'>;
  children: (data: T) => ReactNode;
}) {
  const t = useT();
  if (query.data !== undefined) return children(query.data);
  if (query.error) {
    return (
      <ErrorPanel
        error={query.error}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  return (
    <div role="status" aria-label={t(m.loading)} className="flex flex-col gap-2">
      <span className="bg-subtle h-7 w-16 rounded" />
      <span className="bg-subtle h-4 w-40 max-w-full rounded" />
    </div>
  );
}

/** A big number with what it means, and the list behind it. */
export function CountBody({ count, note, href }: { count: number; note: ReactNode; href: string }) {
  const t = useT();
  const format = useFormat();
  return (
    <div className="flex h-full flex-col gap-1">
      <p className="num text-3xl leading-9 font-semibold">{format.number(count)}</p>
      <p className="text-muted-fg text-xs">{note}</p>
      {count === 0 ? null : (
        <p className="mt-auto">
          <WidgetLink href={href}>{t(m.data.viewAll)}</WidgetLink>
        </p>
      )}
    </div>
  );
}

/** A link by its address: the lists take their filters from it. */
export function WidgetLink({
  href,
  className = 'text-xs font-medium underline-offset-2 hover:underline',
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <a
      href={href}
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void router.navigate({ href });
      }}
    >
      {children}
    </a>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="text-muted-fg text-sm">{children}</p>;
}
