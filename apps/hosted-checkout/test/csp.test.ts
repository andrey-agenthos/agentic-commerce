import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from '../src/lib/csp';

describe('content security policy (F30 §14)', () => {
  it('allows scripts only with the request nonce and forbids framing', () => {
    const policy = contentSecurityPolicy('abc123', false);
    expect(policy).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(policy).not.toContain('unsafe-eval');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("form-action 'self' https:");
    expect(policy).toContain('upgrade-insecure-requests');
  });

  it('lets React debug in development and makes a fresh nonce each time', () => {
    expect(contentSecurityPolicy('n', true)).toContain("'unsafe-eval'");
    expect(newNonce()).not.toBe(newNonce());
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});
