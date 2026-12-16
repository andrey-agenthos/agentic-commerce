import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `automation.${key}`, source });

/** F19 §12.19 Settings › Customer data: the Attributes and Events tabs (F19.1). */
export const customerDataMessages = {
  title: m('customer_data.title', 'Customer data'),
  tabs: {
    attributes: m('customer_data.tab.attributes', 'Attributes'),
    events: m('customer_data.tab.events', 'Events'),
  },
  failed: m('customer_data.failed', 'The change could not be saved.'),
  attributes: {
    create: m('attributes.create', 'New attribute'),
    empty: m('attributes.empty', 'No profile attributes yet.'),
    inferredBanner: m(
      'attributes.inferred_banner',
      '{count, plural, one {Review # new attribute} other {Review # new attributes}}',
    ),
    column: {
      key: m('attributes.column.key', 'Key'),
      label: m('attributes.column.label', 'Label'),
      type: m('attributes.column.type', 'Type'),
      pii: m('attributes.column.pii', 'PII'),
      writable: m('attributes.column.writable', 'Writable by'),
      status: m('attributes.column.status', 'Status'),
      usage: m('attributes.column.usage', 'Used in'),
    },
    writableStorefront: m('attributes.writable.storefront', 'Storefront'),
    writableCustomer: m('attributes.writable.customer', 'Customer'),
    status: {
      active: m('attributes.status.active', 'Active'),
      inferred: m('attributes.status.inferred', 'Inferred'),
      archived: m('attributes.status.archived', 'Archived'),
    },
    type: {
      string: m('attributes.type.string', 'Text'),
      number: m('attributes.type.number', 'Number'),
      boolean: m('attributes.type.boolean', 'Yes / no'),
      date: m('attributes.type.date', 'Date'),
      datetime: m('attributes.type.datetime', 'Date and time'),
      enum: m('attributes.type.enum', 'Choice'),
      string_list: m('attributes.type.string_list', 'List of text'),
      json: m('attributes.type.json', 'JSON'),
    },
    edit: m('attributes.edit', 'Edit'),
    archive: m('attributes.archive', 'Archive'),
    restore: m('attributes.restore', 'Restore'),
    approve: m('attributes.approve', 'Approve'),
    form: {
      createTitle: m('attributes.form.create_title', 'New profile attribute'),
      editTitle: m('attributes.form.edit_title', 'Edit {key}'),
      key: m('attributes.form.key', 'Key'),
      keyHint: m(
        'attributes.form.key_hint',
        'Lowercase letters, digits and underscores. Used in segments and templates as customer.attributes followed by the key.',
      ),
      label: m('attributes.form.label', 'Label'),
      description: m('attributes.form.description', 'Description'),
      type: m('attributes.form.type', 'Type'),
      typeLocked: m(
        'attributes.form.type_locked',
        'Profiles already hold values, so the type is fixed. Archive it and create a new key to change it.',
      ),
      options: m('attributes.form.options', 'Choices'),
      optionsHint: m(
        'attributes.form.options_hint',
        'One per line: value, then a label after a colon.',
      ),
      pii: m('attributes.form.pii', 'Personal data (masked, erased on GDPR erasure)'),
      writableStorefront: m(
        'attributes.form.writable_storefront',
        'Storefront identify may set it',
      ),
      writableCustomer: m(
        'attributes.form.writable_customer',
        'Customers may edit it in their account',
      ),
      save: m('attributes.form.save', 'Save'),
    },
  },
  events: {
    create: m('events.create', 'New event'),
    empty: m('events.empty', 'No events match.'),
    search: m('events.search', 'Search events'),
    column: {
      name: m('events.column.name', 'Event'),
      kind: m('events.column.kind', 'Kind'),
      status: m('events.column.status', 'Status'),
      enforcement: m('events.column.enforcement', 'On mismatch'),
      volume: m('events.column.volume', 'Volume 30 d'),
      lastSeen: m('events.column.last_seen', 'Last seen'),
    },
    kind: {
      all: m('events.kind.all', 'All kinds'),
      behavioural: m('events.kind.behavioural', 'Behavioural'),
      page: m('events.kind.page', 'Page'),
      domain_projection: m('events.kind.domain_projection', 'Platform event'),
      custom: m('events.kind.custom', 'Custom'),
    },
    status: {
      active: m('events.status.active', 'Active'),
      inferred: m('events.status.inferred', 'Inferred'),
      blocked: m('events.status.blocked', 'Blocked'),
    },
    enforcement: {
      none: m('events.enforcement.none', 'Accept'),
      warn: m('events.enforcement.warn', 'Accept with warning'),
      reject: m('events.enforcement.reject', 'Reject'),
    },
    never: m('events.never', 'Never'),
    builtIn: m('events.built_in', 'Built-in'),
    block: m('events.block', 'Block'),
    unblock: m('events.unblock', 'Unblock'),
    properties: m('events.properties', 'Properties'),
    form: {
      createTitle: m('events.form.create_title', 'New custom event'),
      name: m('events.form.name', 'Name'),
      nameHint: m(
        'events.form.name_hint',
        'Lowercase letters, digits and underscores; names with a dot are reserved for platform events.',
      ),
      displayName: m('events.form.display_name', 'Display name'),
      enforcement: m('events.form.enforcement', 'When properties do not match the schema'),
      save: m('events.form.save', 'Create event'),
    },
    schema: {
      title: m('events.schema.title', 'Properties of {name}'),
      property: m('events.schema.property', 'Property'),
      type: m('events.schema.type', 'Type'),
      required: m('events.schema.required', 'Required'),
      none: m('events.schema.none', 'No properties are declared.'),
      additional: m('events.schema.additional', 'Other properties are accepted.'),
      closed: m('events.schema.closed', 'Only these properties are accepted.'),
    },
  },
};
