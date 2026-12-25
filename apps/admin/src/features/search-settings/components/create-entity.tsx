import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { CreateBrandDialog } from '../../brands';
import { CreateCategoryDialog } from '../../categories';
import { CreateCollectionDialog } from '../../collections';
import { can, dashboardContextQuery } from '../../dashboard';
import { CreateTagDialog } from '../../tags';
import type { PickerOption } from '../../../shared/inputs';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The picker entities that can be created in place (F25 §12.8.2, BR-F25-56). */
export type CreatableEntity = 'category' | 'brand' | 'tag' | 'collection';

const PERMISSION: Record<CreatableEntity, string> = {
  category: 'categories:write',
  brand: 'brands:write',
  tag: 'tags:write',
  collection: 'collections:write',
};

const DIALOG = {
  category: CreateCategoryDialog,
  brand: CreateBrandDialog,
  tag: CreateTagDialog,
  collection: CreateCollectionDialog,
} satisfies Record<CreatableEntity, unknown>;

export const isCreatable = (entity: string): entity is CreatableEntity => entity in PERMISSION;

/**
 * "Create {entity}" of an entity picker: `onCreate` for `EntityPicker` (undefined when the entity
 * cannot be created here or the user lacks its write permission) and the dialog to render next
 * to the picker. `onCreated` gets the new entity as a picker option.
 */
export function useCreateEntity(
  entity: string,
  onCreated: (option: PickerOption) => void,
): { onCreate: ((query: string) => void) | undefined; dialog: ReactNode } {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { data: context } = useQuery(
    dashboardContextQuery(router.options.context.api, environmentId),
  );
  const [name, setName] = useState<string | null>(null);
  if (!isCreatable(entity) || !context || !can(context.permissions, PERMISSION[entity])) {
    return { onCreate: undefined, dialog: null };
  }
  const Dialog = DIALOG[entity];
  return {
    onCreate: setName,
    dialog: (
      <Dialog
        open={name !== null}
        initialName={name ?? ''}
        onCreated={(created) => {
          onCreated({ id: created.id, label: created.name });
        }}
        onClose={() => {
          setName(null);
        }}
      />
    ),
  };
}
