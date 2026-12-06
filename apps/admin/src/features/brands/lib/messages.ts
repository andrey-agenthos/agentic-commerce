import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `catalog.brands.${key}`, source });

export const brandsMessages = {
  title: m('title', 'Brands'),
  resource: m('resource', 'Brands'),
  count: m('count', '{count} brands'),
  create: m('create', 'Create brand'),
  createTitle: m('create.title', 'New brand'),
  emptyTitle: m('empty.title', 'No brands yet'),
  emptyBody: m(
    'empty.body',
    'Brands name who makes a product. They carry the manufacturer data that product safety rules ask for.',
  ),
  columns: {
    name: m('column.name', 'Name'),
    slug: m('column.slug', 'Slug'),
    country: m('column.country', 'Country'),
    products: m('column.products', 'Products'),
    visible: m('column.visible', 'Visible'),
    featured: m('column.featured', 'Featured'),
    updatedAt: m('column.updated_at', 'Updated'),
  },
  filters: { name: m('filter.name', 'Name') },
  form: {
    name: m('form.name', 'Name'),
    slug: m('form.slug', 'Slug'),
    slugHint: m('form.slug_hint', 'Leave empty to derive it from the name.'),
    website: m('form.website', 'Website'),
    country: m('form.country', 'Country of origin (ISO code)'),
    visible: m('form.visible', 'Visible in the storefront'),
    featured: m('form.featured', 'Featured'),
    save: m('form.save', 'Save'),
    saving: m('form.saving', 'Saving…'),
    failed: m('form.failed', 'The brand could not be saved.'),
    required: m('form.required', 'Enter a name.'),
  },
  detail: {
    warningGpsr: m(
      'detail.warning_gpsr',
      'The manufacturer is outside the EU and no EU responsible person is set.',
    ),
    products: m('detail.products', '{count} products carry this brand'),
    delete: m('detail.delete', 'Delete'),
    deleteTitle: m('detail.delete_title', 'Delete this brand?'),
    deleteBody: m(
      'detail.delete_body',
      'A brand that products still carry cannot be deleted unless you clear it from them.',
    ),
    confirmDelete: m('detail.confirm_delete', 'Delete brand'),
    forceDelete: m('detail.force_delete', 'Delete and clear it from its products'),
    cancel: m('detail.cancel', 'Cancel'),
    deleteFailed: m('detail.delete_failed', 'The brand could not be deleted.'),
    inUse: m('detail.in_use', 'Products still carry this brand.'),
  },
} as const;
