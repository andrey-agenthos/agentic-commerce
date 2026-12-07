import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) =>
  defineMessage({ key: `catalog.categories.${key}`, source });

export const categoryMessages = {
  title: m('title', 'Categories'),
  resource: m('resource', 'Categories'),
  count: m('count', '{count} categories'),
  create: m('create', 'Create category'),
  createTitle: m('create.title', 'New category'),
  emptyTitle: m('empty.title', 'No categories yet'),
  emptyBody: m(
    'empty.body',
    'Categories organise the catalog into a tree that shoppers browse; each product has one primary category.',
  ),
  columns: {
    name: m('column.name', 'Name'),
    slugPath: m('column.slug_path', 'Path'),
    depth: m('column.depth', 'Level'),
    children: m('column.children', 'Subcategories'),
    products: m('column.products', 'Products'),
    visible: m('column.visible', 'Visible'),
    updatedAt: m('column.updated_at', 'Updated'),
  },
  filters: { name: m('filter.name', 'Name') },
  form: {
    name: m('form.name', 'Name'),
    slug: m('form.slug', 'Slug'),
    slugHint: m('form.slug_hint', 'Leave empty to derive it from the name.'),
    parent: m('form.parent', 'Parent category id'),
    parentHint: m('form.parent_hint', 'Leave empty for a top-level category.'),
    visible: m('form.visible', 'Visible in the storefront'),
    save: m('form.save', 'Save'),
    saving: m('form.saving', 'Saving…'),
    failed: m('form.failed', 'The category could not be saved.'),
    required: m('form.required', 'Enter a name.'),
  },
  toast: {
    created: m('toast.created', 'Category ‘{name}’ created'),
    view: m('toast.view', 'View {name}'),
    saved: m('toast.saved', 'Category ‘{name}’ saved'),
    deleted: m('toast.deleted', 'Category ‘{name}’ deleted'),
  },
  detail: {
    title: m('detail.title', 'Category'),
    loading: m('detail.loading', 'Loading…'),
    loadFailed: m('detail.load_failed', 'The category could not be loaded.'),
    path: m('detail.path', 'Storefront path'),
    products: m('detail.products', '{direct} direct, {total} including subcategories'),
    delete: m('detail.delete', 'Delete'),
    deleteTitle: m('detail.delete_title', 'Delete this category?'),
    deleteBody: m(
      'detail.delete_body',
      'Its subcategories move up to the parent and its products take the parent as their primary category.',
    ),
    confirmDelete: m('detail.confirm_delete', 'Delete category'),
    cancel: m('detail.cancel', 'Cancel'),
    deleteFailed: m('detail.delete_failed', 'The category could not be deleted.'),
  },
} as const;
