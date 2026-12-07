// F04 §10.1 webhook endpoint events (F04.9/F04.10). Delivery outcomes are not events (they would recurse).
import { z } from 'zod';
import { eventRegistry } from '../events.js';

const EndpointData = z.object({
  id: z.string(),
  name: z.string(),
  target_url: z.string(),
  status: z.enum(['active', 'paused', 'disabled']),
  disabled_reason: z.string().nullable().optional(),
  failing_since: z.string().nullable().optional(),
  consecutive_failures: z.number().int().optional(),
  replay_job_id: z.string().nullable().optional(),
});

const SAMPLE = {
  id: 'whe_2KpX7mQ2nWc9RtYb1KzLpE',
  name: 'ERP orders',
  target_url: 'https://erp.example.pl/hooks/commerce',
  status: 'active' as const,
};

function endpointEvent(type: string, description: string, sample: object = SAMPLE) {
  return eventRegistry.define({
    type,
    emitterModule: 'F04',
    subjectType: 'webhook_endpoint',
    description,
    data: EndpointData,
    sample: sample as z.input<typeof EndpointData>,
    requiredPermission: 'webhooks:read',
  });
}

export const webhookEndpointCreated = endpointEvent(
  'webhook_endpoint.created',
  'A webhook endpoint was created.',
);
export const webhookEndpointUpdated = endpointEvent(
  'webhook_endpoint.updated',
  'A webhook endpoint changed: configuration, subscriptions, pause or resume.',
);
export const webhookEndpointDeleted = endpointEvent(
  'webhook_endpoint.deleted',
  'A webhook endpoint was deleted.',
);
export const webhookEndpointDisabled = endpointEvent(
  'webhook_endpoint.disabled',
  'A webhook endpoint was disabled: sustained failure, 410 Gone, blocked target or inactive app.',
  {
    ...SAMPLE,
    status: 'disabled',
    disabled_reason: 'auto_failure',
    failing_since: '2026-12-01T10:00:00Z',
    consecutive_failures: 20,
  },
);
export const webhookEndpointReenabled = endpointEvent(
  'webhook_endpoint.reenabled',
  'A disabled webhook endpoint was re-enabled, optionally with a replay of what it missed.',
  { ...SAMPLE, replay_job_id: 'whr_2KpX7mQ2nWc9RtYb1KzLpE' },
);
