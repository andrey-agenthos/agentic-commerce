import { defineMessage } from '@commerce/messages';

/**
 * F19 §12.14 Settings › Messaging: Providers and Sender identities & domains (F19.7), Topics &
 * preference center (F19.8).
 */
export const messagingMessages = {
  title: defineMessage({
    key: 'campaigns.messaging.title',
    source: 'Email and SMS sending',
    description: 'Email and SMS sending screen of the dashboard: text "title".',
    ui_element: 'message',
  }),
  tabs: {
    limits: defineMessage({
      key: 'campaigns.messaging.tab.limits',
      source: 'Limits',
      description: 'Email and SMS sending screen of the dashboard: text "tab.limits".',
      ui_element: 'message',
    }),
    providers: defineMessage({
      key: 'campaigns.messaging.tab.providers',
      source: 'Services',
      description: 'Email and SMS sending screen of the dashboard: text "tab.providers".',
      ui_element: 'message',
    }),
    senders: defineMessage({
      key: 'campaigns.messaging.tab.senders',
      source: 'Addresses',
      description: 'Email and SMS sending screen of the dashboard: text "tab.senders".',
      ui_element: 'message',
    }),
    preferences: defineMessage({
      key: 'campaigns.messaging.tab.preferences',
      source: 'Preferences',
      description: 'Email and SMS sending screen of the dashboard: text "tab.preferences".',
      ui_element: 'message',
    }),
    quiet: defineMessage({
      key: 'campaigns.messaging.tab.quiet',
      source: 'Quiet hours',
      description: 'Email and SMS sending screen of the dashboard: text "tab.quiet".',
      ui_element: 'message',
    }),
    topics: defineMessage({
      key: 'campaigns.messaging.tab.topics',
      source: 'Email types',
      description: 'Email and SMS sending screen of the dashboard: text "tab.topics".',
      ui_element: 'message',
    }),
  },
  failed: defineMessage({
    key: 'campaigns.messaging.failed',
    source: 'The change could not be saved.',
    description: 'Email and SMS sending screen of the dashboard: text "failed".',
    ui_element: 'message',
  }),
  channel: {
    email: defineMessage({
      key: 'campaigns.messaging.channel.email',
      source: 'Email',
      description: 'Email and SMS sending screen of the dashboard: text "channel.email".',
      ui_element: 'message',
    }),
    sms: defineMessage({
      key: 'campaigns.messaging.channel.sms',
      source: 'SMS',
      description: 'Email and SMS sending screen of the dashboard: text "channel.sms".',
      ui_element: 'message',
    }),
    push: defineMessage({
      key: 'campaigns.messaging.channel.push',
      source: 'Push',
      description: 'Email and SMS sending screen of the dashboard: text "channel.push".',
      ui_element: 'message',
    }),
    whatsapp: defineMessage({
      key: 'campaigns.messaging.channel.whatsapp',
      source: 'WhatsApp',
      description: 'Email and SMS sending screen of the dashboard: text "channel.whatsapp".',
      ui_element: 'message',
    }),
    viber: defineMessage({
      key: 'campaigns.messaging.channel.viber',
      source: 'Viber',
      description: 'Email and SMS sending screen of the dashboard: text "channel.viber".',
      ui_element: 'message',
    }),
    slack: defineMessage({
      key: 'campaigns.messaging.channel.slack',
      source: 'Slack',
      description: 'Email and SMS sending screen of the dashboard: text "channel.slack".',
      ui_element: 'message',
    }),
  },
  purpose: {
    all: defineMessage({
      key: 'campaigns.messaging.purpose.all',
      source: 'All messages',
      description: 'Email and SMS sending screen of the dashboard: text "purpose.all".',
      ui_element: 'message',
    }),
    transactional: defineMessage({
      key: 'campaigns.messaging.purpose.transactional',
      source: 'Order and account messages',
      description: 'Email and SMS sending screen of the dashboard: text "purpose.transactional".',
      ui_element: 'message',
    }),
    marketing: defineMessage({
      key: 'campaigns.messaging.purpose.marketing',
      source: 'Marketing',
      description: 'Email and SMS sending screen of the dashboard: text "purpose.marketing".',
      ui_element: 'message',
    }),
  },
  providers: {
    add: defineMessage({
      key: 'campaigns.messaging.providers.add',
      source: 'Add service',
      description: 'Email and SMS sending screen of the dashboard: text "providers.add".',
      ui_element: 'message',
    }),
    column: {
      name: defineMessage({
        key: 'campaigns.messaging.providers.column.name',
        source: 'Service',
        description: 'Email and SMS sending screen of the dashboard: text "providers.column.name".',
        ui_element: 'message',
      }),
      purpose: defineMessage({
        key: 'campaigns.messaging.providers.column.purpose',
        source: 'Used for',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.column.purpose".',
        ui_element: 'message',
      }),
      status: defineMessage({
        key: 'campaigns.messaging.providers.column.status',
        source: 'Status',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.column.status".',
        ui_element: 'message',
      }),
      rate: defineMessage({
        key: 'campaigns.messaging.providers.column.rate',
        source: 'Speed',
        description: 'Email and SMS sending screen of the dashboard: text "providers.column.rate".',
        ui_element: 'message',
      }),
      tracking: defineMessage({
        key: 'campaigns.messaging.providers.column.tracking',
        source: 'Link domain',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.column.tracking".',
        ui_element: 'message',
      }),
    },
    none: defineMessage({
      key: 'campaigns.messaging.providers.none',
      source: 'No sending service for this channel.',
      description: 'Email and SMS sending screen of the dashboard: text "providers.none".',
      ui_element: 'message',
    }),
    default: defineMessage({
      key: 'campaigns.messaging.providers.default',
      source: 'Default',
      description: 'Email and SMS sending screen of the dashboard: text "providers.default".',
      ui_element: 'message',
    }),
    makeDefault: defineMessage({
      key: 'campaigns.messaging.providers.make_default',
      source: 'Make default',
      description: 'Email and SMS sending screen of the dashboard: text "providers.make_default".',
      ui_element: 'message',
    }),
    test: defineMessage({
      key: 'campaigns.messaging.providers.test',
      source: 'Test',
      description: 'Email and SMS sending screen of the dashboard: text "providers.test".',
      ui_element: 'message',
    }),
    testOk: defineMessage({
      key: 'campaigns.messaging.providers.test_ok',
      source: 'The service answered.',
      description: 'Email and SMS sending screen of the dashboard: text "providers.test_ok".',
      ui_element: 'message',
    }),
    disable: defineMessage({
      key: 'campaigns.messaging.providers.disable',
      source: 'Disable',
      description: 'Email and SMS sending screen of the dashboard: text "providers.disable".',
      ui_element: 'message',
    }),
    enable: defineMessage({
      key: 'campaigns.messaging.providers.enable',
      source: 'Enable',
      description: 'Email and SMS sending screen of the dashboard: text "providers.enable".',
      ui_element: 'message',
    }),
    remove: defineMessage({
      key: 'campaigns.messaging.providers.remove',
      source: 'Remove',
      description: 'Email and SMS sending screen of the dashboard: text "providers.remove".',
      ui_element: 'message',
    }),
    removeTitle: defineMessage({
      key: 'campaigns.messaging.providers.remove_title',
      source: 'Remove {name}?',
      description: 'Email and SMS sending screen of the dashboard: text "providers.remove_title".',
      ui_element: 'message',
      placeholders: [{ name: 'name', type: 'string', example: 'Example' }],
    }),
    removeBody: defineMessage({
      key: 'campaigns.messaging.providers.remove_body',
      source:
        'Messages of this channel go through the other services. Sending addresses tied to it use any service of the channel.',
      description: 'Email and SMS sending screen of the dashboard: text "providers.remove_body".',
      ui_element: 'message',
    }),
    rate: defineMessage({
      key: 'campaigns.messaging.providers.rate',
      source: '{rate} per second',
      description: 'Email and SMS sending screen of the dashboard: text "providers.rate".',
      ui_element: 'message',
      placeholders: [{ name: 'rate', type: 'string', example: 'Example' }],
    }),
    lastError: defineMessage({
      key: 'campaigns.messaging.providers.last_error',
      source: 'Last error: {error}',
      description: 'Email and SMS sending screen of the dashboard: text "providers.last_error".',
      ui_element: 'message',
      placeholders: [{ name: 'error', type: 'string', example: 'Example' }],
    }),
    status: {
      active: defineMessage({
        key: 'campaigns.messaging.providers.status.active',
        source: 'Active',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.status.active".',
        ui_element: 'message',
      }),
      disabled: defineMessage({
        key: 'campaigns.messaging.providers.status.disabled',
        source: 'Disabled',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.status.disabled".',
        ui_element: 'message',
      }),
      error: defineMessage({
        key: 'campaigns.messaging.providers.status.error',
        source: 'Error',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.status.error".',
        ui_element: 'message',
      }),
    },
    trackingHint: defineMessage({
      key: 'campaigns.messaging.providers.tracking_hint',
      source: 'Add a CNAME record pointing to {target}.',
      description: 'Email and SMS sending screen of the dashboard: text "providers.tracking_hint".',
      ui_element: 'message',
      placeholders: [{ name: 'target', type: 'string', example: 'Example' }],
    }),
    verifyTracking: defineMessage({
      key: 'campaigns.messaging.providers.verify_tracking',
      source: 'Check now',
      description:
        'Email and SMS sending screen of the dashboard: text "providers.verify_tracking".',
      ui_element: 'message',
    }),
    trackingStatus: {
      pending: defineMessage({
        key: 'campaigns.messaging.providers.tracking_status.pending',
        source: 'Waiting for DNS',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.tracking_status.pending".',
        ui_element: 'message',
      }),
      verified: defineMessage({
        key: 'campaigns.messaging.providers.tracking_status.verified',
        source: 'Verified',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.tracking_status.verified".',
        ui_element: 'message',
      }),
      failed: defineMessage({
        key: 'campaigns.messaging.providers.tracking_status.failed',
        source: 'Failed',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.tracking_status.failed".',
        ui_element: 'message',
      }),
    },
    form: {
      title: defineMessage({
        key: 'campaigns.messaging.providers.form.title',
        source: 'Add a sending service',
        description: 'Email and SMS sending screen of the dashboard: text "providers.form.title".',
        ui_element: 'message',
      }),
      channel: defineMessage({
        key: 'campaigns.messaging.providers.form.channel',
        source: 'Channel',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.channel".',
        ui_element: 'message',
      }),
      connection: defineMessage({
        key: 'campaigns.messaging.providers.form.connection',
        source: 'Connection',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.connection".',
        ui_element: 'message',
      }),
      connectionHint: defineMessage({
        key: 'campaigns.messaging.providers.form.connection_hint',
        source:
          'Connect the service under Apps & integrations first; its active connections are listed here.',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.connection_hint".',
        ui_element: 'message',
      }),
      noConnections: defineMessage({
        key: 'campaigns.messaging.providers.form.no_connections',
        source: 'No connection of this channel yet.',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.no_connections".',
        ui_element: 'message',
      }),
      name: defineMessage({
        key: 'campaigns.messaging.providers.form.name',
        source: 'Name',
        description: 'Email and SMS sending screen of the dashboard: text "providers.form.name".',
        ui_element: 'message',
      }),
      purpose: defineMessage({
        key: 'campaigns.messaging.providers.form.purpose',
        source: 'Used for',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.purpose".',
        ui_element: 'message',
      }),
      rate: defineMessage({
        key: 'campaigns.messaging.providers.form.rate',
        source: 'Most messages per second',
        description: 'Email and SMS sending screen of the dashboard: text "providers.form.rate".',
        ui_element: 'message',
      }),
      trackingDomain: defineMessage({
        key: 'campaigns.messaging.providers.form.tracking_domain',
        source: 'Link domain (optional)',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.tracking_domain".',
        ui_element: 'message',
      }),
      isDefault: defineMessage({
        key: 'campaigns.messaging.providers.form.is_default',
        source: 'Default for this channel and purpose',
        description:
          'Email and SMS sending screen of the dashboard: text "providers.form.is_default".',
        ui_element: 'message',
      }),
      save: defineMessage({
        key: 'campaigns.messaging.providers.form.save',
        source: 'Add service',
        description: 'Email and SMS sending screen of the dashboard: text "providers.form.save".',
        ui_element: 'message',
      }),
    },
  },
  senders: {
    add: defineMessage({
      key: 'campaigns.messaging.senders.add',
      source: 'Add address',
      description: 'Email and SMS sending screen of the dashboard: text "senders.add".',
      ui_element: 'message',
    }),
    empty: defineMessage({
      key: 'campaigns.messaging.senders.empty',
      source: 'No sending addresses yet.',
      description: 'Email and SMS sending screen of the dashboard: text "senders.empty".',
      ui_element: 'message',
    }),
    column: {
      from: defineMessage({
        key: 'campaigns.messaging.senders.column.from',
        source: 'From',
        description: 'Email and SMS sending screen of the dashboard: text "senders.column.from".',
        ui_element: 'message',
      }),
      name: defineMessage({
        key: 'campaigns.messaging.senders.column.name',
        source: 'Name',
        description: 'Email and SMS sending screen of the dashboard: text "senders.column.name".',
        ui_element: 'message',
      }),
      channel: defineMessage({
        key: 'campaigns.messaging.senders.column.channel',
        source: 'Channel',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.column.channel".',
        ui_element: 'message',
      }),
      domain: defineMessage({
        key: 'campaigns.messaging.senders.column.domain',
        source: 'Domain',
        description: 'Email and SMS sending screen of the dashboard: text "senders.column.domain".',
        ui_element: 'message',
      }),
      status: defineMessage({
        key: 'campaigns.messaging.senders.column.status',
        source: 'Status',
        description: 'Email and SMS sending screen of the dashboard: text "senders.column.status".',
        ui_element: 'message',
      }),
      dmarc: defineMessage({
        key: 'campaigns.messaging.senders.column.dmarc',
        source: 'DMARC',
        description: 'Email and SMS sending screen of the dashboard: text "senders.column.dmarc".',
        ui_element: 'message',
      }),
      default: defineMessage({
        key: 'campaigns.messaging.senders.column.default',
        source: 'Default',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.column.default".',
        ui_element: 'message',
      }),
    },
    status: {
      pending: defineMessage({
        key: 'campaigns.messaging.senders.status.pending',
        source: 'Pending',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.status.pending".',
        ui_element: 'message',
      }),
      verified: defineMessage({
        key: 'campaigns.messaging.senders.status.verified',
        source: 'Verified',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.status.verified".',
        ui_element: 'message',
      }),
      failed: defineMessage({
        key: 'campaigns.messaging.senders.status.failed',
        source: 'Failed',
        description: 'Email and SMS sending screen of the dashboard: text "senders.status.failed".',
        ui_element: 'message',
      }),
      degraded: defineMessage({
        key: 'campaigns.messaging.senders.status.degraded',
        source: 'Needs attention',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.status.degraded".',
        ui_element: 'message',
      }),
    },
    dmarc: {
      none: defineMessage({
        key: 'campaigns.messaging.senders.dmarc.none',
        source: 'none',
        description: 'Email and SMS sending screen of the dashboard: text "senders.dmarc.none".',
        ui_element: 'message',
      }),
      quarantine: defineMessage({
        key: 'campaigns.messaging.senders.dmarc.quarantine',
        source: 'quarantine',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.dmarc.quarantine".',
        ui_element: 'message',
      }),
      reject: defineMessage({
        key: 'campaigns.messaging.senders.dmarc.reject',
        source: 'reject',
        description: 'Email and SMS sending screen of the dashboard: text "senders.dmarc.reject".',
        ui_element: 'message',
      }),
      missing: defineMessage({
        key: 'campaigns.messaging.senders.dmarc.missing',
        source: 'missing',
        description: 'Email and SMS sending screen of the dashboard: text "senders.dmarc.missing".',
        ui_element: 'message',
      }),
    },
    detail: {
      records: defineMessage({
        key: 'campaigns.messaging.senders.detail.records',
        source: 'DNS records',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.records".',
        ui_element: 'message',
      }),
      guidance: defineMessage({
        key: 'campaigns.messaging.senders.detail.guidance',
        source:
          'Add these records at your DNS provider (for example Cloudflare, GoDaddy or your hosting control panel). Changes can take up to 48 hours to appear.',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.guidance".',
        ui_element: 'message',
      }),
      type: defineMessage({
        key: 'campaigns.messaging.senders.detail.type',
        source: 'Type',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.type".',
        ui_element: 'message',
      }),
      host: defineMessage({
        key: 'campaigns.messaging.senders.detail.host',
        source: 'Host',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.host".',
        ui_element: 'message',
      }),
      value: defineMessage({
        key: 'campaigns.messaging.senders.detail.value',
        source: 'Value',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.value".',
        ui_element: 'message',
      }),
      purpose: defineMessage({
        key: 'campaigns.messaging.senders.detail.purpose',
        source: 'Purpose',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.purpose".',
        ui_element: 'message',
      }),
      status: defineMessage({
        key: 'campaigns.messaging.senders.detail.status',
        source: 'Status',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.status".',
        ui_element: 'message',
      }),
      copy: defineMessage({
        key: 'campaigns.messaging.senders.detail.copy',
        source: 'Copy',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.copy".',
        ui_element: 'message',
      }),
      copied: defineMessage({
        key: 'campaigns.messaging.senders.detail.copied',
        source: 'Copied',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.copied".',
        ui_element: 'message',
      }),
      lastChecked: defineMessage({
        key: 'campaigns.messaging.senders.detail.last_checked',
        source: 'Last checked {at}',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.last_checked".',
        ui_element: 'message',
        placeholders: [{ name: 'at', type: 'string', example: 'Example' }],
      }),
      neverChecked: defineMessage({
        key: 'campaigns.messaging.senders.detail.never_checked',
        source: 'Not checked yet',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.never_checked".',
        ui_element: 'message',
      }),
      checkNow: defineMessage({
        key: 'campaigns.messaging.senders.detail.check_now',
        source: 'Check now',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.check_now".',
        ui_element: 'message',
      }),
      makeDefault: defineMessage({
        key: 'campaigns.messaging.senders.detail.make_default',
        source: 'Make default',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.make_default".',
        ui_element: 'message',
      }),
      remove: defineMessage({
        key: 'campaigns.messaging.senders.detail.remove',
        source: 'Remove',
        description: 'Email and SMS sending screen of the dashboard: text "senders.detail.remove".',
        ui_element: 'message',
      }),
      removeTitle: defineMessage({
        key: 'campaigns.messaging.senders.detail.remove_title',
        source: 'Remove {from}?',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.remove_title".',
        ui_element: 'message',
        placeholders: [{ name: 'from', type: 'string', example: 'Example' }],
      }),
      removeBody: defineMessage({
        key: 'campaigns.messaging.senders.detail.remove_body',
        source: 'Messages that used this address are sent from the default address of the channel.',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.remove_body".',
        ui_element: 'message',
      }),
      noRecords: defineMessage({
        key: 'campaigns.messaging.senders.detail.no_records',
        source: 'This address needs no DNS records.',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.detail.no_records".',
        ui_element: 'message',
      }),
    },
    recordPurpose: {
      spf: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.spf',
        source: 'SPF',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.spf".',
        ui_element: 'message',
      }),
      dkim: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.dkim',
        source: 'DKIM',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.dkim".',
        ui_element: 'message',
      }),
      dmarc: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.dmarc',
        source: 'DMARC',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.dmarc".',
        ui_element: 'message',
      }),
      return_path: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.return_path',
        source: 'Return path',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.return_path".',
        ui_element: 'message',
      }),
      tracking: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.tracking',
        source: 'Links',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.tracking".',
        ui_element: 'message',
      }),
      verification: defineMessage({
        key: 'campaigns.messaging.senders.record_purpose.verification',
        source: 'Ownership',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_purpose.verification".',
        ui_element: 'message',
      }),
    },
    recordStatus: {
      pending: defineMessage({
        key: 'campaigns.messaging.senders.record_status.pending',
        source: 'Not found',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_status.pending".',
        ui_element: 'message',
      }),
      verified: defineMessage({
        key: 'campaigns.messaging.senders.record_status.verified',
        source: 'Found',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_status.verified".',
        ui_element: 'message',
      }),
      failed: defineMessage({
        key: 'campaigns.messaging.senders.record_status.failed',
        source: 'Missing',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.record_status.failed".',
        ui_element: 'message',
      }),
    },
    form: {
      title: defineMessage({
        key: 'campaigns.messaging.senders.form.title',
        source: 'Add a sending address',
        description: 'Email and SMS sending screen of the dashboard: text "senders.form.title".',
        ui_element: 'message',
      }),
      channel: defineMessage({
        key: 'campaigns.messaging.senders.form.channel',
        source: 'Channel',
        description: 'Email and SMS sending screen of the dashboard: text "senders.form.channel".',
        ui_element: 'message',
      }),
      fromEmail: defineMessage({
        key: 'campaigns.messaging.senders.form.from_email',
        source: 'Email address',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.from_email".',
        ui_element: 'message',
      }),
      fromName: defineMessage({
        key: 'campaigns.messaging.senders.form.from_name',
        source: 'Name customers see',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.from_name".',
        ui_element: 'message',
      }),
      replyTo: defineMessage({
        key: 'campaigns.messaging.senders.form.reply_to',
        source: 'Reply-to address (optional)',
        description: 'Email and SMS sending screen of the dashboard: text "senders.form.reply_to".',
        ui_element: 'message',
      }),
      smsSender: defineMessage({
        key: 'campaigns.messaging.senders.form.sms_sender',
        source: 'Sender number or name',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.sms_sender".',
        ui_element: 'message',
      }),
      viberName: defineMessage({
        key: 'campaigns.messaging.senders.form.viber_name',
        source: 'Approved Viber sender name',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.viber_name".',
        ui_element: 'message',
      }),
      provider: defineMessage({
        key: 'campaigns.messaging.senders.form.provider',
        source: 'Sending service',
        description: 'Email and SMS sending screen of the dashboard: text "senders.form.provider".',
        ui_element: 'message',
      }),
      anyProvider: defineMessage({
        key: 'campaigns.messaging.senders.form.any_provider',
        source: 'Default service of the channel',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.any_provider".',
        ui_element: 'message',
      }),
      isDefault: defineMessage({
        key: 'campaigns.messaging.senders.form.is_default',
        source: 'Default address of the channel',
        description:
          'Email and SMS sending screen of the dashboard: text "senders.form.is_default".',
        ui_element: 'message',
      }),
      save: defineMessage({
        key: 'campaigns.messaging.senders.form.save',
        source: 'Add address',
        description: 'Email and SMS sending screen of the dashboard: text "senders.form.save".',
        ui_element: 'message',
      }),
    },
  },
  topics: {
    add: defineMessage({
      key: 'campaigns.messaging.topics.add',
      source: 'Add type',
      description: 'Email and SMS sending screen of the dashboard: text "topics.add".',
      ui_element: 'message',
    }),
    empty: defineMessage({
      key: 'campaigns.messaging.topics.empty',
      source: 'No types of email yet.',
      description: 'Email and SMS sending screen of the dashboard: text "topics.empty".',
      ui_element: 'message',
    }),
    column: {
      name: defineMessage({
        key: 'campaigns.messaging.topics.column.name',
        source: 'Type of email',
        description: 'Email and SMS sending screen of the dashboard: text "topics.column.name".',
        ui_element: 'message',
      }),
      channels: defineMessage({
        key: 'campaigns.messaging.topics.column.channels',
        source: 'Channels',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.column.channels".',
        ui_element: 'message',
      }),
      defaultStatus: defineMessage({
        key: 'campaigns.messaging.topics.column.default_status',
        source: 'Who receives it',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.column.default_status".',
        ui_element: 'message',
      }),
      flags: defineMessage({
        key: 'campaigns.messaging.topics.column.flags',
        source: 'Settings',
        description: 'Email and SMS sending screen of the dashboard: text "topics.column.flags".',
        ui_element: 'message',
      }),
      actions: defineMessage({
        key: 'campaigns.messaging.topics.column.actions',
        source: 'Actions',
        description: 'Email and SMS sending screen of the dashboard: text "topics.column.actions".',
        ui_element: 'message',
      }),
    },
    defaultStatus: {
      opted_in: defineMessage({
        key: 'campaigns.messaging.topics.default_status.opted_in',
        source: 'Everyone who agreed to this channel',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.default_status.opted_in".',
        ui_element: 'message',
      }),
      opted_out: defineMessage({
        key: 'campaigns.messaging.topics.default_status.opted_out',
        source: 'Only who signs up',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.default_status.opted_out".',
        ui_element: 'message',
      }),
    },
    system: defineMessage({
      key: 'campaigns.messaging.topics.system',
      source: 'Built in',
      description: 'Email and SMS sending screen of the dashboard: text "topics.system".',
      ui_element: 'message',
    }),
    archived: defineMessage({
      key: 'campaigns.messaging.topics.archived',
      source: 'Archived',
      description: 'Email and SMS sending screen of the dashboard: text "topics.archived".',
      ui_element: 'message',
    }),
    hidden: defineMessage({
      key: 'campaigns.messaging.topics.hidden',
      source: 'Hidden',
      description: 'Email and SMS sending screen of the dashboard: text "topics.hidden".',
      ui_element: 'message',
    }),
    doubleOptIn: defineMessage({
      key: 'campaigns.messaging.topics.double_opt_in',
      source: 'Confirmed by email',
      description: 'Email and SMS sending screen of the dashboard: text "topics.double_opt_in".',
      ui_element: 'message',
    }),
    edit: defineMessage({
      key: 'campaigns.messaging.topics.edit',
      source: 'Edit',
      description: 'Email and SMS sending screen of the dashboard: text "topics.edit".',
      ui_element: 'message',
    }),
    moveUp: defineMessage({
      key: 'campaigns.messaging.topics.move_up',
      source: 'Move {name} up',
      description: 'Email and SMS sending screen of the dashboard: text "topics.move_up".',
      ui_element: 'message',
      placeholders: [{ name: 'name', type: 'string', example: 'Example' }],
    }),
    moveDown: defineMessage({
      key: 'campaigns.messaging.topics.move_down',
      source: 'Move {name} down',
      description: 'Email and SMS sending screen of the dashboard: text "topics.move_down".',
      ui_element: 'message',
      placeholders: [{ name: 'name', type: 'string', example: 'Example' }],
    }),
    archive: defineMessage({
      key: 'campaigns.messaging.topics.archive',
      source: 'Archive',
      description: 'Email and SMS sending screen of the dashboard: text "topics.archive".',
      ui_element: 'message',
    }),
    restore: defineMessage({
      key: 'campaigns.messaging.topics.restore',
      source: 'Restore',
      description: 'Email and SMS sending screen of the dashboard: text "topics.restore".',
      ui_element: 'message',
    }),
    archiveTitle: defineMessage({
      key: 'campaigns.messaging.topics.archive_title',
      source: 'Archive {name}?',
      description: 'Email and SMS sending screen of the dashboard: text "topics.archive_title".',
      ui_element: 'message',
      placeholders: [{ name: 'name', type: 'string', example: 'Example' }],
    }),
    archiveBody: defineMessage({
      key: 'campaigns.messaging.topics.archive_body',
      source:
        'This type leaves the preferences page and takes no new sign-ups. What customers already agreed to is kept.',
      description: 'Email and SMS sending screen of the dashboard: text "topics.archive_body".',
      ui_element: 'message',
    }),
    form: {
      createTitle: defineMessage({
        key: 'campaigns.messaging.topics.form.create_title',
        source: 'Add a type of email',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.create_title".',
        ui_element: 'message',
      }),
      editTitle: defineMessage({
        key: 'campaigns.messaging.topics.form.edit_title',
        source: 'Edit {name}',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.edit_title".',
        ui_element: 'message',
        placeholders: [{ name: 'name', type: 'string', example: 'Example' }],
      }),
      key: defineMessage({
        key: 'campaigns.messaging.topics.form.key',
        source: 'Short code',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.key".',
        ui_element: 'message',
      }),
      keyHint: defineMessage({
        key: 'campaigns.messaging.topics.form.key_hint',
        source:
          'Lower-case letters, digits and underscores. Used by developers; it cannot change later.',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.key_hint".',
        ui_element: 'message',
      }),
      name: defineMessage({
        key: 'campaigns.messaging.topics.form.name',
        source: 'Name',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.name".',
        ui_element: 'message',
      }),
      description: defineMessage({
        key: 'campaigns.messaging.topics.form.description',
        source: 'Description (shown on the preferences page)',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.description".',
        ui_element: 'message',
      }),
      channels: defineMessage({
        key: 'campaigns.messaging.topics.form.channels',
        source: 'Channels',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.channels".',
        ui_element: 'message',
      }),
      defaultStatus: defineMessage({
        key: 'campaigns.messaging.topics.form.default_status',
        source: 'Who receives it',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.default_status".',
        ui_element: 'message',
      }),
      defaultHint: defineMessage({
        key: 'campaigns.messaging.topics.form.default_hint',
        source: 'SMS, WhatsApp and Viber always need an explicit sign-up to the topic.',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.default_hint".',
        ui_element: 'message',
      }),
      isPublic: defineMessage({
        key: 'campaigns.messaging.topics.form.is_public',
        source: 'Show on the preferences page',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.is_public".',
        ui_element: 'message',
      }),
      doubleOptIn: defineMessage({
        key: 'campaigns.messaging.topics.form.double_opt_in',
        source: 'Always ask people to confirm this sign-up by email',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.form.double_opt_in".',
        ui_element: 'message',
      }),
      save: defineMessage({
        key: 'campaigns.messaging.topics.form.save',
        source: 'Save type',
        description: 'Email and SMS sending screen of the dashboard: text "topics.form.save".',
        ui_element: 'message',
      }),
    },
    center: {
      title: defineMessage({
        key: 'campaigns.messaging.topics.center.title',
        source: 'Preferences page',
        description: 'Email and SMS sending screen of the dashboard: text "topics.center.title".',
        ui_element: 'message',
      }),
      mode: defineMessage({
        key: 'campaigns.messaging.topics.center.mode',
        source: 'Where customers change what they receive',
        description: 'Email and SMS sending screen of the dashboard: text "topics.center.mode".',
        ui_element: 'message',
      }),
      hosted: defineMessage({
        key: 'campaigns.messaging.topics.center.hosted',
        source: 'A page we host',
        description: 'Email and SMS sending screen of the dashboard: text "topics.center.hosted".',
        ui_element: 'message',
      }),
      headless: defineMessage({
        key: 'campaigns.messaging.topics.center.headless',
        source: 'My own website',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.headless".',
        ui_element: 'message',
      }),
      headlessUrl: defineMessage({
        key: 'campaigns.messaging.topics.center.headless_url',
        source: 'Address of my preferences page',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.headless_url".',
        ui_element: 'message',
      }),
      headlessHint: defineMessage({
        key: 'campaigns.messaging.topics.center.headless_hint',
        source: 'Unsubscribe and preference links lead there. Your developer connects the page.',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.headless_hint".',
        ui_element: 'message',
      }),
      globalUnsubscribe: defineMessage({
        key: 'campaigns.messaging.topics.center.global_unsubscribe',
        source: 'Offer "Unsubscribe from all marketing"',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.global_unsubscribe".',
        ui_element: 'message',
      }),
      oneClick: defineMessage({
        key: 'campaigns.messaging.topics.center.one_click',
        source: 'One-click unsubscribe from an email',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.one_click".',
        ui_element: 'message',
      }),
      oneClickTopic: defineMessage({
        key: 'campaigns.messaging.topics.center.one_click_topic',
        source: 'Unsubscribes from the type of that email',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.one_click_topic".',
        ui_element: 'message',
      }),
      oneClickAll: defineMessage({
        key: 'campaigns.messaging.topics.center.one_click_all',
        source: 'Unsubscribes from all marketing emails',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.one_click_all".',
        ui_element: 'message',
      }),
      help: defineMessage({
        key: 'campaigns.messaging.topics.center.help',
        source:
          'Every marketing email links to a page where customers choose which emails they get.',
        description: 'Email and SMS sending screen of the dashboard: text "topics.center.help".',
        ui_element: 'message',
      }),
      urlInvalid: defineMessage({
        key: 'campaigns.messaging.topics.center.url_invalid',
        source: 'Enter a full address, for example https://shop.example/preferences.',
        description:
          'Email and SMS sending screen of the dashboard: text "topics.center.url_invalid".',
        ui_element: 'message',
      }),
      saved: defineMessage({
        key: 'campaigns.messaging.topics.center.saved',
        source: 'Preferences page saved.',
        description: 'Email and SMS sending screen of the dashboard: text "topics.center.saved".',
        ui_element: 'message',
      }),
    },
  },
  limits: {
    add: defineMessage({
      key: 'campaigns.messaging.limits.add',
      source: 'Add a limit',
      description: 'Email and SMS sending screen, limits tab: text limits.add.',
      ui_element: 'message',
    }),
    howOftenHint: defineMessage({
      key: 'campaigns.messaging.limits.how_often_hint',
      source: 'Applies to marketing emails only. Order and account emails are always sent.',
      description: 'Email and SMS sending screen, limits tab: text limits.how_often_hint.',
      ui_element: 'message',
    }),
    none: defineMessage({
      key: 'campaigns.messaging.limits.none',
      source: 'There is no limit.',
      description: 'Email and SMS sending screen, limits tab: text limits.none.',
      ui_element: 'message',
    }),
    perDays: defineMessage({
      key: 'campaigns.messaging.limits.per_days',
      source: '{days, plural, one {# day} other {# days}}',
      description: 'Email and SMS sending screen of the dashboard: text "limits.per_days".',
      ui_element: 'message',
      placeholders: [{ name: 'days', type: 'number', example: '7' }],
    }),
    window: defineMessage({
      key: 'campaigns.messaging.limits.window',
      source: 'Within',
      description: 'Email and SMS sending screen of the dashboard: text "limits.window".',
      ui_element: 'message',
    }),
    overShort: defineMessage({
      key: 'campaigns.messaging.limits.over_short',
      source: 'Over the limit',
      description: 'Email and SMS sending screen of the dashboard: text "limits.over_short".',
      ui_element: 'message',
    }),
    status: defineMessage({
      key: 'campaigns.messaging.limits.status',
      source: 'Status',
      description: 'Email and SMS sending screen of the dashboard: text "limits.status".',
      ui_element: 'message',
    }),
    isOn: defineMessage({
      key: 'campaigns.messaging.limits.is_on',
      source: 'On',
      description: 'Email and SMS sending screen of the dashboard: text "limits.is_on".',
      ui_element: 'message',
    }),
    isOff: defineMessage({
      key: 'campaigns.messaging.limits.is_off',
      source: 'Off',
      description: 'Email and SMS sending screen of the dashboard: text "limits.is_off".',
      ui_element: 'message',
    }),
    edit: defineMessage({
      key: 'campaigns.messaging.limits.edit',
      source: 'Edit limit',
      description: 'Email and SMS sending screen of the dashboard: text "limits.edit".',
      ui_element: 'message',
    }),
    on: defineMessage({
      key: 'campaigns.messaging.limits.on',
      source: 'Limit is on',
      description: 'Email and SMS sending screen, limits tab: text limits.on.',
      ui_element: 'message',
    }),
    maximum: defineMessage({
      key: 'campaigns.messaging.limits.maximum',
      source: 'Emails at most',
      description: 'Email and SMS sending screen, limits tab: text limits.maximum.',
      ui_element: 'message',
    }),
    days: defineMessage({
      key: 'campaigns.messaging.limits.days',
      source: 'Within this many days',
      description: 'Email and SMS sending screen, limits tab: text limits.days.',
      ui_element: 'message',
    }),
    over: defineMessage({
      key: 'campaigns.messaging.limits.over',
      source: 'When an email is over the limit',
      description: 'Email and SMS sending screen, limits tab: text limits.over.',
      ui_element: 'message',
    }),
    drop: defineMessage({
      key: 'campaigns.messaging.limits.drop',
      source: "Don't send it",
      description: 'Email and SMS sending screen, limits tab: text limits.drop.',
      ui_element: 'message',
    }),
    delay: defineMessage({
      key: 'campaigns.messaging.limits.delay',
      source: 'Send it later, within a day',
      description: 'Email and SMS sending screen, limits tab: text limits.delay.',
      ui_element: 'message',
    }),
    save: defineMessage({
      key: 'campaigns.messaging.limits.save',
      source: 'Save',
      description: 'Email and SMS sending screen, limits tab: text limits.save.',
      ui_element: 'message',
    }),
    saved: defineMessage({
      key: 'campaigns.messaging.limits.saved',
      source: 'Saved.',
      description: 'Email and SMS sending screen, limits tab: text limits.saved.',
      ui_element: 'message',
    }),
    remove: defineMessage({
      key: 'campaigns.messaging.limits.remove',
      source: 'Remove limit',
      description: 'Email and SMS sending screen, limits tab: text limits.remove.',
      ui_element: 'message',
    }),
    removeTitle: defineMessage({
      key: 'campaigns.messaging.limits.remove_title',
      source: 'Remove this limit?',
      description: 'Email and SMS sending screen, limits tab: text limits.remove_title.',
      ui_element: 'message',
    }),
    removeBody: defineMessage({
      key: 'campaigns.messaging.limits.remove_body',
      source: 'Customers can then receive more emails.',
      description: 'Email and SMS sending screen, limits tab: text limits.remove_body.',
      ui_element: 'message',
    }),
    quietTitle: defineMessage({
      key: 'campaigns.messaging.limits.quiet_title',
      source: 'Quiet hours',
      description: 'Email and SMS sending screen, limits tab: text limits.quiet_title.',
      ui_element: 'message',
    }),
    quietHint: defineMessage({
      key: 'campaigns.messaging.limits.quiet_hint',
      source:
        "Marketing emails due in these hours wait until they end. The customer's local time is used.",
      description: 'Email and SMS sending screen, limits tab: text limits.quiet_hint.',
      ui_element: 'message',
    }),
    quietOn: defineMessage({
      key: 'campaigns.messaging.limits.quiet_on',
      source: 'Hold marketing emails at night',
      description: 'Email and SMS sending screen, limits tab: text limits.quiet_on.',
      ui_element: 'message',
    }),
    from: defineMessage({
      key: 'campaigns.messaging.limits.from',
      source: 'From',
      description: 'Email and SMS sending screen, limits tab: text limits.from.',
      ui_element: 'message',
    }),
    to: defineMessage({
      key: 'campaigns.messaging.limits.to',
      source: 'Until',
      description: 'Email and SMS sending screen, limits tab: text limits.to.',
      ui_element: 'message',
    }),
  },
};
