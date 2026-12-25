import { callOperation } from '@commerce/api-client';
import { relationRulePreview } from '@commerce/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useWatch, type Control } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import { ALL_PUBLISHED, type RuleDraft } from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';
import type { RuleClient } from './attribute-pickers';

const m = ruleMessages.builder;

/**
 * §12.4 step 3 live counts: how many products each selector matches, counted by the rule engine
 * itself (`relation_rule.preview` without conditions) a moment after the last change. Undefined
 * while a condition is unfinished (the API refuses it).
 */
export function useSelectorCounts(client: RuleClient, control: Control<RuleDraft>) {
  const source = useWatch({ control, name: 'source_selector' }) ?? ALL_PUBLISHED;
  const target = useWatch({ control, name: 'target_selector' }) ?? ALL_PUBLISHED;
  const selectors = useDebounced(JSON.stringify([source, target]), 600);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const counts = useQuery({
    queryKey: [relationRulePreview.name, client.environmentId, 'counts', selectors],
    queryFn: ({ signal }) => {
      const [source_selector, target_selector] = JSON.parse(selectors) as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      return callOperation(
        client,
        relationRulePreview,
        { relation_type: 'cross_sell', source_selector, target_selector, sample_size: 1 },
        { signal },
      );
    },
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 60_000,
  });
  return counts.isError ? undefined : counts.data;
}

/** "128 products match", or "at least" when the catalogue is larger than what is scanned. */
export function SelectorCount({
  count,
  truncated,
}: {
  count: number | undefined;
  truncated: boolean | undefined;
}) {
  const t = useT();
  if (count === undefined) return null;
  return (
    <p role="status" className="num text-xs font-medium">
      {t(truncated ? m.matchesAtLeast : m.matches, { count })}
    </p>
  );
}
