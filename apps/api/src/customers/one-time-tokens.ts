import { generateToken, hashToken } from '@commerce/auth';
import { customerError, renderUrlTemplate, type UrlTemplateKey } from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { ChannelLinks } from './ports.js';

// F14 §5.6 one-time tokens (BR-F14-20): 32 random bytes, only the SHA-256 is stored, single use,
// and a newer token of the same kind for the same target invalidates the older ones.

type TokenKind = schema.CustomerTokenKind;
type TokenRow = schema.CustomerTokenRow;

/** F14 §5.6 lifetimes. */
export const TOKEN_TTL_MS: Partial<Record<TokenKind, number>> = {
  email_confirmation: 72 * 3_600_000,
  password_reset: 60 * 60_000,
  set_password: 7 * 86_400_000,
  email_change: 24 * 3_600_000,
  account_deletion: 24 * 3_600_000,
};

export type IssueTokenInput = {
  kind: TokenKind;
  customerId: string;
  /** The address the link goes to: the account email, or the new email of an email change. */
  target: string;
  newEmail?: string;
  redirectUrl?: string | null;
  channelId?: string | null;
  ip: string | null;
  now: Date;
};

export async function issueToken(input: IssueTokenInput): Promise<string> {
  const ttl = TOKEN_TTL_MS[input.kind];
  if (ttl === undefined) throw new Error(`No lifetime for ${input.kind}`);
  await db
    .update(schema.customerToken)
    .set({ invalidated_at: input.now })
    .where(
      and(
        eq(schema.customerToken.kind, input.kind),
        eq(schema.customerToken.customer_id, input.customerId),
        sql`${schema.customerToken.consumed_at} is null`,
        sql`${schema.customerToken.invalidated_at} is null`,
      ),
    );
  const token = generateToken();
  await db.insert(schema.customerToken).values({
    kind: input.kind,
    customer_id: input.customerId,
    token_hash: hashToken(token),
    target: input.target,
    new_email: input.newEmail ?? null,
    redirect_url: input.redirectUrl ?? null,
    channel_id: input.channelId ?? null,
    expires_at: new Date(input.now.getTime() + ttl),
    requested_ip: input.ip,
  });
  return token;
}

/**
 * Consumes a token of one of `kinds`: INVALID_TOKEN when unknown, used, superseded or of another
 * kind; TOKEN_EXPIRED when only its lifetime has run out.
 */
export async function consumeToken(
  raw: string,
  kinds: readonly TokenKind[],
  now: Date,
): Promise<TokenRow> {
  const [row] = await db
    .select()
    .from(schema.customerToken)
    .where(eq(schema.customerToken.token_hash, hashToken(raw)))
    .limit(1)
    .for('update');
  if (
    !row ||
    !kinds.includes(row.kind) ||
    row.consumed_at !== null ||
    row.invalidated_at !== null ||
    row.customer_id === null
  ) {
    throw customerError('INVALID_TOKEN', 'token');
  }
  if (row.expires_at <= now) throw customerError('TOKEN_EXPIRED', 'token');
  await db
    .update(schema.customerToken)
    .set({ consumed_at: now })
    .where(eq(schema.customerToken.id, row.id));
  return row;
}

/**
 * The emailed link: the validated `redirect_url` with the token appended, else the channel's URL
 * template (F05 §5.2.1) rendered with the token; null when neither exists.
 */
export function linkFor(
  key: UrlTemplateKey,
  channel: ChannelLinks | null,
  values: { token: string; email?: string },
  options: { redirectUrl?: string | null; production: boolean; locale?: string | null },
): string | null {
  if (options.redirectUrl) {
    const url = new URL(options.redirectUrl);
    url.searchParams.set('token', values.token);
    if (values.email !== undefined && key !== 'email_change_confirmation') {
      url.searchParams.set('email', values.email);
    }
    return url.toString();
  }
  const template = channel?.templates[key];
  if (!channel || template === undefined) return null;
  const rendered = renderUrlTemplate(
    key,
    template,
    {
      baseUrl: channel.baseUrl,
      channelSlug: channel.slug,
      locale: options.locale ?? undefined,
      values: key === 'email_change_confirmation' ? { token: values.token } : values,
    },
    { production: options.production },
  );
  return rendered.ok ? rendered.url : null;
}
