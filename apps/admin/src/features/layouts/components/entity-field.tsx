import { useQueryClient } from '@tanstack/react-query';
import { targetSearch } from '../../content';
import { useCreateEntity } from '../../search-settings';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button } from '../../../shared/ui';
import type { Client } from '../api/queries';
import { entityNameKey, useEntityNames, type EntityType } from '../lib/entities';
import { layoutsMessages as m } from '../lib/messages';

/**
 * One product, category, collection, brand or page: a search field that shows its name. The user
 * can create what is missing in a dialog over the editor where the entity allows it (BR-F25-56).
 */
export function EntityField({
  type,
  label,
  client,
  value,
  onChange,
  disabled,
  invalid = false,
  removable = true,
}: {
  type: EntityType;
  label: string;
  client: Client;
  /** The public id, or null. */
  value: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  invalid?: boolean;
  removable?: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const names = useEntityNames(client, value === null ? [] : [{ type, id: value }]);
  const pick = (option: { id: string; label: string } | undefined) => {
    if (option) queryClient.setQueryData(entityNameKey(client, type, option.id), option.label);
    onChange(option?.id ?? null);
  };
  const { onCreate, dialog } = useCreateEntity(type, pick);
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <EntityPicker
          label={label}
          placeholder={t(m.fields.search)}
          disabled={disabled}
          invalid={invalid}
          queryKey={['layout-target', type]}
          search={targetSearch(client, type)}
          value={value === null ? [] : [{ id: value, label: names.get(value) ?? value }]}
          onChange={(picked) => {
            pick(picked[0]);
          }}
          {...(onCreate ? { onCreate } : {})}
        />
      </div>
      {removable && value !== null && !disabled ? (
        <Button
          variant="ghost"
          onClick={() => {
            onChange(null);
          }}
        >
          {t(m.fields.remove)}
        </Button>
      ) : null}
      {dialog}
    </div>
  );
}
