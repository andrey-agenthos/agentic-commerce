import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { useFormContext } from 'react-hook-form';
import { FULFILLMENT_TYPES, RATE_TYPES } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { shippingMessages as m } from '../lib/messages';
import { MethodInput, MethodSelect } from './method-fields';
import { rateLabel } from './zone-cells';
import { ZoneSwitchField } from './zone-fields';

/** Card "General" (F17 §12.4 Basics): name, internal name, fulfillment and rate type, active. */
export function MethodGeneralCard({ creating }: { creating: boolean }) {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(mm.general.title)}
      control={control}
      fields={['name', 'internal_name', 'fulfillment_type', 'rate_type', 'is_active']}
    >
      <MethodInput name="name" label={t(mm.general.name)} />
      <MethodInput name="internal_name" label={t(mm.general.internalName)} />
      <MethodSelect
        name="fulfillment_type"
        label={t(mm.general.fulfillment)}
        disabled={!creating}
        {...(creating ? {} : { hint: t(mm.general.fulfillmentLocked) })}
        options={FULFILLMENT_TYPES.map((type) => ({
          value: type,
          label: t(m.methods.fulfillment[type]),
        }))}
      />
      <MethodSelect
        name="rate_type"
        label={t(mm.general.rateType)}
        options={RATE_TYPES.map((type) => ({ value: type, label: t(rateLabel(type)) }))}
      />
      <ZoneSwitchField name="is_active" label={t(mm.general.active)} />
    </Card>
  );
}
