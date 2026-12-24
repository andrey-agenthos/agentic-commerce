import { ApiRequestError, callOperation } from '@commerce/api-client';
import { tagCreate, tagDelete, tagUpdate, type Tag } from '@commerce/contracts';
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
import { tagQuery } from '../api/queries';
import { tagsMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Values = { name: string; slug: string; is_public: boolean };

type TagSurfacesProps = {
  /** The open tag's id, `new` for the create dialog, or nothing (F25 §12.8.1). */
  item: string | undefined;
  /** `1` while the edit dialog is open over the tag's sheet. */
  edit: string | undefined;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onEdit: (id: string) => void;
  onCloseForm: () => void;
  onOpenItem: (id: string) => void;
};

/** What a tag row opens: a read-only side sheet with Edit, and a centred dialog for create and edit. */
export function TagDrawer({ item, edit, canWrite, canDelete, ...handlers }: TagSurfacesProps) {
  const viewId = item !== undefined && item !== 'new' ? item : undefined;
  const formTarget =
    item === 'new' ? (canWrite ? 'new' : undefined) : edit === '1' && canWrite ? viewId : undefined;
  const sheet = useRetained(viewId);
  const form = useRetained(formTarget);
  return (
    <>
      {sheet.value === undefined ? null : (
        <TagSheet
          key={sheet.gen}
          id={sheet.value}
          open={sheet.open}
          canWrite={canWrite}
          onClose={handlers.onClose}
          onEdit={handlers.onEdit}
        />
      )}
      {form.value === undefined ? null : (
        <TagFormDialog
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

function TagSheet({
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
  const { data: tag, isError } = useQuery(tagQuery(api, environmentId, id));
  return (
    <DetailSheet
      open={open}
      title={tag?.name ?? t(m.detail.title)}
      size="sm"
      loading={tag === undefined && !isError}
      failed={tag === undefined && isError}
      onEdit={
        canWrite
          ? () => {
              onEdit(id);
            }
          : undefined
      }
      onClose={onClose}
    >
      {tag ? (
        <DetailList
          rows={[
            { label: t(m.form.name), value: tag.name },
            { label: t(m.form.slug), value: <span className="num">{tag.slug}</span> },
            {
              label: t(m.columns.public),
              value: t(tag.is_public ? formMessages.yes : formMessages.no),
            },
            {
              label: t(m.columns.products),
              value: <span className="num">{format.number(tag.product_count)}</span>,
            },
          ]}
        />
      ) : null}
    </DetailSheet>
  );
}

function TagFormDialog({
  target,
  open,
  ...rest
}: {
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
  const { data: tag } = useQuery({
    ...tagQuery(api, environmentId, creating ? '' : target),
    enabled: !creating,
  });
  if (!creating && !tag) return null;
  return <TagForm tag={creating ? null : (tag ?? null)} open={open} {...rest} />;
}

function TagForm({
  tag,
  open,
  canWrite,
  canDelete,
  onClose,
  onCloseForm,
  onOpenItem,
  onCreated,
  initialName,
}: {
  tag: Tag | null;
  open: boolean;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onCloseForm: () => void;
  onOpenItem?: (id: string) => void;
  /** Create dialog over another page (F25 §12.8.2): gets the new tag. */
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
  const { register, handleSubmit, reset, formState, control } = useForm<Values>({
    defaultValues: {
      name: tag?.name ?? initialName ?? '',
      slug: tag?.slug ?? '',
      is_public: tag?.is_public ?? false,
    },
  });

  const save = handleSubmit(async (values) => {
    setProblem(null);
    try {
      if (tag === null) {
        const created = await callOperation(client, tagCreate, {
          name: values.name.trim(),
          is_public: values.is_public,
          ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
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
        await callOperation(client, tagUpdate, {
          id: tag.id,
          expected_version: tag.version,
          name: values.name.trim(),
          slug: values.slug.trim(),
          is_public: values.is_public,
        });
        await queryClient.invalidateQueries();
        onCloseForm();
        toast.show({ message: t(m.toast.saved, { name: values.name.trim() }) });
      }
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  });

  const remove = async () => {
    if (tag === null) return;
    try {
      await callOperation(client, tagDelete, { id: tag.id });
      await queryClient.invalidateQueries();
      setConfirming(false);
      onClose();
      toast.show({ message: t(m.toast.deleted, { name: tag.name }) });
    } catch {
      setConfirming(false);
      setProblem(t(m.detail.deleteFailed));
    }
  };

  const disabled = !canWrite;
  return (
    <>
      <EntitySurface
        open={open}
        title={tag === null ? t(m.createTitle) : tag.name}
        mode={tag === null ? 'create' : 'edit'}
        formId="tag-form"
        canWrite={canWrite}
        dirty={formState.isDirty}
        submitting={formState.isSubmitting}
        onClose={onCloseForm}
        onReset={() => {
          reset();
        }}
        deleteAction={
          tag && canDelete
            ? {
                label: t(m.detail.delete),
                onSelect: () => {
                  setConfirming(true);
                },
              }
            : undefined
        }
      >
        <form
          id="tag-form"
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
          <Field id="tag-name" label={t(m.form.name)}>
            <Input
              id="tag-name"
              type="text"
              disabled={disabled}
              {...register('name', { required: true })}
            />
          </Field>
          <Field id="tag-slug" label={t(m.form.slug)} hint={t(m.form.slugHint)}>
            <Input id="tag-slug" type="text" disabled={disabled} {...register('slug')} />
          </Field>
          <CheckboxField
            control={control}
            name="is_public"
            label={t(m.form.public)}
            disabled={disabled}
          />
        </form>
      </EntitySurface>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        description={t(m.detail.deleteBody)}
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
              void remove();
            }}
          >
            {t(m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/**
 * F25 §12.8.2 (BR-F25-56): the tag form as a create dialog over another page, for entity
 * pickers. `onCreated` gets the new tag; the page underneath keeps its state. The caller
 * offers it only with `tags:write`.
 */
export function CreateTagDialog({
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
    <TagForm
      tag={null}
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
