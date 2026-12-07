// F04 §10.1 environment API key events (F04.2/F04.3). Org keys and PATs are audited, not emitted (§10).
import { z } from 'zod';
import { eventRegistry } from '../events.js';

const KeyData = z.object({ api_key: z.record(z.string(), z.unknown()) }).catchall(z.unknown());

const SAMPLE = {
  api_key: {
    id: 'key_2KpX7mQ2nWc9RtYb1KzLpE',
    kind: 'restricted',
    name: 'ERP sync',
    token_prefix: 'rk_live_',
    token_hint: 'a1b2',
    status: 'active',
  },
};

function keyEvent(type: string, description: string, sample: object = SAMPLE) {
  return eventRegistry.define({
    type,
    emitterModule: 'F04',
    subjectType: 'api_key',
    description,
    data: KeyData,
    sample: sample as z.input<typeof KeyData>,
    requiredPermission: 'api_keys:read',
  });
}

export const apiKeyCreated = keyEvent(
  'api_key.created',
  'An API key was created. Never carries the secret.',
);
export const apiKeyUpdated = keyEvent(
  'api_key.updated',
  'An API key changed; `changes` lists the fields.',
);
export const apiKeyRotated = keyEvent(
  'api_key.rotated',
  'An API key was rotated: `old_key`, `new_key`, `overlap_ends_at`.',
  {
    ...SAMPLE,
    old_key: SAMPLE.api_key,
    new_key: SAMPLE.api_key,
    overlap_ends_at: '2026-12-02T10:00:00Z',
  },
);
export const apiKeyRevoked = keyEvent(
  'api_key.revoked',
  'An API key was revoked: manually, as leaked, or when a rotation overlap ended.',
);
export const apiKeyExpiring = keyEvent(
  'api_key.expiring',
  'An API key expires (or its rotation overlap ends) within 14 days or 1 day.',
  {
    ...SAMPLE,
    expires_at: '2026-12-20T10:00:00Z',
  },
);
export const apiKeyExpired = keyEvent('api_key.expired', 'An API key reached its expiry.');
