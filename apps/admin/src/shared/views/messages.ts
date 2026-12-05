import { defineMessage } from '../i18n';

export const viewMessages = {
  tabs: defineMessage({ key: 'views.tabs', source: 'Saved views' }),
  all: defineMessage({ key: 'views.all', source: 'All' }),
  save: defineMessage({ key: 'views.save', source: 'Save view' }),
  update: defineMessage({ key: 'views.update', source: 'Update view' }),
  delete: defineMessage({ key: 'views.delete', source: 'Delete view' }),
  makeDefault: defineMessage({ key: 'views.make_default', source: 'Make default' }),
  clearDefault: defineMessage({ key: 'views.clear_default', source: 'Remove default' }),
  pin: defineMessage({ key: 'views.pin', source: 'Pin to navigation' }),
  unpin: defineMessage({ key: 'views.unpin', source: 'Unpin' }),
  defaultMark: defineMessage({ key: 'views.default_mark', source: 'Default view' }),
  modified: defineMessage({ key: 'views.modified', source: 'Modified' }),
  saveTitle: defineMessage({ key: 'views.save_title', source: 'Save this view' }),
  name: defineMessage({ key: 'views.name', source: 'Name' }),
  shared: defineMessage({
    key: 'views.shared',
    source: 'Share with everyone who can open this list',
  }),
  nameTaken: defineMessage({
    key: 'views.name_taken',
    source: 'You already have a view with this name.',
  }),
  limit: defineMessage({
    key: 'views.limit',
    source: 'You have reached the limit of 50 views for this list.',
  }),
  failed: defineMessage({ key: 'views.failed', source: "Couldn't save the view." }),
  deleteTitle: defineMessage({ key: 'views.delete_title', source: 'Delete “{name}”?' }),
  deleteBody: defineMessage({
    key: 'views.delete_body',
    source: 'The view is removed for everyone it is shared with. The data is not affected.',
  }),
  pinned: defineMessage({ key: 'views.pinned', source: 'Pinned' }),
} as const;
