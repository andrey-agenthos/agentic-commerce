import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ProductRelation, RelationRule } from '@commerce/contracts';
import { ArrowRight } from 'lucide-react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel, Sheet, StatusBadge, type StatusTone } from '../../../shared/ui';
import { ruleEdgesQuery } from '../api/rule-queries';
import { ruleMessages as m } from '../lib/rule-messages';
import type { RuleClient } from './attribute-pickers';

const EDGE_TONE: Record<ProductRelation['status'], StatusTone> = {
  active: 'ok',
  suggested: 'info',
  rejected: 'neutral',
};

/** §12.4 "View edges": the relations a rule owns, best score first, over the list. */
export function RuleEdgesSheet({
  rule,
  client,
  params,
  onClose,
}: {
  rule: RelationRule;
  client: RuleClient;
  params: { orgSlug: string; storeSlug: string; envSlug: string };
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const edges = useInfiniteQuery(ruleEdgesQuery(client, client.environmentId, rule.id));
  const rows = edges.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.edges.title, { name: rule.name })}
      size="md"
    >
      {edges.isError ? (
        <ErrorPanel
          error={edges.error}
          onRetry={() => {
            void edges.refetch();
          }}
        />
      ) : edges.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.edges.empty)}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col">
            {rows.map((edge) => (
              <li
                key={edge.id}
                className="border-border flex items-center gap-2 border-b py-1.5 text-sm"
              >
                <Link
                  className="hover:underline"
                  to="/$orgSlug/$storeSlug/$envSlug/merchandising/relations"
                  params={params}
                  search={{ product: edge.source_product.id }}
                >
                  {edge.source_product.name}
                </Link>
                <ArrowRight
                  aria-label={t(m.edges.to)}
                  className="text-muted-fg size-3.5 shrink-0"
                />
                <span>{edge.target_product.name}</span>
                <span className="ml-auto flex shrink-0 items-center gap-2">
                  <StatusBadge tone={EDGE_TONE[edge.status]}>
                    {t(m.edges.status[edge.status])}
                  </StatusBadge>
                  <span className="num text-muted-fg text-xs">
                    {format.percent(Number(edge.score))}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {edges.hasNextPage ? (
            <div>
              <Button
                onClick={() => {
                  void edges.fetchNextPage();
                }}
              >
                {t(m.loadMore)}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
