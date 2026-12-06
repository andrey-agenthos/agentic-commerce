import { useFormContext } from 'react-hook-form';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { editorMessages as m } from '../../lib/editor-messages';
import { TextField } from './fields';

/** Product type, primary category, brand and tax class (§12.3.9); pickers come with F08 and F12. */
export function OrganizationCard({ productType }: { productType: string }) {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.organization)}
      control={control}
      fields={['primary_category', 'brand', 'tax_class']}
    >
      <p className="text-sm">
        <span className="text-muted-fg">{t(m.fields.productTypeLabel, { type: productType })}</span>
      </p>
      <TextField name="primary_category" label={t(m.fields.primaryCategory)} mono />
      <TextField name="brand" label={t(m.fields.brand)} mono />
      <TextField name="tax_class" label={t(m.fields.taxClass)} mono />
      <p className="text-muted-fg text-xs">{t(m.fields.pickersNote)}</p>
    </Card>
  );
}
