import type { ApiClientOptions } from '@commerce/api-client';
import {
  Controller,
  useWatch,
  type Control,
  type FieldPath,
  type FieldPathValue,
  type FieldValues,
} from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { TokenField } from '../../../shared/inputs';
import { SettingsField, SettingsSwitch } from '../../../shared/settings';
import { Input, Textarea } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';
import type { SeoValues } from '../lib/seo-form';
import { exampleOf, tokensOf, type SeoToken } from '../lib/seo-tokens';

/** What every tab of the SEO settings gets. */
export type SeoTabProps = {
  control: Control<SeoValues>;
  client: ApiClientOptions;
  disabled: boolean;
};

type PathIn<T extends FieldValues, V, K extends FieldPath<T> = FieldPath<T>> = K extends unknown
  ? FieldPathValue<T, K> extends V
    ? K
    : never
  : never;
/** The fields with a value of type V, those of a channel included. */
type Path<V> =
  PathIn<SeoValues, V> | `channels.${string}.${PathIn<SeoValues['channels'][string], V>}`;

type FieldProps<V> = {
  control: Control<SeoValues>;
  name: Path<V>;
  label: string;
  help?: string;
};

const idOf = (name: string) => `seo-${name.replaceAll('.', '-')}`;

export function SeoText({
  control,
  name,
  label,
  help,
  rows,
  ...input
}: FieldProps<string> & {
  /** More than one line. */
  rows?: number;
  placeholder?: string;
  maxLength?: number;
  className?: string;
  type?: 'url';
  inputMode?: 'numeric';
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <SettingsField id={idOf(name)} label={label} help={help}>
          {(props) =>
            rows === undefined ? (
              <Input {...props} {...input} {...field} value={field.value} />
            ) : (
              <Textarea
                {...props}
                rows={rows}
                placeholder={input.placeholder}
                maxLength={input.maxLength}
                className={input.className}
                {...field}
                value={field.value}
              />
            )
          }
        </SettingsField>
      )}
    />
  );
}

export function SeoSwitch({
  control,
  name,
  label,
  help,
  disabled,
}: FieldProps<boolean> & { disabled: boolean }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <SettingsSwitch
          id={idOf(name)}
          label={label}
          {...(help === undefined ? {} : { help })}
          checked={field.value}
          disabled={disabled}
          onCheckedChange={field.onChange}
        />
      )}
    />
  );
}

/** A template with its placeholders as buttons and the result for sample content under it. */
export function SeoTemplate({
  control,
  name,
  label,
  help,
  tokens,
  disabled,
  rows,
  maxLength,
  className,
  example = true,
}: FieldProps<string> & {
  tokens: readonly SeoToken[];
  disabled: boolean;
  rows?: number;
  maxLength?: number;
  className?: string;
  example?: boolean;
}) {
  const t = useT();
  const value = useWatch<SeoValues, Path<string>>({ control, name });
  return (
    <div className="flex flex-col gap-2">
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <SettingsField id={idOf(name)} label={label} help={help}>
            {(props) => (
              <TokenField
                {...props}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                tokens={tokensOf(tokens, t)}
                disabled={disabled}
                multiline={rows !== undefined}
                {...(maxLength === undefined ? {} : { maxLength })}
                {...(className === undefined ? {} : { className })}
              />
            )}
          </SettingsField>
        )}
      />
      {example && value.trim() !== '' ? (
        <p className="bg-subtle rounded-md px-3 py-2 text-xs break-words">
          {t(contentMessages.seo.tokens.example, { value: exampleOf(value, t) })}
        </p>
      ) : null}
    </div>
  );
}
