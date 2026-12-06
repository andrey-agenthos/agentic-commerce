import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import type { AuditEntry } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Button, EmptyPanel, ErrorPanel } from '../../../shared/ui';
import { resourceHistoryQuery } from '../api/queries';
import { auditMessages } from '../messages';
import { EntryDrawer } from './entry-drawer';
import { EntryTable } from './entry-table';

type ResourceHistoryProps = {
  /** Organization slug or id for the `X-Organization` header. */
  organization: string;
  /** `env_…` of the environment the resource lives in. */
  environmentId: string;
  /** `product`, `product_variant`, `channel`, … as the audit entry names it. */
  resourceType: string;
  /** The resource's public id (`prd_…`) or uuid. */
  resourceId: string;
};

/**
 * The "History" tab every entity page of the store dashboard mounts (F02 12.16, BR-F02-94):
 * the audit entries of one resource (and of its children), for people who can read the resource.
 * The server decides what the caller sees; this component only renders it.
 */
export function ResourceHistory({
  organization,
  environmentId,
  resourceType,
  resourceId,
}: ResourceHistoryProps) {
  const t = useT();
  const router = useRouter();
  const api = { ...router.options.context.api, organization };
  const [opened, setOpened] = useState<AuditEntry | undefined>();
  const query = useInfiniteQuery(
    resourceHistoryQuery(api, { environmentId, resourceType, resourceId }),
  );
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (query.isError) {
    return (
      <ErrorPanel
        error={query.error}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (query.isPending) {
    return (
      <p role="status" className="text-muted-fg p-4 text-sm">
        {t(auditMessages.loading)}
      </p>
    );
  }
  if (entries.length === 0) return <EmptyPanel title={t(auditMessages.historyEmpty)} />;
  return (
    <section aria-label={t(auditMessages.history)}>
      <EntryTable entries={entries} onOpen={setOpened} compact />
      {query.hasNextPage ? (
        <div className="flex justify-center p-3">
          <Button
            disabled={query.isFetchingNextPage}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(auditMessages.loadMore)}
          </Button>
        </div>
      ) : null}
      <EntryDrawer
        api={api}
        entry={opened}
        onClose={() => {
          setOpened(undefined);
        }}
      />
    </section>
  );
}
