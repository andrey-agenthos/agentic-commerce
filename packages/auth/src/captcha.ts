/**
 * The CAPTCHA hook of F01 §1.2: provider-agnostic, rendered by the dashboard, never solved by an
 * agent. The dashboard obtains a challenge token from the provider's widget and sends it as
 * `captcha_token`; the API only asks the provider whether the token is good.
 */
export type CaptchaVerifier = {
  verify(token: string, ip: string): Promise<boolean>;
};

/** Fails closed: until a provider is configured, no token is good (§14 rate limiting store rule). */
export class RejectingCaptchaVerifier implements CaptchaVerifier {
  verify(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** Accepts exactly the tokens it was given. For tests and local development. */
export class StaticCaptchaVerifier implements CaptchaVerifier {
  constructor(private readonly accepted: ReadonlySet<string>) {}

  verify(token: string): Promise<boolean> {
    return Promise.resolve(this.accepted.has(token));
  }
}

const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Cloudflare Turnstile (04 §9): works without Cloudflare as CDN. Any network failure is a refusal. */
export class TurnstileCaptchaVerifier implements CaptchaVerifier {
  constructor(
    private readonly secret: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 3000,
  ) {}

  async verify(token: string, ip: string): Promise<boolean> {
    try {
      const response = await this.fetchImpl(TURNSTILE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret: this.secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) return false;
      const body = (await response.json()) as { success?: unknown };
      return body.success === true;
    } catch {
      return false;
    }
  }
}
