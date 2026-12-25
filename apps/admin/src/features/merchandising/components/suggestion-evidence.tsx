import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { relationEvidence, type CopurchaseStat, type ProductRelation } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { Dialog } from '../../../shared/ui';
import { suggestionMessages } from '../lib/suggestion-messages';

const m = suggestionMessages.evidence;

/** §12.3 the full evidence of a pair: orders, visits, what they say and the rules that link it. */
export function SuggestionEvidence({
  client,
  row,
  onClose,
}: {
  client: ApiClientOptions & { environmentId: string };
  row: ProductRelation;
  onClose: () => void;
}) {
  const t = useT();
  const input = {
    source_product_id: row.source_product.id,
    target_product_id: row.target_product.id,
  };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const evidence = useQuery({
    queryKey: [relationEvidence.name, client.environmentId, input] as const,
    queryFn: ({ signal }) => callOperation(client, relationEvidence, input, { signal }),
  });
  const data = evidence.data;
  const signals =
    data === undefined
      ? []
      : ([
          [m.copurchase, m.copurchaseLine, data.copurchase],
          [m.coview, m.sessionLine, data.coview],
          [m.cocart, m.sessionLine, data.cocart],
          [m.viewThenBuy, m.sessionLine, data.view_then_buy],
        ] as const);
  const known = signals.filter(([, , stat]) => stat !== null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title, { source: row.source_product.name, target: row.target_product.name })}
    >
      {evidence.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed)}
        </p>
      ) : data === undefined ? null : (
        <div className="flex flex-col gap-3 text-sm">
          {known.length === 0 ? <p className="text-muted-fg">{t(m.none)}</p> : null}
          {known.map(([title, line, stat]) =>
            stat === null ? null : <Signal key={title.key} title={title} line={line} stat={stat} />,
          )}
          {data.classification === null ? null : (
            <section>
              <h3 className="font-medium">{t(m.classification)}</h3>
              <p>{t(m.classificationLabel[data.classification])}</p>
            </section>
          )}
          {data.rules_matching.length === 0 ? null : (
            <p>{t(m.rules, { count: data.rules_matching.length })}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Signal({
  title,
  line,
  stat,
}: {
  title: MessageDescriptor;
  line: MessageDescriptor;
  stat: CopurchaseStat;
}) {
  const t = useT();
  const format = useFormat();
  return (
    <section>
      <h3 className="font-medium">{t(title)}</h3>
      <p>
        {t(line, {
          count: stat.pair_count_raw,
          share: format.percent(Number(stat.confidence)),
          lift: format.number(Math.round(Number(stat.lift) * 10) / 10),
        })}
      </p>
    </section>
  );
}
