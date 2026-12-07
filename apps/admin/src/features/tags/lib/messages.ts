import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `catalog.tags.${key}`, source });

export const tagsMessages = {
  title: m('title', 'Tags'),
  resource: m('resource', 'Tags'),
  count: m('count', '{count} tags'),
  create: m('create', 'Create tag'),
  createTitle: m('create.title', 'New tag'),
  emptyTitle: m('empty.title', 'No tags yet'),
  emptyBody: m(
    'empty.body',
    'Tags label products for your own use. Public tags also appear on the storefront.',
  ),
  columns: {
    name: m('column.name', 'Name'),
    slug: m('column.slug', 'Slug'),
    public: m('column.public', 'Public'),
    products: m('column.products', 'Products'),
    updatedAt: m('column.updated_at', 'Updated'),
  },
  filters: { name: m('filter.name', 'Name') },
  form: {
    name: m('form.name', 'Name'),
    slug: m('form.slug', 'Slug'),
    slugHint: m('form.slug_hint', 'Leave empty to derive it from the name.'),
    public: m('form.public', 'Public: show on the storefront'),
    save: m('form.save', 'Save'),
    saving: m('form.saving', 'Saving…'),
    failed: m('form.failed', 'The tag could not be saved.'),
    required: m('form.required', 'Enter a name.'),
  },
  toast: {
    created: m('toast.created', 'Tag ‘{name}’ created'),
    view: m('toast.view', 'View {name}'),
    saved: m('toast.saved', 'Tag ‘{name}’ saved'),
    deleted: m('toast.deleted', 'Tag ‘{name}’ deleted'),
  },
  detail: {
    title: m('detail.title', 'Tag'),
    loading: m('detail.loading', 'Loading…'),
    loadFailed: m('detail.load_failed', 'The tag could not be loaded.'),
    products: m('detail.products', '{count} products carry this tag'),
    delete: m('detail.delete', 'Delete'),
    deleteTitle: m('detail.delete_title', 'Delete this tag?'),
    deleteBody: m('detail.delete_body', 'The tag is removed from every product that carries it.'),
    confirmDelete: m('detail.confirm_delete', 'Delete tag'),
    cancel: m('detail.cancel', 'Cancel'),
    deleteFailed: m('detail.delete_failed', 'The tag could not be deleted.'),
  },
} as const;
