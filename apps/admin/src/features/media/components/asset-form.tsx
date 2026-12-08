import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetUpdate, type Asset } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FormProvider, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, useToast } from '../../../shared/ui';
import { mediaMessages as m } from '../lib/messages';
import { parseTags } from './bulk-dialogs';
import { refreshAssets } from './delete-dialog';

/** §12.2 form fields; limits are the contract's (`asset.update`). */
const formSchema = z.object({
  name: z.string().trim().min(1).max(255),
  seo_filename: z
    .string()
    .trim()
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  alt: z.string().max(512),
  decorative: z.boolean(),
  title: z.string().max(255),
  caption: z.string().max(1000),
  description: z.string().max(5000),
  tags: z.string().max(4000),
  visibility: z.enum(['public', 'private']),
  external_reference: z.string().max(255),
});
type FormValues = z.infer<typeof formSchema>;

function toValues(asset: Asset): FormValues {
  return {
    name: asset.name,
    seo_filename: asset.seo_filename,
    alt: asset.alt ?? '',
    decorative: asset.alt === '',
    title: asset.title ?? '',
    caption: asset.caption ?? '',
    description: asset.description ?? '',
    tags: asset.tags.join(', '),
    visibility: asset.visibility,
    external_reference: asset.external_reference ?? '',
  };
}

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

type AssetFormProps = {
  api: ApiClientOptions;
  asset: Asset;
  canWrite: boolean;
  /** The drawer shows the short form: name, alt, tags, visibility. */
  compact?: boolean;
};

/** Edits the descriptive fields of one asset with `asset.update` and `expected_version`. */
export function AssetForm({ api, asset, canWrite, compact = false }: AssetFormProps) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toValues(asset),
  });
  const decorative = useWatch({ control: form.control, name: 'decorative' });
  const alt = useWatch({ control: form.control, name: 'alt' });
  const save = useMutation({
    mutationFn: (values: FormValues) =>
      callOperation(api, assetUpdate, {
        id: asset.id,
        expected_version: asset.version,
        name: values.name.trim(),
        seo_filename: values.seo_filename.trim(),
        // BR-F09-82: an explicit empty alt marks a decorative image; an empty field is "missing".
        alt: values.decorative ? '' : orNull(values.alt),
        tags: parseTags(values.tags),
        visibility: values.visibility,
        ...(compact
          ? {}
          : {
              title: orNull(values.title),
              caption: orNull(values.caption),
              description: orNull(values.description),
              external_reference: orNull(values.external_reference),
            }),
      }),
    onSuccess: async (next) => {
      form.reset(toValues(next));
      await refreshAssets(queryClient);
      toast.show({ message: t(m.saved) });
    },
  });
  const isImage = asset.kind === 'image' || asset.kind === 'spin_360';
  return (
    <FormProvider {...form}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void form.handleSubmit((values) => {
            save.mutate(values);
          })(event);
        }}
      >
        <TextField name="name" label={t(m.name)} disabled={!canWrite} />
        {compact ? null : (
          <TextField name="seo_filename" label={t(m.seoFilename)} disabled={!canWrite} mono />
        )}
        {isImage ? (
          <>
            <TextField
              name="alt"
              label={t(m.alt)}
              multiline
              disabled={!canWrite || decorative}
              hint={t(m.altCounter, { count: alt.length })}
            />
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={decorative}
                disabled={!canWrite}
                onCheckedChange={(checked) => {
                  form.setValue('decorative', checked, { shouldDirty: true });
                }}
              />
              {t(m.decorative)}
            </label>
          </>
        ) : null}
        {compact ? null : (
          <>
            <TextField name="title" label={t(m.titleField)} disabled={!canWrite} />
            <TextField name="caption" label={t(m.caption)} multiline disabled={!canWrite} />
            <TextField name="description" label={t(m.description)} multiline disabled={!canWrite} />
          </>
        )}
        <TextField name="tags" label={t(m.tags)} disabled={!canWrite} />
        <SelectField
          name="visibility"
          label={t(m.visibilityField)}
          disabled={!canWrite}
          options={[
            { value: 'public', label: t(m.visibility.public) },
            { value: 'private', label: t(m.visibility.private) },
          ]}
        />
        {compact ? null : (
          <TextField
            name="external_reference"
            label={t(m.externalReference)}
            disabled={!canWrite}
            mono
          />
        )}
        {save.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.saveFailed, {
              code: save.error instanceof ApiRequestError ? (save.error.code ?? '') : '',
            })}
          </p>
        ) : null}
        {canWrite ? (
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              disabled={!form.formState.isDirty || save.isPending}
            >
              {t(m.save)}
            </Button>
          </div>
        ) : null}
      </form>
    </FormProvider>
  );
}
