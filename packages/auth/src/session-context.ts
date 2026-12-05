import { AsyncLocalStorage } from 'node:async_hooks';
import type { schema } from '@commerce/db';

type SessionAuthMethod = schema.SessionAuthMethod;

/**
 * What Better Auth cannot know when it creates a session row: how the person signed in and from
 * which browser. A handler sets it with `withSessionDraft` around the library call, and the
 * `session.create.before` hook of the staff instance merges it into the row (F01 §5.3).
 */
export type SessionDraft = {
  authMethod: SessionAuthMethod;
  deviceId: string;
  ip: string;
  userAgent: string | null;
  remember: boolean;
  idleTimeoutMinutes: number;
  /** `authenticated_at` + the absolute lifetime. */
  expiresAt: Date;
};

const storage = new AsyncLocalStorage<SessionDraft>();

export function withSessionDraft<T>(draft: SessionDraft, fn: () => Promise<T>): Promise<T> {
  return storage.run(draft, fn);
}

export function currentSessionDraft(): SessionDraft | undefined {
  return storage.getStore();
}
