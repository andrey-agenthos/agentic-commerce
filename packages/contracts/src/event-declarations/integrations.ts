// F24 §10.1 integration connection events (F24.2, F24.4). Payloads never carry a secret.
import { z } from 'zod';
import { eventRegistry } from '../events.js';

const ConnectionData = z
  .object({ connection: z.record(z.string(), z.unknown()) })
  .catchall(z.unknown());

const CONNECTION_SAMPLE = {
  connection: {
    id: 'con_2KpX7mQ2nWc9RtYb1KzLpE',
    definition_key: 'inpost',
    name: 'InPost – main',
    category: 'shipping',
    status: 'active',
    mode: 'live',
  },
};

export const integrationConnectionCreated = eventRegistry.define({
  type: 'integration.connection.created',
  emitterModule: 'F24',
  subjectType: 'integration_connection',
  description: 'An integration connection was created. Never carries credentials.',
  data: ConnectionData,
  sample: CONNECTION_SAMPLE,
  requiredPermission: 'integrations:read',
});

export const integrationConnectionUpdated = eventRegistry.define({
  type: 'integration.connection.updated',
  emitterModule: 'F24',
  subjectType: 'integration_connection',
  description:
    'An integration connection changed (settings, name, channels, credentials hint). `changes` lists the fields.',
  data: ConnectionData,
  sample: CONNECTION_SAMPLE,
  requiredPermission: 'integrations:read',
});

export const integrationConnectionStatusChanged = eventRegistry.define({
  type: 'integration.connection.status_changed',
  emitterModule: 'F24',
  subjectType: 'integration_connection',
  description: 'The status of an integration connection changed.',
  data: z.object({
    connection: z.record(z.string(), z.unknown()),
    from: z.string(),
    to: z.string(),
    reason: z.string().nullable(),
  }),
  sample: { ...CONNECTION_SAMPLE, from: 'draft', to: 'active', reason: null },
  requiredPermission: 'integrations:read',
});

export const integrationConnectionHealthChanged = eventRegistry.define({
  type: 'integration.connection.health_changed',
  emitterModule: 'F24',
  subjectType: 'integration_connection',
  description: 'The health of an active integration connection changed (F24 §8.4).',
  data: z.object({
    connection_id: z.string(),
    definition_key: z.string(),
    from: z.string(),
    to: z.string(),
    message: z.string().nullable(),
  }),
  sample: {
    connection_id: 'con_2KpX7mQ2nWc9RtYb1KzLpE',
    definition_key: 'inpost',
    from: 'healthy',
    to: 'error',
    message: 'Health checks failed 3 times in a row.',
  },
  requiredPermission: 'integrations:read',
});

export const integrationConnectionDeleted = eventRegistry.define({
  type: 'integration.connection.deleted',
  emitterModule: 'F24',
  subjectType: 'integration_connection',
  description:
    'An integration connection was deleted. `disabled_references` are the host configurations a forced delete disabled.',
  data: z.object({
    connection_id: z.string(),
    definition_key: z.string(),
    forced: z.boolean(),
    disabled_references: z.array(z.record(z.string(), z.unknown())),
  }),
  sample: {
    connection_id: 'con_2KpX7mQ2nWc9RtYb1KzLpE',
    definition_key: 'inpost',
    forced: false,
    disabled_references: [],
  },
  requiredPermission: 'integrations:read',
});
