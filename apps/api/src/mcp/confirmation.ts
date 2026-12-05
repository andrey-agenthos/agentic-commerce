import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** A confirmation token is valid for five minutes and for one use (BR-F04-93, 7.8). */
export const CONFIRMATION_TTL_SECONDS = 300;
const PREFIX = 'mcf_';

export type ConfirmationClaims = {
  /** The MCP session the token was issued to. */
  session: string;
  /** The operation it confirms. */
  tool: string;
  /** SHA-256 (hex) of the canonical arguments without `confirmation_token`. */
  hash: string;
  exp: number;
  nonce: string;
};

export type TokenVerdict = 'ok' | 'invalid' | 'expired' | 'used';

/**
 * Issues and verifies `mcf_` tokens: HMAC-signed claims, single use. The key is random per API
 * process; a session lives in one process in M0 (F04.16), so a token never outlives its key
 * usefully. F04.18 moves session state to Redis and gives the key a shared home with it.
 */
export class ConfirmationTokens {
  readonly #key: Buffer;
  readonly #used = new Map<string, number>();

  constructor(
    key: Buffer = randomBytes(32),
    private readonly now: () => number = Date.now,
  ) {
    this.#key = key;
  }

  issue(claims: Omit<ConfirmationClaims, 'exp' | 'nonce'>): string {
    const full: ConfirmationClaims = {
      ...claims,
      exp: Math.floor(this.now() / 1000) + CONFIRMATION_TTL_SECONDS,
      nonce: randomBytes(12).toString('base64url'),
    };
    const body = Buffer.from(JSON.stringify(full)).toString('base64url');
    return `${PREFIX}${body}.${this.sign(body)}`;
  }

  /** Checks signature, session, tool, arguments and expiry, and consumes the token when it is good. */
  consume(
    token: string,
    expected: Pick<ConfirmationClaims, 'session' | 'tool' | 'hash'>,
  ): TokenVerdict {
    if (!token.startsWith(PREFIX)) return 'invalid';
    const [body, signature] = token.slice(PREFIX.length).split('.');
    if (!body || !signature) return 'invalid';
    const wanted = Buffer.from(this.sign(body));
    const given = Buffer.from(signature);
    if (wanted.length !== given.length || !timingSafeEqual(wanted, given)) return 'invalid';
    let claims: ConfirmationClaims;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as ConfirmationClaims;
    } catch {
      return 'invalid';
    }
    if (
      claims.session !== expected.session ||
      claims.tool !== expected.tool ||
      claims.hash !== expected.hash
    ) {
      return 'invalid';
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    this.forgetExpired(nowSeconds);
    if (claims.exp <= nowSeconds) return 'expired';
    if (this.#used.has(claims.nonce)) return 'used';
    this.#used.set(claims.nonce, claims.exp);
    return 'ok';
  }

  private sign(body: string): string {
    return createHmac('sha256', this.#key).update(body).digest('base64url');
  }

  private forgetExpired(nowSeconds: number): void {
    for (const [nonce, exp] of this.#used) if (exp <= nowSeconds) this.#used.delete(nonce);
  }
}
