import { ApiError } from '@commerce/contracts';
import { ALL, type Grant } from './grant.js';

/**
 * F02 §8.2 `authorize()`, the check every module calls with the grant of its principal. Steps 2
 * and 4 (permissions and channel restriction) are here; tenancy and status (1, 3) are the
 * gateway's, and step-up (5) is F01's. Throws the `ApiError` the spec names, returns the allowed
 * channel set otherwise.
 */

export type AuthorizeRequest = {
  /** Codes the operation declares (`op.required_codes`). */
  requiredCodes: readonly string[];
  /** Channel-scoped codes among them are checked against these channels. */
  channelScopedCodes?: readonly string[];
  /** The channels the operation touches (module-provided extractor); omitted for list operations. */
  channels?: readonly string[];
  isWrite?: boolean;
  isReadById?: boolean;
  /** The operation cannot be done by a channel-restricted principal (create/delete channel, …). */
  requiresUnrestrictedChannels?: boolean;
};

export function authorize(grant: Grant, request: AuthorizeRequest): void {
  for (const code of request.requiredCodes) {
    if (!grant.has(code)) {
      throw request.isReadById
        ? new ApiError({ code: 'NOT_FOUND' })
        : new ApiError({ code: 'PERMISSION_DENIED', details: { missing: code } });
    }
  }
  for (const code of request.channelScopedCodes ?? []) {
    const scope = grant.get(code);
    if (scope === undefined || scope === ALL) continue;
    const restricted = () =>
      new ApiError({ code: 'PERMISSION_DENIED', details: { reason: 'channel_restricted' } });
    if (request.requiresUnrestrictedChannels) throw restricted();
    const channels = request.channels ?? [];
    if (request.isWrite && !channels.every((channel) => scope.has(channel))) throw restricted();
    if (request.isReadById && channels.length > 0 && !channels.some((c) => scope.has(c))) {
      throw new ApiError({ code: 'NOT_FOUND' });
    }
  }
}

/** True when the grant holds `code`, for the given channel when it is channel-scoped. */
export function can(grant: Grant, code: string, channelId?: string): boolean {
  const scope = grant.get(code);
  if (scope === undefined) return false;
  if (scope === ALL || channelId === undefined) return true;
  return scope.has(channelId);
}
