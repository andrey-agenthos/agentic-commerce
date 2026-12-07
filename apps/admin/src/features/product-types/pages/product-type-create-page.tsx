import { callOperation } from '@commerce/api-client';
import {
  PRODUCT_TYPE_KIND_VALUES,
  attributeCreate,
  productTypeCreate,
  type ProductType,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { attributesBySlugQuery, errorText } from '../../attributes';
import { useT } from '../../../shared/i18n';
import { Button, Input, PageHeader, RadioGroup, RadioGroupItem, Switch } from '../../../shared/ui';
import { productTypesMessages as m } from '../lib/messages';
import { TEMPLATES, templateOf, type Template } from '../lib/templates';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/product-types/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

function useCreate() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async (build: () => Promise<ProductType>) => {
    setBusy(true);
    setProblem(null);
    try {
      const created = await build();
      void queryClient.invalidateQueries({ queryKey: ['product_type.list'] });
      void router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/product-types/$productTypeId',
        params: { ...params, productTypeId: created.id },
      });
    } catch (error) {
      setProblem(errorText(error, t(m.createPage.failed)));
    } finally {
      setBusy(false);
    }
  };
  return { client, environmentId, api, busy, problem, create };
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="text-bad-fg text-sm">
      {text}
    </p>
  ) : null;
}

/** Name, kind and "has variants"; everything else is set in the editor (§12.5). */
function BlankForm() {
  const t = useT();
  const kindId = useId();
  const { client, busy, problem, create } = useCreate();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProductType['kind']>('standard');
  const [hasVariants, setHasVariants] = useState(true);
  return (
    <form
      noValidate
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() === '') {
          return;
        }
        void create(() =>
          callOperation(client, productTypeCreate, {
            name: name.trim(),
            kind,
            has_variants: hasVariants,
          }),
        );
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="type-name" className="text-sm font-medium">
          {t(m.fields.name)}
        </label>
        <Input
          id="type-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <span id={kindId} className="text-sm font-medium">
          {t(m.fields.kind)}
        </span>
        <RadioGroup
          aria-labelledby={kindId}
          value={kind}
          onValueChange={(next) => {
            setKind(next as ProductType['kind']);
          }}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {PRODUCT_TYPE_KIND_VALUES.map((value) => (
            <div key={value} className="border-border flex items-start gap-2 rounded-md border p-2">
              <RadioGroupItem id={`kind-${value}`} value={value} />
              <label htmlFor={`kind-${value}`} className="flex flex-col">
                <span className="text-sm font-medium">{t(m.kinds[value])}</span>
                <span className="text-muted-fg text-xs">{t(m.kindHints[value])}</span>
              </label>
            </div>
          ))}
        </RadioGroup>
      </div>
      <div className="flex items-center gap-3">
        <Switch id="type-has-variants" checked={hasVariants} onCheckedChange={setHasVariants} />
        <label htmlFor="type-has-variants" className="text-sm font-medium">
          {t(m.fields.hasVariants)}
        </label>
      </div>
      <Problem text={problem} />
      <div>
        <Button type="submit" variant="primary" disabled={busy || name.trim() === ''}>
          {t(m.createPage.submit)}
        </Button>
      </div>
    </form>
  );
}

function TemplatePicker({ onPick }: { onPick: (key: string) => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-fg text-sm">{t(m.templates.pick)}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {TEMPLATES.map((template) => (
          <Button
            key={template.key}
            className="h-auto flex-col items-start gap-1 p-3 text-left"
            onClick={() => {
              onPick(template.key);
            }}
          >
            <span className="font-medium">{t(m.templates.names[template.key])}</span>
            <span className="text-muted-fg text-xs font-normal">
              {template.attributes
                .map((attribute) => t(m.templates.attributes[attribute.name]))
                .join(', ')}
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * The template preview (§12.5): which attributes will be created and which reused (matched by
 * slug), then create the missing attributes and the type with `slug:` references.
 */
function TemplatePreview({ template }: { template: Template }) {
  const t = useT();
  const { client, api, environmentId, busy, problem, create } = useCreate();
  const [name, setName] = useState(() => t(m.templates.names[template.key]));
  const slugs = template.attributes.map((attribute) => attribute.slug);
  const existing = useQuery(attributesBySlugQuery(api, environmentId, slugs));
  const found = new Set((existing.data ?? []).map((attribute) => attribute.slug));
  const missing = template.attributes.filter((attribute) => !found.has(attribute.slug));
  const reused = template.attributes.filter((attribute) => found.has(attribute.slug));
  const labelOf = (attribute: Template['attributes'][number]) =>
    t(m.templates.attributes[attribute.name]);
  const reference = (attribute: Template['attributes'][number]) => ({
    attribute: `slug:${attribute.slug}`,
    ...(attribute.option === true ? { is_variant_selection: true } : {}),
  });
  const submit = () =>
    create(async () => {
      for (const attribute of missing) {
        await callOperation(client, attributeCreate, {
          attribute_type: 'product_type',
          input_type: attribute.input_type,
          name: labelOf(attribute),
          slug: attribute.slug,
          ...(attribute.unit_system ? { unit_system: attribute.unit_system } : {}),
          ...(attribute.unit ? { unit: attribute.unit } : {}),
        });
      }
      return callOperation(client, productTypeCreate, {
        name: name.trim(),
        kind: template.kind,
        has_variants: template.has_variants,
        ...(template.variant_name_template
          ? { variant_name_template: template.variant_name_template }
          : {}),
        product_attributes: template.attributes
          .filter((attribute) => attribute.level === 'product')
          .map((attribute) => ({ attribute: `slug:${attribute.slug}` })),
        variant_attributes: template.attributes
          .filter((attribute) => attribute.level === 'variant')
          .map(reference),
      });
    });
  const list = (
    title: string,
    entries: readonly Template['attributes'][number][],
    testId: string,
  ) =>
    entries.length === 0 ? null : (
      <section className="flex flex-col gap-1" data-testid={testId}>
        <h2 className="text-sm font-medium">{title}</h2>
        <ul className="text-sm">
          {entries.map((attribute) => (
            <li key={attribute.slug} className="flex gap-2">
              <span>{labelOf(attribute)}</span>
              <span className="text-muted-fg font-mono text-xs">{attribute.slug}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="template-name" className="text-sm font-medium">
          {t(m.fields.name)}
        </label>
        <Input
          id="template-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      {existing.isSuccess ? (
        <>
          {list(t(m.templates.willCreate), missing, 'template-create')}
          {list(t(m.templates.willReuse), reused, 'template-reuse')}
        </>
      ) : null}
      <Problem text={problem} />
      <div>
        <Button
          variant="primary"
          disabled={busy || !existing.isSuccess || name.trim() === ''}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.templates.create)}
        </Button>
      </div>
    </div>
  );
}

/** `/product-types/new`: blank, the template picker (`?template=pick`) or a template preview. */
export function ProductTypeCreatePage() {
  const t = useT();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const template = templateOf(search.template);
  const title =
    search.template === 'pick'
      ? t(m.templates.title)
      : template
        ? t(m.templates.previewTitle, { name: t(m.templates.names[template.key]) })
        : t(m.createPage.title);
  return (
    <>
      <PageHeader title={title} />
      <div className="p-6">
        {search.template === 'pick' ? (
          <TemplatePicker
            onPick={(key) => {
              void navigate({ search: { template: key } });
            }}
          />
        ) : template ? (
          <TemplatePreview key={template.key} template={template} />
        ) : (
          <BlankForm />
        )}
      </div>
    </>
  );
}
