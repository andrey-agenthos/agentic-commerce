import type { AuditEntry } from '@commerce/contracts';
import { AUDIT_CATEGORIES, AUDIT_OUTCOMES } from '@commerce/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  EmptyPanel,
  ErrorPanel,
  Input,
  PageHeader,
  Select,
} from '../../../shared/ui';
import { auditEntriesQuery } from '../api/queries';
import { RANGES, filterOfSearch, type AuditSearch } from '../lib/filters';
import { auditMessages } from '../messages';
import { EntryDrawer } from './entry-drawer';
import { EntryTable } from './entry-table';
import { ExportDialog } from './export-dialog';
import { VerifyDialog } from './verify-dialog';

const route = getRouteApi('/o/$orgSlug/audit-log');

const RANGE_LABEL: Record<(typeof RANGES)[number], MessageDescriptor> = {
  '24h': auditMessages.range24h,
  '7d': auditMessages.range7d,
  '30d': auditMessages.range30d,
  all: auditMessages.rangeAll,
};

/** The audit log screen (F02 12.16): filter bar in the URL, table with cursor paging, drawer, export, verify. */
export function AuditLogPage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const api = { ...router.options.context.api, organization: orgSlug };
  const [exporting, setExporting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [opened, setOpened] = useState<AuditEntry | undefined>();

  const query = useInfiniteQuery(auditEntriesQuery(api, search));
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  // Infinite scroll: an observer on the end of the list synchronizes with the viewport (05 FE-20).
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasNextPage || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((hits) => {
      if (hits.some((hit) => hit.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  function update(next: Partial<AuditSearch>) {
    void navigate({
      search: (previous) => {
        const merged = { ...previous, ...next };
        return Object.fromEntries(
          Object.entries(merged).filter(([, value]) => value !== undefined && value !== ''),
        );
      },
      replace: true,
    });
  }

  const filtered = Object.keys(search).some((key) => key !== 'entry' && key !== 'range');

  return (
    <>
      <PageHeader
        title={t(auditMessages.title)}
        actions={
          <>
            <Button
              onClick={() => {
                setVerifying(true);
              }}
            >
              {t(auditMessages.verifyAction)}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setExporting(true);
              }}
            >
              {t(auditMessages.exportAction)}
            </Button>
          </>
        }
      />
      <form
        role="search"
        aria-label={t(auditMessages.filtersLabel)}
        className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <Select
          aria-label={t(auditMessages.range)}
          className="w-36"
          value={search.range ?? '7d'}
          onValueChange={(value) => {
            update({ range: value as (typeof RANGES)[number] });
          }}
          options={RANGES.map((range) => ({ value: range, label: t(RANGE_LABEL[range]) }))}
        />
        <Select
          aria-label={t(auditMessages.category)}
          className="w-44"
          value={search.category ?? ''}
          onValueChange={(value) => {
            update({ category: (value || undefined) as AuditSearch['category'] });
          }}
          options={[
            { value: '', label: t(auditMessages.categoryAll) },
            ...AUDIT_CATEGORIES.map((category) => ({
              value: category,
              label: t(auditMessages.categories[category]),
            })),
          ]}
        />
        <Select
          aria-label={t(auditMessages.outcome)}
          className="w-40"
          value={search.outcome ?? ''}
          onValueChange={(value) => {
            update({ outcome: (value || undefined) as AuditSearch['outcome'] });
          }}
          options={[
            { value: '', label: t(auditMessages.outcomeAll) },
            ...AUDIT_OUTCOMES.map((outcome) => ({
              value: outcome,
              label: t(auditMessages.outcomes[outcome]),
            })),
          ]}
        />
        <Select
          aria-label={t(auditMessages.environmentScope)}
          className="w-44"
          value={search.scope ?? ''}
          onValueChange={(value) => {
            update({ scope: (value || undefined) as AuditSearch['scope'] });
          }}
          options={[
            { value: '', label: t(auditMessages.environmentAny) },
            { value: 'org', label: t(auditMessages.environmentOrgOnly) },
          ]}
        />
        {(
          [
            ['operation', auditMessages.operation, auditMessages.operationHint],
            ['resource_type', auditMessages.resourceType, auditMessages.resourceType],
            ['resource_id', auditMessages.resourceId, auditMessages.resourceId],
            ['ip', auditMessages.ip, auditMessages.ip],
            ['q', auditMessages.search, auditMessages.search],
          ] as const
        ).map(([key, label, hint]) => (
          <Input
            key={`${key}-${search[key] ?? ''}`}
            aria-label={t(label)}
            placeholder={t(hint)}
            className="w-44"
            defaultValue={search[key] ?? ''}
            onBlur={(event) => {
              if (event.target.value !== (search[key] ?? '')) update({ [key]: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') update({ [key]: event.currentTarget.value });
            }}
          />
        ))}
        <label className="flex items-center gap-1.5 text-sm">
          <Checkbox
            checked={search.support ?? false}
            onCheckedChange={(checked) => {
              update({ support: checked ? true : undefined });
            }}
          />
          {t(auditMessages.supportOnly)}
        </label>
        {filtered ? (
          <Button
            variant="ghost"
            onClick={() => {
              void navigate({ search: search.range ? { range: search.range } : {}, replace: true });
            }}
          >
            {t(auditMessages.clearFilters)}
          </Button>
        ) : null}
      </form>

      <div className="min-h-0 flex-1 overflow-auto">
        {query.isError ? (
          <div className="p-4">
            <ErrorPanel
              error={query.error}
              onRetry={() => {
                void query.refetch();
              }}
            />
          </div>
        ) : query.isPending ? (
          <p role="status" className="text-muted-fg p-4 text-sm">
            {t(auditMessages.loading)}
          </p>
        ) : entries.length === 0 ? (
          <EmptyPanel title={t(auditMessages.empty)} body={t(auditMessages.emptyBody)} />
        ) : (
          <>
            <EntryTable entries={entries} onOpen={setOpened} />
            <div ref={sentinel} className="flex justify-center p-3">
              {hasNextPage ? (
                <Button
                  disabled={isFetchingNextPage}
                  onClick={() => {
                    void fetchNextPage();
                  }}
                >
                  {t(auditMessages.loadMore)}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>

      <EntryDrawer
        api={api}
        entry={opened}
        onClose={() => {
          setOpened(undefined);
        }}
        onShowResource={(entry) => {
          setOpened(undefined);
          update({
            resource_type: entry.resource.type,
            resource_id: entry.resource.id ?? undefined,
          });
        }}
      />
      <ExportDialog
        api={api}
        open={exporting}
        onOpenChange={setExporting}
        filter={filterOfSearch(search)}
      />
      <VerifyDialog api={api} open={verifying} onOpenChange={setVerifying} />
    </>
  );
}
