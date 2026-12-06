// F01 §10.1 user events that organizations see. They are about a user, but a member's second
// factor matters to the organizations they belong to (BR-F01-34 audit, F02 `org.members:read`),
// so F01 emits one copy per organization with `emitOrganizationEvent`. Platform-only user events
// (sign-in, password) have no organization and no declaration yet.
import { z } from 'zod';
import { eventRegistry } from '../events.js';

const USR = 'usr_5QaX7mQ2nWc9RtYb1KzLpE';
const MFA = 'mfa_4PbX7mQ2nWc9RtYb1KzLpE';

const FactorData = z.object({
  user_id: z.string(),
  factor_id: z.string(),
  type: z.enum(['totp', 'webauthn', 'sms']),
  is_passwordless: z.boolean(),
  mfa_enabled: z.boolean(),
});

const FACTOR_SAMPLE = {
  user_id: USR,
  factor_id: MFA,
  type: 'totp' as const,
  is_passwordless: false,
  mfa_enabled: true,
};

export const userMfaFactorAdded = eventRegistry.define({
  type: 'user.mfa_factor_added',
  emitterModule: 'F01',
  subjectType: 'user',
  description: 'A member added a second sign-in factor (app, key, passkey or SMS).',
  data: FactorData,
  sample: FACTOR_SAMPLE,
  requiredPermission: 'org.members:read',
  containsPii: false,
});

export const userMfaFactorRemoved = eventRegistry.define({
  type: 'user.mfa_factor_removed',
  emitterModule: 'F01',
  subjectType: 'user',
  description: 'A member removed a second sign-in factor.',
  data: FactorData,
  sample: { ...FACTOR_SAMPLE, mfa_enabled: false },
  requiredPermission: 'org.members:read',
  containsPii: false,
});
