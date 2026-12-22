import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  DROP_REASON_TEXTS,
  enrollmentGet,
  enrollmentList,
  STEP_TEXTS,
  type Enrollment,
} from '@commerce/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel } from '../../../shared/ui';
import { editorMessages as m } from '../lib/editor-messages';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  journeyId: string;
  technical: boolean;
};

const SEPARATOR = ': ';

/** Why a step did not do its job, in the plain words of §8.20.4. */
function reasonText(reason: string) {
  if (reason in DROP_REASON_TEXTS) {
    return DROP_REASON_TEXTS[reason as keyof typeof DROP_REASON_TEXTS];
  }
  if (reason === 'template_unavailable') return m.emailUnavailable;
  // The code step reports why the discount refused, the email step why the code is no longer good.
  if (reason.startsWith('coupon_')) return DROP_REASON_TEXTS.skip_condition;
  if (reason.startsWith('VOUCHER')) return m.codeSkipped;
  return m.otherSkipped;
}

/** Who is in the automation and what happened to each, newest first. */
export function CustomersPanel(props: Props) {
  const t = useT();
  const format = useFormat();
  const list = useQuery(
    queryOptions(
      operationQueryOptions(
        { ...props.client, environmentId: props.environmentId },
        enrollmentList,
        { journey_id: props.journeyId, first: 50 },
      ),
    ),
  );
  const [open, setOpen] = useState<string | null>(null);
  if (list.isError) return <ErrorPanel error={list.error} />;
  if (list.data === undefined) return null;
  if (list.data.items.length === 0) {
    return <p className="text-muted-fg text-sm">{t(m.customersEmpty)}</p>;
  }
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {list.data.items.map((run: Enrollment) => (
        <li key={run.id} className="border-border flex flex-col gap-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex flex-col">
              <span className="font-medium">{t(m.runStatus[run.status])}</span>
              <span className="text-muted-fg text-xs">
                {t(m.entered, { date: format.dateTime(run.entered_at) })}
              </span>
              {props.technical ? (
                <span className="num text-muted-fg text-xs">{run.customer_id}</span>
              ) : null}
            </span>
            <Button
              size="sm"
              aria-expanded={open === run.id}
              onClick={() => {
                setOpen(open === run.id ? null : run.id);
              }}
            >
              {t(m.showSteps)}
            </Button>
          </div>
          {open === run.id ? <Steps {...props} id={run.id} /> : null}
        </li>
      ))}
    </ul>
  );
}

function Steps(props: Props & { id: string }) {
  const t = useT();
  const run = useQuery(
    queryOptions(
      operationQueryOptions(
        { ...props.client, environmentId: props.environmentId },
        enrollmentGet,
        { id: props.id },
      ),
    ),
  );
  if (run.isError) return <ErrorPanel error={run.error} />;
  if (run.data === undefined) return null;
  return (
    <ol className="border-border flex flex-col gap-1 border-t pt-2">
      {run.data.steps.map((step) => (
        <li key={`${step.node_id}-${String(step.visit_no)}`} className="flex flex-col">
          <span>
            {step.node_type in STEP_TEXTS
              ? t(STEP_TEXTS[step.node_type as keyof typeof STEP_TEXTS])
              : step.node_type}
            {SEPARATOR}
            {step.skip_reason ? (
              <span className="text-warn-fg">{t(reasonText(step.skip_reason))}</span>
            ) : (
              <span className="text-muted-fg">
                {t(step.status === 'waiting' ? m.waiting : m.done)}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
