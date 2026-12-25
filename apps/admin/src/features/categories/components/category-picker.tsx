import type { CategoryNode } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { categoryOptions, categoryTreeQuery } from '../api/queries';
import { useCategoryAccess } from '../hooks/use-categories';

type CategoryPickerProps = {
  label: string;
  value: PickerOption | null;
  onChange: (value: PickerOption | null) => void;
  /** Leaves out categories that cannot be chosen here. */
  allowed?: (id: string) => boolean;
  disabled?: boolean;
};

const EMPTY: CategoryNode[] = [];

/** One category by name, with its path as the second line. */
export function CategoryPicker({
  label,
  value,
  onChange,
  allowed,
  disabled = false,
}: CategoryPickerProps) {
  const { client, environmentId } = useCategoryAccess();
  const tree = useQuery(categoryTreeQuery(client, environmentId));
  const nodes = tree.data?.items ?? EMPTY;
  return (
    <div className="flex flex-col gap-1">
      <span aria-hidden="true" className="text-sm font-medium">
        {label}
      </span>
      <EntityPicker
        label={label}
        disabled={disabled || tree.data === undefined}
        value={value === null ? [] : [value]}
        queryKey={['category-picker', environmentId, tree.dataUpdatedAt, value?.id]}
        search={(query) => Promise.resolve(categoryOptions(nodes, query, allowed))}
        onChange={([picked]) => {
          onChange(picked ?? null);
        }}
      />
    </div>
  );
}
