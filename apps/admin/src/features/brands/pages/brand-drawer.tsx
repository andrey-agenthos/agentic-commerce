import { ApiRequestError, callOperation } from '@commerce/api-client';
import { brandCreate, brandDelete, brandUpdate, type Brand } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  CheckboxField,
  DetailList,
  DetailSheet,
  EntitySurface,
  Field,
  formMessages,
} from '../../../shared/form';
import { useRetained } from '../../../shared/hooks/use-retained';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, useToast } from '../../../shared/ui';
import { brandQuery } from '../api/queries';
import { brandsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = {
  name: string;
  slug: string;
  website_url: string;
  country_of_origin: string;
  is_visible: boolean;
  is_featured: boolean;
};

type BrandSurfacesProps = {
  /** The open brand's id, `new` for the create dialog, or nothing (F25 §12.8.1). */
  item: string | undefined;
  /** `1` while the edit dialog is open over the brand's sheet. */
  edit: string | undefined;
  canWrite: boolean;
  canDelete: boolean;
  /** Closes the sheet and any dialog. */
  onClose: () => void;
  /** Opens the edit dialog over the sheet. */
  onEdit: (id: string) => void;
  /** Closes the dialog and leaves the sheet (or the list, after a create). */
  onCloseForm: () => void;
  /** Opens another brand's sheet (the "View" link of the create toast). */
  onOpenItem: (id: string) => void;
};

/**
 * What a brand row opens: a read-only side sheet with an Edit button, and a centred dialog for the
 * create and edit form (F25 §12.8.1). Both stay mounted while they play their exit motion.
 */
export function BrandDrawer({ item, edit, canWrite, canDelete, ...handlers }: BrandSurfacesProps) {
  const viewId = item !== undefined && item !== 'new' ? item : undefined;
  const formTarget =
    item === 'new' ? (canWrite ? 'new' : undefined) : edit === '1' && canWrite ? viewId : undefined;
  const sheet = useRetained(viewId);
  const form = useRetained(formTarget);
  return (
    <>
      {sheet.value === undefined ? null : (
        <BrandSheet
          key={sheet.gen}
          id={sheet.value}
          open={sheet.open}
          canWrite={canWrite}
          onClose={handlers.onClose}
          onEdit={handlers.onEdit}
        />
      )}
      {form.value === undefined ? null : (
        <BrandFormDialog
          key={form.gen}
          target={form.value}
          open={form.open}
          canWrite={canWrite}
          canDelete={canDelete}
          onClose={handlers.onClose}
          onCloseForm={handlers.onCloseForm}
          onOpenItem={handlers.onOpenItem}
        />
      )}
    </>
  );
}

function BrandSheet({
  id,
  open,
  canWrite,
  onClose,
  onEdit,
}: {
  id: string;
  open: boolean;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (id: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: brand, isError } = useQuery(brandQuery(api, environmentId, id));
  const yesNo = (value: boolean) => t(value ? formMessages.yes : formMessages.no);
  return (
    <DetailSheet
      open={open}
      title={brand?.name ?? t(m.detail.title)}
      size="md"
      loading={brand === undefined && !isError}
      failed={brand === undefined && isError}
      onEdit={
        canWrite
          ? () => {
              onEdit(id);
            }
          : undefined
      }
      onClose={onClose}
    >
      {brand ? (
        <div className="flex flex-col gap-4">
          {brand.warnings.length > 0 ? (
            <p role="status" className="text-warn-fg text-sm">
              {t(m.detail.warningGpsr)}
            </p>
          ) : null}
          <DetailList
            rows={[
              { label: t(m.form.name), value: brand.name },
              { label: t(m.form.slug), value: <span className="num">{brand.slug}</span> },
              { label: t(m.form.website), value: brand.website_url ?? t(formMessages.none) },
              {
                label: t(m.form.country),
                value: brand.country_of_origin ?? t(formMessages.none),
              },
              { label: t(m.form.visible), value: yesNo(brand.is_visible) },
              { label: t(m.form.featured), value: yesNo(brand.is_featured) },
              {
                label: t(m.columns.products),
                value: <span className="num">{format.number(brand.product_count)}</span>,
              },
            ]}
          />
        </div>
      ) : null}
    </DetailSheet>
  );
}

function BrandFormDialog({
  target,
  open,
  canWrite,
  canDelete,
  onClose,
  onCloseForm,
  onOpenItem,
}: {
  /** A brand id, or `new`. */
  target: string;
  open: boolean;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onCloseForm: () => void;
  onOpenItem: (id: string) => void;
}) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = target === 'new';
  const { data: brand } = useQuery({
    ...brandQuery(api, environmentId, creating ? '' : target),
    enabled: !creating,
  });
  if (!creating && !brand) return null;
  return (
    <BrandForm
      brand={creating ? null : (brand ?? null)}
      open={open}
      canWrite={canWrite}
      canDelete={canDelete}
      onClose={onClose}
      onCloseForm={onCloseForm}
      onOpenItem={onOpenItem}
    />
  );
}

function BrandForm({
  brand,
  open,
  canWrite,
  canDelete,
  onClose,
  onCloseForm,
  onOpenItem,
  onCreated,
  initialName,
}: {
  brand: Brand | null;
  open: boolean;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onCloseForm: () => void;
  onOpenItem?: (id: string) => void;
  /** Create dialog over another page (F25 §12.8.2): gets the new brand. */
  onCreated?: (created: { id: string; name: string }) => void;
  initialName?: string;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [inUse, setInUse] = useState(false);
  const { register, handleSubmit, reset, formState, control } = useForm<Values>({
    defaultValues: {
      name: brand?.name ?? initialName ?? '',
      slug: brand?.slug ?? '',
      website_url: brand?.website_url ?? '',
      country_of_origin: brand?.country_of_origin ?? '',
      is_visible: brand?.is_visible ?? true,
      is_featured: brand?.is_featured ?? false,
    },
  });

  const failure = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
  };

  const save = handleSubmit(async (values) => {
    setProblem(null);
    const optional = (text: string) => (text.trim() === '' ? null : text.trim());
    try {
      if (brand === null) {
        const created = await callOperation(client, brandCreate, {
          name: values.name.trim(),
          ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
          website_url: optional(values.website_url),
          country_of_origin: optional(values.country_of_origin),
          is_visible: values.is_visible,
          is_featured: values.is_featured,
        });
        await queryClient.invalidateQueries();
        onCloseForm();
        onCreated?.(created);
        toast.show({
          message: t(m.toast.created, { name: created.name }),
          ...(onOpenItem && !onCreated
            ? {
                action: {
                  label: t(m.toast.view, { name: created.name }),
                  onSelect: () => {
                    onOpenItem(created.id);
                  },
                },
                durationMs: 10_000,
              }
            : {}),
        });
      } else {
        await callOperation(client, brandUpdate, {
          id: brand.id,
          expected_version: brand.version,
          name: values.name.trim(),
          slug: values.slug.trim(),
          website_url: optional(values.website_url),
          country_of_origin: optional(values.country_of_origin),
          is_visible: values.is_visible,
          is_featured: values.is_featured,
        });
        await queryClient.invalidateQueries();
        onCloseForm();
        toast.show({ message: t(m.toast.saved, { name: values.name.trim() }) });
      }
    } catch (error) {
      failure(error);
    }
  });

  const remove = async (force: boolean) => {
    if (brand === null) return;
    try {
      await callOperation(client, brandDelete, { id: brand.id, ...(force ? { force: true } : {}) });
      await queryClient.invalidateQueries();
      setConfirming(false);
      onClose();
      toast.show({ message: t(m.toast.deleted, { name: brand.name }) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'DEPENDENCY') setInUse(true);
      else {
        setConfirming(false);
        setProblem(t(m.detail.deleteFailed));
      }
    }
  };

  const disabled = !canWrite;
  return (
    <>
      <EntitySurface
        open={open}
        title={brand === null ? t(m.createTitle) : brand.name}
        mode={brand === null ? 'create' : 'edit'}
        formId="brand-form"
        canWrite={canWrite}
        dirty={formState.isDirty}
        submitting={formState.isSubmitting}
        onClose={onCloseForm}
        onReset={() => {
          reset();
        }}
        deleteAction={
          brand && canDelete
            ? {
                label: t(m.detail.delete),
                onSelect: () => {
                  setInUse(false);
                  setConfirming(true);
                },
              }
            : undefined
        }
      >
        <form
          id="brand-form"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            // A dialog over another form: its submit must not reach that form (FE-48b).
            event.stopPropagation();
            void save(event);
          }}
        >
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          <Field id="brand-name" label={t(m.form.name)}>
            <Input
              id="brand-name"
              type="text"
              disabled={disabled}
              {...register('name', { required: true })}
            />
          </Field>
          <Field id="brand-slug" label={t(m.form.slug)} hint={t(m.form.slugHint)}>
            <Input id="brand-slug" type="text" disabled={disabled} {...register('slug')} />
          </Field>
          <Field id="brand-website" label={t(m.form.website)}>
            <Input id="brand-website" type="url" disabled={disabled} {...register('website_url')} />
          </Field>
          <Field id="brand-country" label={t(m.form.country)}>
            <Input
              id="brand-country"
              type="text"
              maxLength={2}
              disabled={disabled}
              {...register('country_of_origin')}
            />
          </Field>
          <CheckboxField
            control={control}
            name="is_visible"
            label={t(m.form.visible)}
            disabled={disabled}
          />
          <CheckboxField
            control={control}
            name="is_featured"
            label={t(m.form.featured)}
            disabled={disabled}
          />
        </form>
      </EntitySurface>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        description={inUse ? t(m.detail.inUse) : t(m.detail.deleteBody)}
      >
        <div className="flex justify-end gap-2">
          <Button
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void remove(inUse);
            }}
          >
            {t(inUse ? m.detail.forceDelete : m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/**
 * F25 §12.8.2 (BR-F25-56): the brand form as a create dialog over another page, for entity
 * pickers. `onCreated` gets the new brand; the page underneath keeps its state. The caller
 * offers it only with `brands:write`.
 */
export function CreateBrandDialog({
  open,
  initialName,
  onCreated,
  onClose,
}: {
  open: boolean;
  initialName?: string;
  onCreated: (created: { id: string; name: string }) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <BrandForm
      brand={null}
      open
      canWrite
      canDelete={false}
      {...(initialName === undefined ? {} : { initialName })}
      onCreated={onCreated}
      onClose={onClose}
      onCloseForm={onClose}
    />
  );
}
