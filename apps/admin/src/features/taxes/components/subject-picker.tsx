import { callOperation } from '@commerce/api-client';
import { customerGroupList, customerList, type TaxExemption } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { customerLabel, type Client } from '../api/queries';
import { exemptionMessages as m } from '../lib/exemption-messages';

/** Finds the customer or the customer group of a new exemption. */
export function SubjectPicker({
  client,
  type,
  value,
  onChange,
}: {
  client: Client;
  type: TaxExemption['subject_type'];
  value: PickerOption | null;
  onChange: (value: PickerOption | null) => void;
}) {
  const t = useT();
  const search = async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    if (type === 'customer_group') {
      const groups = await callOperation(
        client,
        customerGroupList,
        { first: 20, search: query, status: 'active' },
        { signal },
      );
      return groups.items.map((row) => ({ id: row.id, label: row.name }));
    }
    const page = await callOperation(
      client,
      customerList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((row) => ({
      id: row.id,
      label: customerLabel(row),
      secondary: row.email,
    }));
  };
  return (
    <EntityPicker
      key={type}
      label={t(m.subjects[type])}
      placeholder={t(type === 'customer' ? m.form.search : m.form.searchGroup)}
      queryKey={['tax-exemption-subject', client.environmentId, type]}
      value={value === null ? [] : [value]}
      search={search}
      onChange={(picked) => {
        onChange(picked[0] ?? null);
      }}
    />
  );
}
