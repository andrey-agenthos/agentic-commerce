import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  productTypeGet,
  productTypeReorderAttributes,
  productTypeUpdateAttributeAssignment,
  type ProductType,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { EditAttributeDialog, attributesBySlugQuery, type EditorContext } from '../../attributes';
import { can } from '../../dashboard';
import { useTypeActions } from '../hooks/use-type-actions';
import { productTypesMessages as m } from '../lib/messages';
import {
  AssignmentsCard,
  type Assignment,
  type AssignmentHandlers,
  type Level,
} from './assignments-card';
import {
  AssignDialog,
  CreateAttributeDialog,
  MoveDialog,
  OptionBlockedDialog,
  OptionOnDialog,
  RemoveDialog,
} from './type-dialogs';

type OpenDialog =
  | { kind: 'assign' | 'create'; level: Level }
  | { kind: 'remove'; entry: Assignment }
  | { kind: 'move'; entry: Assignment; to: Level }
  | { kind: 'option'; entry: Assignment }
  | { kind: 'blocked'; name: string }
  | { kind: 'attribute'; id: string }
  | null;

type TypeAssignmentsProps = {
  type: ProductType;
  client: ApiClientOptions & { environmentId: string };
  groups: readonly { id: string; name: string }[];
  timeZone: string;
  permissions: Parameters<typeof can>[0];
  /** Without the variant level, attributes cannot be moved to it either. */
  levels: readonly Level[];
  canCreateAttribute?: boolean;
  /** Off where a product of the type is open: backfilling would change it behind its form. */
  offerDefaults?: boolean;
  /** The type after each change; every change saves at once. */
  onType: (type: ProductType) => void;
};

/**
 * The attribute assignments of a type with all their dialogs (F06 §12.6–12.8): on the type's page
 * and in the dialog over the product editor.
 */
export function TypeAssignments({
  type,
  client,
  groups,
  timeZone,
  permissions,
  levels,
  canCreateAttribute = true,
  offerDefaults = true,
  onType,
}: TypeAssignmentsProps) {
  const queryClient = useQueryClient();
  const { environmentId } = client;
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const actions = useTypeActions({ client, environmentId, typeId: type.id, onType });
  const slugs = [...type.product_attributes, ...type.variant_attributes].map(
    (entry) => entry.attribute.slug,
  );
  const definitionList = useQuery({
    ...attributesBySlugQuery(client, environmentId, slugs),
    enabled: slugs.length > 0,
  });
  const definitions = new Map((definitionList.data ?? []).map((entry) => [entry.slug, entry]));

  const handlers: AssignmentHandlers = {
    onUpdate: (entry, fields) => {
      void actions.run(
        () =>
          callOperation(client, productTypeUpdateAttributeAssignment, {
            id: type.id,
            attribute: entry.attribute.id,
            ...fields,
          }),
        m.assignments.saved,
      );
    },
    onToggleOption: (entry, next) => {
      if (next) {
        if (type.product_count > 0) {
          setDialog({ kind: 'option', entry });
          return;
        }
        void actions.run(
          () =>
            callOperation(client, productTypeUpdateAttributeAssignment, {
              id: type.id,
              attribute: entry.attribute.id,
              is_variant_selection: true,
            }),
          m.assignments.saved,
        );
        return;
      }
      void (async () => {
        const preview = await actions.run(() =>
          callOperation(client, productTypeUpdateAttributeAssignment, {
            id: type.id,
            attribute: entry.attribute.id,
            is_variant_selection: false,
            dry_run: true,
          }),
        );
        if (preview === undefined) return;
        if ('blocked' in preview && preview.blocked) {
          setDialog({ kind: 'blocked', name: entry.attribute.name });
          return;
        }
        await actions.run(
          () =>
            callOperation(client, productTypeUpdateAttributeAssignment, {
              id: type.id,
              attribute: entry.attribute.id,
              is_variant_selection: false,
            }),
          m.assignments.saved,
        );
      })();
    },
    onReorder: (level, ids) => {
      void actions.run(
        () =>
          callOperation(client, productTypeReorderAttributes, {
            id: type.id,
            level,
            ordered_attribute_ids: ids,
          }),
        m.assignments.orderSaved,
      );
    },
    onMove: levels.includes('variant')
      ? (entry, to) => {
          setDialog({ kind: 'move', entry, to });
        }
      : undefined,
    onRemove: (entry) => {
      setDialog({ kind: 'remove', entry });
    },
    onAssign: (level) => {
      setDialog({ kind: 'assign', level });
    },
    onCreate: canCreateAttribute
      ? (level) => {
          setDialog({ kind: 'create', level });
        }
      : undefined,
    onOpenAttribute: (entry) => {
      setDialog({ kind: 'attribute', id: entry.attribute.id });
    },
  };
  const context: EditorContext = { client, timeZone, canCreateValues: () => false };
  const dialogBase = {
    type,
    client,
    run: actions.run,
    busy: actions.busy,
    onOpenChange: (open: boolean) => {
      if (!open) setDialog(null);
    },
  };
  const optionEntry = dialog?.kind === 'option' ? dialog.entry : null;

  return (
    <>
      {levels.map((level) => (
        <AssignmentsCard
          key={level}
          {...handlers}
          type={type}
          level={level}
          definitions={definitions}
          groups={groups}
          canWrite={can(permissions, 'product_types:write')}
          busy={actions.busy}
        />
      ))}
      {dialog?.kind === 'assign' ? (
        <AssignDialog
          {...dialogBase}
          open
          level={dialog.level}
          groups={groups}
          context={context}
          offerDefaults={offerDefaults}
        />
      ) : null}
      {dialog?.kind === 'create' ? (
        <CreateAttributeDialog {...dialogBase} open level={dialog.level} />
      ) : null}
      {dialog?.kind === 'remove' ? (
        <RemoveDialog {...dialogBase} open entry={dialog.entry} />
      ) : null}
      {dialog?.kind === 'move' ? (
        <MoveDialog {...dialogBase} open entry={dialog.entry} to={dialog.to} />
      ) : null}
      {optionEntry ? (
        <OptionOnDialog
          {...dialogBase}
          open
          attribute={definitions.get(optionEntry.attribute.slug)}
          context={context}
        />
      ) : null}
      <OptionBlockedDialog
        open={dialog?.kind === 'blocked'}
        onOpenChange={dialogBase.onOpenChange}
        name={dialog?.kind === 'blocked' ? dialog.name : ''}
      />
      {dialog?.kind === 'attribute' ? (
        <EditAttributeDialog
          client={client}
          attributeId={dialog.id}
          groups={groups}
          canWrite={can(permissions, 'attributes:write')}
          canDelete={can(permissions, 'attributes:delete')}
          onClose={() => {
            setDialog(null);
          }}
          onSaved={() => {
            // The type carries the names of its attributes.
            void queryClient.invalidateQueries({ queryKey: [productTypeGet.name] });
          }}
        />
      ) : null}
    </>
  );
}
