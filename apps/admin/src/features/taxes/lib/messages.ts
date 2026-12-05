import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `taxes.${key}`, source });

export const taxMessages = {
  title: m('title', 'Taxes'),
  failed: m('failed', 'Something went wrong. Try again.'),
  readOnly: m('read_only', 'You can view taxes but not change them.'),
  tabs: {
    classes: m('tab.classes', 'Tax classes'),
    rates: m('tab.rates', 'Countries & rates'),
  },
  categories: {
    standard: m('category.standard', 'Standard'),
    reduced: m('category.reduced', 'Reduced'),
    reduced_alt: m('category.reduced_alt', 'Reduced (alternative)'),
    super_reduced: m('category.super_reduced', 'Super-reduced'),
    parking: m('category.parking', 'Parking'),
    zero: m('category.zero', 'Zero-rated'),
    exempt: m('category.exempt', 'Exempt'),
    not_taxable: m('category.not_taxable', 'Not taxable'),
    custom: m('category.custom', 'Custom'),
  },
  classes: {
    empty: m('classes.empty', 'No tax classes yet.'),
    name: m('classes.name', 'Name'),
    code: m('classes.code', 'Code'),
    category: m('classes.category', 'Rate category'),
    usedBy: m('classes.used_by', 'Used by'),
    usage: m(
      'classes.usage',
      '{productTypes, plural, one {# product type} other {# product types}} · {products, plural, one {# product} other {# products}} · {shippingMethods, plural, one {# shipping method} other {# shipping methods}}',
    ),
    defaultBadge: m('classes.default', 'Default'),
    description: m('classes.description', 'Description'),
  },
  actions: {
    create: m('action.create', 'Create tax class'),
    edit: m('action.edit', 'Edit'),
    setDefault: m('action.set_default', 'Make default'),
    delete: m('action.delete', 'Delete'),
    save: m('action.save', 'Save'),
    prefill: m('action.prefill', 'Prefill EU rates'),
    addCountry: m('action.add_country', 'Add country'),
  },
  form: {
    createTitle: m('form.create_title', 'New tax class'),
    editTitle: m('form.edit_title', 'Edit tax class'),
  },
  remove: {
    title: m('remove.title', 'Delete {name}?'),
    body: m('remove.body', 'The class and its country rates are removed.'),
    inUse: m(
      'remove.in_use',
      'This class is still used. Reassign its references to another class first.',
    ),
    reassign: m('remove.reassign', 'Reassign to'),
    choose: m('remove.choose', 'Choose a class'),
  },
  rates: {
    empty: m(
      'rates.empty',
      'Add tax rates for the countries you sell to, or prefill all EU VAT rates.',
    ),
    country: m('rates.country', 'Country'),
    defaultColumn: m('rates.default', 'Default'),
    euReference: m('rates.eu_reference', 'EU ref'),
    scheduled: m('rates.scheduled', 'Scheduled change'),
    regions: m('rates.regions', '{count, plural, one {+# region} other {+# regions}}'),
    cell: m('rates.cell', '{country} {column} rate'),
    countryCode: m('rates.country_code', 'Country code'),
    invalid: m('rates.invalid', 'Rate must be between 0 and 100'),
    saved: m('rates.saved', 'Rates saved'),
  },
  prefill: {
    title: m('prefill.title', 'Prefill EU rates'),
    classes: m('prefill.classes', 'Tax classes'),
    overwrite: m('prefill.overwrite', 'Overwrite rates set by hand'),
    run: m('prefill.run', 'Prefill'),
    result: m('prefill.result', '{written} written, {skipped} kept'),
    fallbacks: m(
      'prefill.fallbacks',
      '{count, plural, one {# category used the next higher rate} other {# categories used the next higher rate}}',
    ),
  },
};
