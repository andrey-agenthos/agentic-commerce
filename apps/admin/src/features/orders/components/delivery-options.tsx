import { PICKUP_POINT_PROVIDERS, type DeliveryOption } from '@commerce/contracts';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { PickupPointPicker } from '../../shipping';
import { draftMessages as m } from '../lib/draft-messages';

export type ChosenDelivery = {
  optionId: string;
  /** `<provider>:<external_id>` of an option that needs a pickup point. */
  pickupPointId: string | null;
  pickupPointName: string | null;
};

/** What an order or a draft is delivered with now, from its F17 delivery snapshot. */
export function deliveryOf(snapshot: Record<string, unknown> | null): ChosenDelivery | null {
  const optionId = snapshot?.['option_id'];
  if (typeof optionId !== 'string') return null;
  const point = snapshot?.['pickup_point_snapshot'] as { id?: string; name?: string } | null;
  return {
    optionId,
    pickupPointId: point?.id ?? null,
    pickupPointName: point?.name ?? null,
  };
}

/**
 * The options F17 offers, as a radio list (§12.6 Delivery card, §12.7). An option that needs a
 * pickup point is chosen together with its point, picked in a dialog (F17 §12.9).
 */
export function DeliveryOptions({
  options,
  chosen,
  country,
  disabled,
  onChoose,
}: {
  options: readonly DeliveryOption[];
  chosen: ChosenDelivery | null;
  /** The country of the shipping address: where the point search starts. */
  country: string;
  disabled: boolean;
  onChoose: (next: ChosenDelivery) => void;
}) {
  const t = useT();
  const format = useFormat();
  const [picking, setPicking] = useState<DeliveryOption | null>(null);
  const provider = PICKUP_POINT_PROVIDERS.find((code) => code === picking?.pickup_point_provider);
  const current = options.find((option) => option.id === chosen?.optionId);

  const priceOf = (option: DeliveryOption) => {
    if (!option.is_available) return t(m.delivery.unavailable);
    return option.price === null || Number(option.price.amount) === 0
      ? t(m.delivery.free)
      : format.money(option.price.amount, option.price.currency);
  };

  return (
    <>
      <RadioGroup
        value={chosen?.optionId ?? ''}
        disabled={disabled}
        onValueChange={(value) => {
          const option = options.find((entry) => entry.id === value);
          if (option?.requires_pickup_point) setPicking(option);
          else onChoose({ optionId: value, pickupPointId: null, pickupPointName: null });
        }}
      >
        {options.map((option) => (
          <label key={option.id} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <RadioGroupItem value={option.id} disabled={!option.is_available} />
              <span className={option.is_available ? undefined : 'text-muted-fg'}>
                {option.name}
              </span>
            </span>
            <span className="num text-muted-fg">{priceOf(option)}</span>
          </label>
        ))}
      </RadioGroup>
      {current?.requires_pickup_point ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          <span>{t(m.delivery.point, { name: chosen?.pickupPointName ?? '–' })}</span>
          {disabled ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setPicking(current);
              }}
            >
              {t(m.delivery.changePoint)}
            </Button>
          )}
        </div>
      ) : null}
      <Dialog
        open={picking !== null}
        onOpenChange={(next) => {
          if (!next) setPicking(null);
        }}
        title={t(m.delivery.pickPoint, { name: picking?.name ?? '' })}
      >
        {picking && provider ? (
          <PickupPointPicker
            provider={provider}
            defaultCountry={country}
            selectedId={picking.id === chosen?.optionId ? chosen.pickupPointId : null}
            onSelect={(point) => {
              setPicking(null);
              onChoose({
                optionId: picking.id,
                pickupPointId: point.id,
                pickupPointName: point.name,
              });
            }}
          />
        ) : (
          <p className="text-muted-fg text-sm">{t(m.delivery.noProvider)}</p>
        )}
      </Dialog>
    </>
  );
}
