import { defineMessage } from '../../shared/i18n';

export const roleMessages = {
  title: defineMessage({ key: 'roles.title', source: 'Roles' }),
  system: defineMessage({ key: 'roles.system', source: 'System role' }),
  custom: defineMessage({ key: 'roles.custom', source: 'Custom role' }),
  superAccess: defineMessage({
    key: 'roles.super_access',
    source: 'Holds every permission in every environment.',
  }),
  permissionsHeading: defineMessage({ key: 'roles.permissions', source: 'Permissions' }),
  noPermissions: defineMessage({ key: 'roles.no_permissions', source: 'No permissions.' }),
  sensitive: defineMessage({ key: 'roles.sensitive', source: 'Sensitive' }),
  members: defineMessage({ key: 'roles.members', source: '{count} members' }),
  levelOrg: defineMessage({ key: 'roles.level_org', source: 'Organization' }),
  levelStore: defineMessage({ key: 'roles.level_store', source: 'Store' }),
  summary: defineMessage({ key: 'roles.summary', source: '{kind} · {level} · {members}' }),
  listLabel: defineMessage({ key: 'roles.list_label', source: 'Roles' }),
} as const;
