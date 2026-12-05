import { callOperation } from '@commerce/api-client';
import { channelCreate } from '@commerce/contracts';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { ChannelForm, type ChannelField } from '../components/channel-form';
import { splitList } from '../lib/convert';
import { channelMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const FIELDS: ChannelField[] = [
  { name: 'name', label: m.fields.name, kind: 'text' },
  { name: 'currency_code', label: m.fields.currency, kind: 'text', placeholder: 'BAM' },
  { name: 'countries', label: m.fields.countries, kind: 'text', hint: m.fields.countriesHint },
  { name: 'locales', label: m.fields.locales, kind: 'text', hint: m.fields.localesHint },
];

/** The minimal create form; the six-step wizard arrives with F05.4. */
export function ChannelCreatePage() {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <ChannelForm
        fields={FIELDS}
        values={{ name: '', currency_code: '', countries: '', locales: '' }}
        canWrite
        save={async (values) => {
          const locales = splitList(values['locales'] ?? '');
          const created = await callOperation({ ...api, environmentId }, channelCreate, {
            name: values['name'] ?? '',
            currency_code: (values['currency_code'] ?? '').toUpperCase(),
            countries: splitList((values['countries'] ?? '').toUpperCase()),
            ...(locales.length > 0 ? { locales } : {}),
          });
          await router.navigate({
            href: `${window.location.pathname.replace(/\/new$/, '')}/${created.id}`,
          });
        }}
      />
    </>
  );
}
