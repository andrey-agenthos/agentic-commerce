import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `languages.${key}`, source });

export const languageMessages = {
  title: m('title', 'Languages'),
  add: m('add', 'Add language'),
  intro: m(
    'intro',
    'The languages of your products, pages and messages. The default language is the one you write in. Shoppers see it where a translation is missing.',
  ),
  emptyTitle: m('empty_title', 'No languages yet'),
  emptyBody: m('empty_body', 'Add the languages your customers read.'),
  columns: {
    language: m('column.language', 'Language'),
    default: m('column.default', 'Default'),
    fallback: m('column.fallback', 'Fallback'),
    active: m('column.active', 'Active'),
    channels: m('column.channels', 'Used by channels'),
    coverage: m('column.coverage', 'Coverage'),
    actions: m('column.actions', 'Actions'),
  },
  defaultBadge: m('default', 'Default'),
  noFallback: m('no_fallback', 'None'),
  noCoverage: m('no_coverage', '–'),
  yes: m('yes', 'Active'),
  no: m('no', 'Inactive'),
  actions: {
    edit: m('action.edit', 'Edit'),
    remove: m('action.remove', 'Remove'),
    activate: m('action.activate', 'Activate'),
    deactivate: m('action.deactivate', 'Deactivate'),
    save: m('action.save', 'Save'),
    cancel: m('action.cancel', 'Cancel'),
  },
  form: {
    addTitle: m('form.add_title', 'Add a language'),
    editTitle: m('form.edit_title', 'Edit language'),
    locale: m('form.locale', 'Language tag'),
    localeHint: m('form.locale_hint', 'A CLDR locale such as de-DE, pl or zh-Hant-TW.'),
    displayName: m('form.display_name', 'Display name'),
    displayNameHint: m('form.display_name_hint', 'Leave empty to use the standard name.'),
    fallback: m('form.fallback', 'Fallback language'),
    fallbackHint: m(
      'form.fallback_hint',
      'Tried before the default language, for example de-AT → de-DE.',
    ),
    sortOrder: m('form.sort_order', 'Order'),
  },
  remove: {
    title: m('remove.title', 'Remove {name}?'),
    body: m(
      'remove.body',
      'Translations written in this language are no longer shown. Languages that fall back to it lose that fallback.',
    ),
  },
  makeDefault: {
    action: m('make_default.action', 'Make default'),
    title: m('make_default.title', 'Make {name} the default language?'),
    body: m(
      'make_default.body',
      'The texts of products, pages and other content in this language become the source texts, and the current source texts move to the old default language. Other translations turn outdated unless you mark them up to date.',
    ),
    markUpToDate: m(
      'make_default.mark_up_to_date',
      'Keep the other translations marked as up to date',
    ),
    tooLow: m(
      'make_default.too_low',
      'This language covers too little of the content yet. Switch anyway?',
    ),
    force: m('make_default.force', 'Switch anyway'),
    confirm: m('make_default.confirm', 'Change default language'),
  },
  failed: m('failed', 'The change was not saved.'),
  readOnly: m('read_only', 'You can view the languages but not change them.'),
} as const;
