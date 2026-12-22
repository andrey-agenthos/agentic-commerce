import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyCreate,
  TRIGGER_TEXTS,
  type RecipeKey,
  type TriggerConfig,
} from '@commerce/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { segmentsQuery } from '../../audiences';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import { failureOf } from '../lib/errors';
import { automationsMessages as m } from '../lib/messages';
import { recipeDescriptions, recipeNames } from '../lib/setup-messages';

type Start = keyof typeof TRIGGER_TEXTS;
const STARTS = Object.keys(TRIGGER_TEXTS) as Start[];

function triggerOf(start: Start, audience: string): TriggerConfig {
  if (start === 'segment_entered') {
    return { type: 'segment_entered', segment_id: audience, include_current_members: false };
  }
  const event = {
    checkout_abandoned: 'checkout.abandoned',
    consent_subscribed: 'messaging.consent.changed',
    order_delivered: 'order.fulfillment.delivered',
    order_created: 'order.created',
    order_paid: 'order.paid',
  }[start];
  const where =
    start === 'consent_subscribed'
      ? [
          { property: 'channel', operator: 'eq' as const, value: 'email' },
          { property: 'new_status', operator: 'eq' as const, value: 'subscribed' },
        ]
      : [];
  return { type: 'event', event, where, channel_ids: [] };
}

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
  /** The ready-made automations that have no automation yet. */
  recipes: RecipeKey[];
  onSetup: (key: RecipeKey) => void;
};

/** An empty automation (a name and what starts it, then the canvas) or a ready-made one. */
export function NewAutomationDialog({
  client,
  environmentId,
  onClose,
  onCreated,
  recipes,
  onSetup,
}: Props) {
  const t = useT();
  const [from, setFrom] = useState('empty');
  const recipe = recipes.find((key) => key === from);
  const [name, setName] = useState('');
  const [start, setStart] = useState<Start>('checkout_abandoned');
  const [audience, setAudience] = useState('');
  const audiences = useQuery({
    ...segmentsQuery(client, environmentId),
    enabled: start === 'segment_entered',
  });
  const create = useMutation({
    mutationFn: () =>
      callOperation({ ...client, environmentId }, journeyCreate, {
        name: name.trim(),
        trigger_config: triggerOf(start, audience),
        // An order cannot stop an automation that an order starts.
        exit_on_order: start !== 'order_created' && start !== 'order_paid',
      }),
    onSuccess: (created) => {
      onCreated(created.id);
    },
  });
  const ready =
    recipe !== undefined ||
    (name.trim() !== '' && (start !== 'segment_entered' || audience !== ''));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.create.title)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (recipe) onSetup(recipe);
          else if (ready) create.mutate();
        }}
      >
        {create.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {failureOf(create.error).message ?? t(m.failed)}
          </p>
        ) : null}
        {recipes.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.create.startFrom)}</span>
            <Select
              aria-label={t(m.create.startFrom)}
              value={from}
              onValueChange={setFrom}
              options={[
                { value: 'empty', label: t(m.create.empty) },
                ...recipes.map((key) => ({ value: key, label: t(recipeNames[key]) })),
              ]}
            />
          </div>
        ) : null}
        {recipe ? (
          <p className="text-muted-fg text-sm">{t(recipeDescriptions[recipe])}</p>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.create.name)}
              <Input
                required
                maxLength={120}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            </label>
            <div className="flex flex-col gap-1 text-sm">
              <span>{t(m.create.startsWhen)}</span>
              <Select
                aria-label={t(m.create.startsWhen)}
                value={start}
                onValueChange={(value) => {
                  setStart(value as Start);
                }}
                options={STARTS.map((value) => ({ value, label: t(TRIGGER_TEXTS[value]) }))}
              />
            </div>
            {start === 'segment_entered' ? (
              <div className="flex flex-col gap-1 text-sm">
                <span>{t(m.create.audience)}</span>
                <Select
                  aria-label={t(m.create.audience)}
                  value={audience}
                  onValueChange={setAudience}
                  options={(audiences.data?.items ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                />
              </div>
            ) : null}
          </>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!ready || create.isPending}>
            {t(recipe ? m.create.next : m.create.submit)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
