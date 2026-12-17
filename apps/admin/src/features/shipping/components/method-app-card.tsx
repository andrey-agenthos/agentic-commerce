import { useFormContext, useWatch } from 'react-hook-form';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { APP_METHOD_FIELDS } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput } from './method-fields';

/**
 * Card "App delivery methods" (F17 §5.5, rate type `external_app`, F17.6): the app whose
 * `shipping.list_methods_for_checkout` answers while this method is eligible, and how long its
 * last answer stands in when it does not answer (BR-F17-26).
 */
export function MethodAppCard() {
  const t = useT();
  const { control } = useFormContext();
  const rate = useWatch({ control, name: 'rate_type' }) as string;
  if (rate !== 'external_app') return null;
  return (
    <Card title={t(mm.app.title)} control={control} fields={[...APP_METHOD_FIELDS]}>
      <p className="text-muted-fg text-sm">{t(mm.app.description)}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MethodInput name="external_app_id" label={t(mm.app.appId)} />
        <MethodInput
          name="cache_ttl_seconds"
          label={t(mm.app.cacheTtl)}
          hint={t(mm.app.cacheHint)}
        />
      </div>
    </Card>
  );
}
