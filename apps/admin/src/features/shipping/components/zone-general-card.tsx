import { useFormContext, useWatch } from 'react-hook-form';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { shippingMessages as m } from '../lib/messages';
import { CountriesCard } from './countries-card';
import { ZoneSwitchField, ZoneTextField } from './zone-fields';

/** Card "General" (F17 §12.2): name, description and the Default and Active switches. */
export function ZoneGeneralCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.form.general)}
      control={control}
      fields={['name', 'description', 'is_default', 'is_active']}
    >
      <ZoneTextField name="name" label={t(m.form.name)} required />
      <ZoneTextField name="description" label={t(m.form.description)} multiline />
      <ZoneSwitchField name="is_default" label={t(m.form.isDefault)} />
      <ZoneSwitchField name="is_active" label={t(m.form.isActive)} />
    </Card>
  );
}

/** The Countries card, or the info box that replaces it while "Default zone" is on. */
export function CountriesSection() {
  const t = useT();
  const { control } = useFormContext();
  const isDefault = useWatch({ control, name: 'is_default' }) as boolean;
  if (!isDefault) return <CountriesCard />;
  return (
    <p role="note" className="bg-info-bg text-info-fg rounded-lg px-4 py-3 text-sm">
      {t(m.form.defaultInfo)}
    </p>
  );
}
