import { useId } from 'react';
import { Controller, type Control, type FieldValues, type Path } from 'react-hook-form';
import { Checkbox } from '../ui';

type CheckboxFieldProps<V extends FieldValues> = {
  control: Control<V>;
  name: Path<V>;
  label: string;
  disabled?: boolean;
};

/** A shadcn Checkbox with its label, wired to a React Hook Form field (never a native checkbox, FE-48a). */
export function CheckboxField<V extends FieldValues>({
  control,
  name,
  label,
  disabled = false,
}: CheckboxFieldProps<V>) {
  const id = useId();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <div className="flex items-center gap-2 text-sm">
          <Checkbox
            id={id}
            checked={field.value === true}
            disabled={disabled}
            onCheckedChange={field.onChange}
          />
          <label htmlFor={id}>{label}</label>
        </div>
      )}
    />
  );
}
