import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { relationRulePreview } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Button } from '../../../shared/ui';
import { draftIssues, draftToBody, type RuleDraft } from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';
import { messageOf } from './rule-dialogs';

const m = ruleMessages.preview;
const kindLabel = ruleMessages.builder.kind;
const warningLabel = ruleMessages.builder.warning as Record<string, MessageDescriptor | undefined>;

/** Two conditions of one kind are possible: the key is the kind and its occurrence. */
function keyed<T extends { kind: string }>(items: readonly T[]) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = (seen.get(item.kind) ?? 0) + 1;
    seen.set(item.kind, count);
    return { key: `${item.kind}:${String(count)}`, item };
  });
}

export type PreviewResult = Awaited<ReturnType<typeof runPreview>>;

function runPreview(
  client: ApiClientOptions & { environmentId: string },
  draft: RuleDraft,
  samples: readonly PickerOption[],
) {
  const { name, ...body } = draftToBody(draft);
  return callOperation(client, relationRulePreview, {
    ...body,
    ...(name === '' ? {} : { name }),
    ...(samples.length > 0
      ? { sample_source_product_ids: samples.map((sample) => sample.id) }
      : { sample_size: 5 }),
  });
}

/**
 * §12.4 step 7: `relation_rule.preview` of the form as it is (saved or not): the counts, and for
 * each sample source its targets with the match score and each condition's ✓/✗.
 */
export function RulePreview({
  client,
  getDraft,
  productSearch,
  onResult,
}: {
  client: ApiClientOptions & { environmentId: string };
  /** The current form values, read when the preview runs. */
  getDraft: () => RuleDraft;
  productSearch: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
  onResult: (result: PreviewResult) => void;
}) {
  const t = useT();
  const format = useFormat();
  const [samples, setSamples] = useState<PickerOption[]>([]);
  const [invalid, setInvalid] = useState(false);
  const preview = useMutation({
    mutationFn: (draft: RuleDraft) => runPreview(client, draft, samples),
    onSuccess: onResult,
  });
  const result = preview.data;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-fg text-xs">{t(m.hint)}</p>
      <div className="flex items-end gap-3">
        <div className="max-w-md flex-1">
          <EntityPicker
            label={t(m.samples)}
            multiple
            value={samples}
            queryKey={['merch-rule-preview-samples', client.environmentId]}
            search={productSearch}
            onChange={(next) => {
              setSamples(next.slice(0, 10));
            }}
          />
          <p className="text-muted-fg mt-1 text-xs">{t(m.samplesHint)}</p>
        </div>
        <Button
          disabled={preview.isPending}
          onClick={() => {
            const draft = getDraft();
            const blocked = draftIssues(draft, { requireName: false }).length > 0;
            setInvalid(blocked);
            if (!blocked) preview.mutate(draft);
          }}
        >
          {t(preview.isPending ? m.running : m.run)}
        </Button>
      </div>
      {invalid ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.invalid)}
        </p>
      ) : null}
      {preview.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed, { message: messageOf(preview.error) ?? '' })}
        </p>
      ) : null}
      {result === undefined ? null : (
        <div className="flex flex-col gap-3" data-testid="rule-preview">
          <dl className="flex gap-6 text-sm">
            <div>
              <dt className="text-muted-fg text-xs">{t(m.sources)}</dt>
              <dd className="num">{format.number(result.sources_matched)}</dd>
            </div>
            <div>
              <dt className="text-muted-fg text-xs">{t(m.targets)}</dt>
              <dd className="num">{format.number(result.targets_matched)}</dd>
            </div>
            <div>
              <dt className="text-muted-fg text-xs">{t(m.estimated)}</dt>
              <dd className="num">{format.number(result.estimated_edges)}</dd>
            </div>
          </dl>
          {result.truncated ? <p className="text-warn-fg text-xs">{t(m.truncated)}</p> : null}
          {result.warnings.map((code) => {
            const message = warningLabel[code];
            return (
              <p
                key={code}
                role="alert"
                className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-xs"
              >
                {message === undefined ? <span className="num">{code}</span> : t(message)}
              </p>
            );
          })}
          {result.samples.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.noSamples)}</p>
          ) : null}
          {result.samples.map((sample) => {
            const heading = t(m.source, { name: sample.source.name });
            return (
              <section
                key={`${sample.source.id}:${sample.source_variant_id ?? ''}`}
                aria-label={heading}
                className="border-border flex flex-col gap-1 rounded-md border p-3"
              >
                <h3 className="flex items-center gap-2 text-sm font-medium">
                  {heading}
                  {sample.source_variant_id === null ? null : (
                    <span className="text-muted-fg text-xs font-normal">
                      {t(m.variant, { id: sample.source_variant_id })}
                    </span>
                  )}
                </h3>
                {sample.targets.length === 0 ? (
                  <p className="text-muted-fg text-xs">{t(m.noTargets)}</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-muted-fg text-left text-xs">
                        <th className="py-1 font-normal">{t(m.product)}</th>
                        <th className="w-20 py-1 text-right font-normal">{t(m.score)}</th>
                        <th className="py-1 pl-4 font-normal">{t(m.conditions)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sample.targets.map((target) => (
                        <tr
                          key={`${target.product.id}:${target.variant_id ?? ''}`}
                          className="border-border border-t align-top"
                        >
                          <td className="py-1">
                            {target.product.name}
                            {target.variant_id === null ? null : (
                              <span className="text-muted-fg ml-2 text-xs">
                                {t(m.variant, { id: target.variant_id })}
                              </span>
                            )}
                          </td>
                          <td className="num py-1 text-right">
                            {format.percent(target.match_score)}
                          </td>
                          <td className="py-1 pl-4">
                            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                              {keyed(target.conditions).map(({ key, item: condition }) => {
                                const kind = t(kindLabel[condition.kind]);
                                const label = t(condition.result ? m.pass : m.fail, { kind });
                                return (
                                  <li
                                    key={key}
                                    className={`flex items-center gap-1 ${condition.result ? 'text-ok-fg' : 'text-bad-fg'}`}
                                    aria-label={
                                      condition.required ? t(m.requiredMark, { label }) : label
                                    }
                                  >
                                    {condition.result ? (
                                      <Check className="size-3" aria-hidden />
                                    ) : (
                                      <X className="size-3" aria-hidden />
                                    )}
                                    {kind}
                                  </li>
                                );
                              })}
                            </ul>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
