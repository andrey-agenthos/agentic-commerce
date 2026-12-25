import { callOperation } from '@commerce/api-client';
import { categoryUpdate, seoSettingsPreviewTitle, type Category } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { CheckboxField, Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { ImageField } from '../../../shared/inputs';
import { Button, Input, Textarea, useToast } from '../../../shared/ui';
import { useCategoryAccess } from '../hooks/use-categories';
import { problemText } from '../lib/errors';
import { categoryMessages as m } from '../lib/messages';

type Values = {
  title: string;
  description: string;
  keywords: string;
  image: string | null;
  canonical: string;
  noindex: boolean;
  structured: string;
};

function valuesOf({ seo }: Category): Values {
  return {
    title: seo.title ?? '',
    description: seo.description ?? '',
    keywords: seo.keywords.join(', '),
    image: seo.og_image_asset_id,
    canonical: seo.canonical_url ?? '',
    noindex: seo.noindex,
    structured:
      seo.structured_data_overrides === null
        ? ''
        : JSON.stringify(seo.structured_data_overrides, null, 2),
  };
}

/** The JSON object of the text; null when empty, undefined when it is not one. */
function objectOf(text: string): Record<string, unknown> | null | undefined {
  if (text.trim() === '') return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const orNull = (text: string) => (text.trim() === '' ? null : text.trim());

/** §12.2.5: the texts for search engines and the category as a search result. */
export function CategorySeo({ category }: { category: Category }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { client, environmentId, dashboard, canWrite, allowed } = useCategoryAccess();
  const [problem, setProblem] = useState<string | null>(null);
  const { control, handleSubmit, formState } = useForm<Values>({
    defaultValues: valuesOf(category),
  });
  const [title, description] = useWatch({ control, name: ['title', 'description'] });
  const channel = dashboard.channels[0]?.id;
  // What the shop makes of a category without texts of its own: the title template.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  const preview = useQuery({
    queryKey: ['seo_settings.preview_title', environmentId, category.id, category.version, channel],
    enabled: channel !== undefined && allowed('seo:read'),
    queryFn: () =>
      callOperation(client, seoSettingsPreviewTitle, {
        entity: { type: 'category', id: category.id },
        channel_id: channel ?? '',
      }),
  });
  const saved = preview.data;
  const shown = {
    title: title.trim() || (category.seo.title === null ? saved?.title : null) || category.name,
    description:
      description.trim() || (category.seo.description === null ? saved?.description : null) || '',
  };
  const disabled = !canWrite;

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation(client, categoryUpdate, {
        id: category.id,
        expected_version: category.version,
        seo_title: orNull(values.title),
        seo_description: orNull(values.description),
        seo_keywords: values.keywords
          .split(',')
          .map((keyword) => keyword.trim())
          .filter((keyword) => keyword !== ''),
        og_image_asset_id: values.image,
        canonical_url: orNull(values.canonical),
        noindex: values.noindex,
        structured_data_overrides: objectOf(values.structured) ?? null,
      });
      await queryClient.invalidateQueries();
      toast.show({ message: t(m.seo.saved, { name: category.name }) });
    } catch (error) {
      setProblem(problemText(error, t(m.form.failed)));
    }
  });

  return (
    <form
      aria-label={t(m.tabs.seo)}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <section
        aria-label={t(m.seo.snippet)}
        className="border-border flex flex-col gap-0.5 rounded-md border p-3"
      >
        <span className="text-muted-fg num text-xs">{category.slug_path}</span>
        <span className="text-info-fg text-base break-words">{shown.title}</span>
        <span className="text-muted-fg text-sm break-words">
          {shown.description === '' ? t(m.seo.noDescription) : shown.description}
        </span>
      </section>
      <Controller
        control={control}
        name="title"
        render={({ field }) => (
          <Field
            id="category-seo-title"
            label={t(m.seo.title)}
            hint={t(m.seo.titleHint, { count: field.value.length })}
          >
            <Input id="category-seo-title" maxLength={70} disabled={disabled} {...field} />
          </Field>
        )}
      />
      <Controller
        control={control}
        name="description"
        render={({ field }) => (
          <Field
            id="category-seo-description"
            label={t(m.seo.description)}
            hint={t(m.seo.descriptionHint, { count: field.value.length })}
          >
            <Textarea
              id="category-seo-description"
              rows={3}
              maxLength={300}
              disabled={disabled}
              {...field}
            />
          </Field>
        )}
      />
      <Controller
        control={control}
        name="keywords"
        render={({ field }) => (
          <Field id="category-keywords" label={t(m.seo.keywords)} hint={t(m.seo.keywordsHint)}>
            <Input id="category-keywords" disabled={disabled} {...field} />
          </Field>
        )}
      />
      <Controller
        control={control}
        name="image"
        render={({ field }) => (
          <ImageField
            label={t(m.seo.image)}
            help={t(m.seo.imageHint)}
            client={client}
            value={field.value}
            onChange={field.onChange}
            disabled={disabled}
            minWidth={600}
            minHeight={315}
          />
        )}
      />
      <Controller
        control={control}
        name="canonical"
        render={({ field }) => (
          <Field id="category-canonical" label={t(m.seo.canonical)} hint={t(m.seo.canonicalHint)}>
            <Input id="category-canonical" className="num" disabled={disabled} {...field} />
          </Field>
        )}
      />
      <CheckboxField
        control={control}
        name="noindex"
        label={t(m.seo.noindex)}
        disabled={disabled}
      />
      <Controller
        control={control}
        name="structured"
        rules={{
          validate: (text) => objectOf(text) !== undefined || t(m.seo.structuredInvalid),
        }}
        render={({ field, fieldState }) => (
          <Field
            id="category-structured"
            label={t(m.seo.structured)}
            hint={t(m.seo.structuredHint)}
          >
            <Textarea
              id="category-structured"
              className="font-mono"
              rows={field.value === '' ? 2 : 8}
              disabled={disabled}
              aria-invalid={fieldState.error ? true : undefined}
              {...field}
            />
            {fieldState.error ? (
              <p role="alert" className="text-bad-fg text-xs">
                {fieldState.error.message}
              </p>
            ) : null}
          </Field>
        )}
      />
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
      {canWrite ? (
        <Button
          type="submit"
          variant="primary"
          className="self-start"
          disabled={!formState.isDirty || formState.isSubmitting}
        >
          {t(m.detail.save)}
        </Button>
      ) : null}
    </form>
  );
}
