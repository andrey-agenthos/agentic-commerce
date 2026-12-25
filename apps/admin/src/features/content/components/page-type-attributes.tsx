import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  INPUT_TYPE_VALUES,
  PAGE_TYPE_ATTRIBUTE_LIMITS,
  PAGE_TYPE_ROLE_VALUES,
  attributeCreate,
  pageTypeAssignAttributes,
  pageTypeReorderAttributes,
  pageTypeUnassignAttributes,
  pageTypeUpdate,
  type Attribute,
  type PageType,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useState } from 'react';
import { INPUT_TYPE_ICONS, attributeGroupsQuery, attributesMessages } from '../../attributes';
import { useT } from '../../../shared/i18n';
import { Button, Combobox, ConfirmDialog, Dialog, Select, Switch } from '../../../shared/ui';
import { pageAttributesQuery, pageTypeQuery } from '../api/queries';
import { contentMessages } from '../lib/messages';

const m = contentMessages.types.attributes;

type Assigned = PageType['attributes'][number];
type Role = (typeof PAGE_TYPE_ROLE_VALUES)[number];
type InputType = (typeof INPUT_TYPE_VALUES)[number];
type Client = ApiClientOptions & { environmentId: string };

/** F21 §5.1.1: the input types an attribute needs to play a role. */
const ROLE_TYPES: Record<Role, readonly InputType[]> = {
  image: ['file'],
  author: ['reference'],
  date_published: ['date', 'date_time'],
  date_modified: ['date', 'date_time'],
  tags: ['multiselect'],
  category: ['dropdown'],
  reading_time: ['numeric'],
  address_street: ['plain_text', 'dropdown'],
  address_city: ['plain_text', 'dropdown'],
  address_postal_code: ['plain_text', 'dropdown'],
  address_country: ['plain_text', 'dropdown'],
  address_region: ['plain_text', 'dropdown'],
  geo_latitude: ['numeric'],
  geo_longitude: ['numeric'],
  telephone: ['plain_text'],
  opening_hours: ['plain_text'],
  photos: ['file'],
  job_title: ['plain_text'],
  bio: ['rich_text', 'plain_text'],
  applies_to: ['reference'],
};

/** The attributes of a content model (F21 §12.2 Attributes card), in a dialog; each change saves. */
export function PageTypeAttributesDialog({
  typeId,
  client,
  canWrite,
  canCreate,
  onClose,
}: {
  typeId: string;
  client: Client;
  canWrite: boolean;
  /** `attributes:write`: a new attribute can be made here too. */
  canCreate: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: type } = useQuery(pageTypeQuery(client, client.environmentId, typeId));
  const { data: attributes } = useQuery(pageAttributesQuery(client, client.environmentId));
  const { data: groups } = useQuery(attributeGroupsQuery(client, client.environmentId));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [losing, setLosing] = useState<{ id: string; pages: number } | null>(null);
  const [draft, setDraft] = useState<{ name: string; inputType: InputType } | null>(null);
  if (!type) return null;

  const byId = new Map((attributes ?? []).map((attribute) => [attribute.id, attribute]));
  const nameOf = (id: string) => byId.get(id)?.name ?? id;
  const rows = [...type.attributes].sort((a, b) => a.sort - b.sort);
  const assigned = new Set(rows.map((row) => row.attribute_id));
  const filterable = rows.filter((row) => row.is_filterable).length;
  const disabled = !canWrite || busy;

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
      return true;
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const assign = (fields: Partial<Assigned> & { attribute_id: string }) =>
    run(() => callOperation(client, pageTypeAssignAttributes, { id: type.id, items: [fields] }));
  const remove = (id: string, confirmed: boolean) =>
    run(async () => {
      try {
        await callOperation(client, pageTypeUnassignAttributes, {
          id: type.id,
          attribute_ids: [id],
          ...(confirmed ? { confirm_value_loss: true } : {}),
        });
        setLosing(null);
      } catch (error) {
        const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
        if (first?.code !== 'CONFIRMATION_REQUIRED') throw error;
        setLosing({ id, pages: Number(first.details?.['affected_pages'] ?? 0) });
      }
    });
  const swap = (index: number, offset: number) => {
    const ids = rows.map((row) => row.attribute_id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + offset, 0, moved);
    void run(() =>
      callOperation(client, pageTypeReorderAttributes, {
        id: type.id,
        moves: ids.map((attribute_id, sort) => ({ attribute_id, sort })),
      }),
    );
  };
  const roleOf = (id: string) =>
    PAGE_TYPE_ROLE_VALUES.find((role) => type.role_attribute_map[role] === id);
  const setRole = (id: string, next: string) => {
    const kept = Object.entries(type.role_attribute_map).filter(
      ([role, held]) => held !== id && role !== next,
    );
    void run(() =>
      callOperation(client, pageTypeUpdate, {
        id: type.id,
        expected_version: type.version,
        role_attribute_map: Object.fromEntries(next === '' ? kept : [...kept, [next, id]]),
      }),
    );
  };
  const create = async () => {
    if (!draft) return;
    const done = await run(async () => {
      const created = await callOperation(client, attributeCreate, {
        attribute_type: 'page_type',
        input_type: draft.inputType,
        name: draft.name,
        // A reference needs its kind of target; pages are the usual one here.
        ...(draft.inputType === 'reference' || draft.inputType === 'multi_reference'
          ? { entity_type: 'page' }
          : {}),
      });
      await callOperation(client, pageTypeAssignAttributes, {
        id: type.id,
        items: [{ attribute_id: created.id }],
      });
    });
    if (done) setDraft(null);
  };

  const row = (entry: Assigned, index: number) => {
    const attribute: Attribute | undefined = byId.get(entry.attribute_id);
    const name = nameOf(entry.attribute_id);
    const Icon = attribute ? INPUT_TYPE_ICONS[attribute.input_type] : null;
    const roles = PAGE_TYPE_ROLE_VALUES.filter(
      (role) => attribute && ROLE_TYPES[role].includes(attribute.input_type),
    );
    return (
      <tr key={entry.attribute_id} className="border-border border-t">
        <td className="px-2 py-2">
          <span className="flex items-center gap-2">
            {Icon ? <Icon aria-hidden="true" className="text-muted-fg size-4 shrink-0" /> : null}
            {name}
          </span>
        </td>
        <td className="px-2 py-2">
          <Select
            aria-label={`${t(m.group)}: ${name}`}
            disabled={disabled}
            value={entry.attribute_group_id ?? ''}
            onValueChange={(next) => {
              void assign({
                attribute_id: entry.attribute_id,
                attribute_group_id: next === '' ? null : next,
              });
            }}
            options={[
              { value: '', label: t(m.noGroup) },
              ...(groups?.items ?? [])
                .filter(
                  (group) =>
                    group.applies_to !== 'product_type' || group.id === entry.attribute_group_id,
                )
                .map((group) => ({ value: group.id, label: group.name })),
            ]}
          />
        </td>
        <td className="px-2 py-2">
          <Select
            aria-label={`${t(m.required)}: ${name}`}
            disabled={disabled}
            value={entry.is_required === null ? '' : entry.is_required ? 'yes' : 'no'}
            onValueChange={(next) => {
              void assign({
                attribute_id: entry.attribute_id,
                is_required: next === '' ? null : next === 'yes',
              });
            }}
            options={[
              {
                value: '',
                label: t(m.inherit, {
                  required: attribute?.value_required === true ? 'yes' : 'no',
                }),
              },
              { value: 'yes', label: t(m.yes) },
              { value: 'no', label: t(m.no) },
            ]}
          />
        </td>
        <td className="px-2 py-2">
          {roles.length === 0 ? null : (
            <Select
              aria-label={`${t(m.role)}: ${name}`}
              disabled={disabled}
              value={roleOf(entry.attribute_id) ?? ''}
              onValueChange={(next) => {
                setRole(entry.attribute_id, next);
              }}
              options={[
                { value: '', label: t(m.noRole) },
                ...roles.map((role) => ({ value: role, label: t(m.roles[role]) })),
              ]}
            />
          )}
        </td>
        <td className="px-2 py-2">
          <Switch
            aria-label={`${t(m.filterable)}: ${name}`}
            checked={entry.is_filterable}
            disabled={
              disabled ||
              (!entry.is_filterable && filterable >= PAGE_TYPE_ATTRIBUTE_LIMITS.filterable)
            }
            onCheckedChange={(next) => {
              void assign({ attribute_id: entry.attribute_id, is_filterable: next });
            }}
          />
        </td>
        <td className="px-2 py-2">
          {canWrite ? (
            <span className="flex justify-end gap-1">
              <Button
                size="icon"
                variant="ghost"
                disabled={busy || index === 0}
                aria-label={t(m.moveUp, { name })}
                onClick={() => {
                  swap(index, -1);
                }}
              >
                <ArrowUp aria-hidden="true" className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                disabled={busy || index === rows.length - 1}
                aria-label={t(m.moveDown, { name })}
                onClick={() => {
                  swap(index, 1);
                }}
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                disabled={busy}
                aria-label={t(m.remove, { name })}
                onClick={() => {
                  void remove(entry.attribute_id, false);
                }}
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </span>
          ) : null}
        </td>
      </tr>
    );
  };

  return (
    <Dialog
      open
      variant="wide"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title, { name: type.name })}
      description={t(m.description)}
      footer={<Button onClick={onClose}>{t(m.done)}</Button>}
    >
      <div className="flex flex-col gap-4">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {rows.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.empty)}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-muted-fg text-xs">
                  {[m.attribute, m.group, m.required, m.role, m.filterable, m.actions].map(
                    (column) => (
                      <th key={column.key} scope="col" className="px-2 py-1 font-medium">
                        {t(column)}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>{rows.map(row)}</tbody>
            </table>
          </div>
        )}
        {canWrite && rows.length < PAGE_TYPE_ATTRIBUTE_LIMITS.attributes ? (
          <Combobox
            label={t(m.add)}
            placeholder={t(m.addPlaceholder)}
            emptyLabel={t(m.addEmpty)}
            disabled={busy}
            value={[]}
            options={(attributes ?? [])
              .filter((attribute) => !assigned.has(attribute.id))
              .map((attribute) => ({
                value: attribute.id,
                label: attribute.name,
                hint: t(attributesMessages.types[attribute.input_type]),
              }))}
            onChange={([id]) => {
              if (id !== undefined) void assign({ attribute_id: id });
            }}
            {...(canCreate
              ? {
                  createLabel: (name: string) => t(m.create, { name }),
                  onCreate: (name: string) => {
                    setDraft({ name: name.trim(), inputType: 'plain_text' });
                  },
                }
              : {})}
          />
        ) : null}
        {draft ? (
          <div className="border-border flex flex-wrap items-end gap-2 rounded border p-3">
            <div className="flex min-w-56 flex-1 flex-col gap-1">
              <label htmlFor="new-page-attribute-type" className="text-sm font-medium">
                {t(m.newType, { name: draft.name })}
              </label>
              <Select
                id="new-page-attribute-type"
                value={draft.inputType}
                onValueChange={(next) => {
                  setDraft({ ...draft, inputType: next as InputType });
                }}
                options={INPUT_TYPE_VALUES.map((value) => ({
                  value,
                  label: t(attributesMessages.types[value]),
                }))}
              />
            </div>
            <Button
              onClick={() => {
                setDraft(null);
              }}
            >
              {t(m.cancel)}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                void create();
              }}
            >
              {t(m.createSubmit)}
            </Button>
          </div>
        ) : null}
      </div>
      {losing ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setLosing(null);
          }}
          title={t(m.loseTitle, { name: nameOf(losing.id) })}
          body={t(m.loseBody, { count: losing.pages })}
          confirmLabel={t(m.loseConfirm)}
          destructive
          onConfirm={() => {
            void remove(losing.id, true);
          }}
        />
      ) : null}
    </Dialog>
  );
}
