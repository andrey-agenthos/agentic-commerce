import { randomBytes } from 'node:crypto';
import type { schema } from '@commerce/db';
import type { DnsResolver } from './messaging-ports.js';

// F19 §5.20, §7.6, BR-F19-88: the DNS records a sender domain publishes, how each one is checked,
// and the verification state machine. Pure apart from the resolver, so tests run on a fake.

type DnsRecord = schema.SenderDnsRecord;
type Status = schema.SenderVerificationStatus;

/** Verified and degraded identities are looked at again after 24 h (§7.6). */
export const RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** pending → failed and degraded → failed after 72 h without valid records (§7.6). */
export const FAIL_AFTER_MS = 72 * 60 * 60 * 1000;
/** The host label of the ownership TXT record. */
export const VERIFICATION_LABEL = '_commerce-verification';

/** A record the provider asks for (F24 §9.6.5 `create_domain` / `get_domain_status`). */
export type ProviderRecord = {
  type: 'TXT' | 'CNAME' | 'MX';
  host: string;
  value: string;
  purpose: DnsRecord['purpose'];
};

export type RecordOptions = {
  /** Records of a provider that manages domains (DKIM CNAMEs, return path). */
  provider?: readonly ProviderRecord[];
  /** SPF include of the provider when it does not manage domains (`settings.spf_include`). */
  spfInclude?: string | null;
  /** DKIM selector of an SMTP relay (`settings.dkim_selector`): its key must be published. */
  dkimSelector?: string | null;
};

const record = (
  fields: Pick<DnsRecord, 'type' | 'host' | 'value' | 'purpose'>,
  required = true,
): DnsRecord => ({ ...fields, required, status: 'pending', last_checked_at: null });

const lower = (host: string) => host.toLowerCase().replace(/\.$/, '');

/**
 * The records an email identity of `domain` must publish. With a provider that manages domains its
 * DKIM, SPF and return-path records are used; otherwise an ownership TXT, the SPF record and (with
 * a selector) the relay's DKIM key. DMARC presence is always required (BR-F19-88).
 */
export function expectedRecords(domain: string, options: RecordOptions = {}): DnsRecord[] {
  const records: DnsRecord[] = [];
  const provider = options.provider ?? [];
  for (const item of provider) {
    if (item.purpose === 'dmarc') continue;
    records.push(
      record(
        { type: item.type, host: lower(item.host), value: item.value, purpose: item.purpose },
        item.purpose !== 'tracking',
      ),
    );
  }
  const has = (purpose: DnsRecord['purpose']) => records.some((item) => item.purpose === purpose);
  if (provider.length === 0) {
    records.push(
      record({
        type: 'TXT',
        host: `${VERIFICATION_LABEL}.${domain}`,
        value: `commerce-verification=${randomBytes(16).toString('hex')}`,
        purpose: 'verification',
      }),
    );
  }
  if (!has('spf') && !has('return_path')) {
    const include = options.spfInclude ? ` include:${options.spfInclude}` : '';
    records.push(
      record({ type: 'TXT', host: domain, value: `v=spf1${include} ~all`, purpose: 'spf' }),
    );
  }
  if (!has('dkim') && options.dkimSelector) {
    records.push(
      record({
        type: 'TXT',
        host: `${options.dkimSelector}._domainkey.${domain}`,
        value: 'v=DKIM1; p=',
        purpose: 'dkim',
      }),
    );
  }
  records.push(
    record({
      type: 'TXT',
      host: `_dmarc.${domain}`,
      value: `v=DMARC1; p=none; rua=mailto:dmarc@${domain}`,
      purpose: 'dmarc',
    }),
  );
  return records;
}

const squash = (value: string) => value.replace(/\s+/g, '').toLowerCase();
const tokens = (value: string) => value.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether the published answers satisfy one expected record. */
export function matches(expected: DnsRecord, answers: readonly string[]): boolean {
  if (expected.type === 'CNAME') return answers.includes(lower(expected.value));
  if (expected.type === 'MX') {
    const exchange = lower(expected.value.trim().split(/\s+/).at(-1) ?? '');
    return answers.includes(exchange);
  }
  switch (expected.purpose) {
    case 'spf': {
      const spf = answers.find((answer) => answer.toLowerCase().startsWith('v=spf1'));
      if (!spf) return false;
      const published = new Set(tokens(spf));
      return tokens(expected.value)
        .filter((token) => token.startsWith('include:'))
        .every((token) => published.has(token));
    }
    case 'dmarc':
      return answers.some((answer) => /^v=dmarc1\b/i.test(answer.trim()));
    case 'dkim': {
      const key = /p=([^;]+)/i.exec(expected.value)?.[1];
      return answers.some((answer) =>
        key ? squash(answer).includes(`p=${squash(key)}`) : /(^|;)\s*p=[a-z0-9+/=]+/i.test(answer),
      );
    }
    case 'return_path':
    case 'tracking':
    case 'verification':
      return answers.some((answer) => answer.trim() === expected.value.trim());
  }
}

/** The `p=` of the published DMARC record, or `missing`. */
export function dmarcPolicyOf(answers: readonly string[]): schema.DmarcPolicy {
  const dmarc = answers.find((answer) => /^v=dmarc1\b/i.test(answer.trim()));
  if (!dmarc) return 'missing';
  const policy = /(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i.exec(dmarc)?.[1]?.toLowerCase();
  return (policy as schema.DmarcPolicy | undefined) ?? 'none';
}

export type RecordCheck =
  | {
      inconclusive: false;
      ok: boolean;
      records: DnsRecord[];
      dmarcPolicy: schema.DmarcPolicy;
      failing: { type: string; host: string; purpose: string }[];
    }
  /** A lookup failed for another reason than "no such record": nothing is changed. */
  | { inconclusive: true };

async function answersOf(dns: DnsResolver, item: DnsRecord): Promise<string[]> {
  if (item.type === 'CNAME') return dns.cname(item.host);
  if (item.type === 'MX') return dns.mx(item.host);
  return dns.txt(item.host);
}

/**
 * Looks every record up. A record that is not (or no longer) published is `pending` until it was
 * verified once and `failed` after that, so a removed DKIM key shows as failed (AC-F19-52).
 */
export async function checkRecords(
  dns: DnsResolver,
  records: readonly DnsRecord[],
  now: Date,
): Promise<RecordCheck> {
  const checked: DnsRecord[] = [];
  let dmarcPolicy: schema.DmarcPolicy = 'missing';
  try {
    for (const item of records) {
      const answers = await answersOf(dns, item);
      const ok = matches(item, answers);
      if (item.purpose === 'dmarc') dmarcPolicy = dmarcPolicyOf(answers);
      checked.push({
        ...item,
        status: ok ? 'verified' : item.status === 'pending' ? 'pending' : 'failed',
        last_checked_at: now.toISOString(),
      });
    }
  } catch {
    return { inconclusive: true };
  }
  const failing = checked
    .filter((item) => item.required && item.status !== 'verified')
    .map(({ type, host, purpose }) => ({ type, host, purpose }));
  return { inconclusive: false, ok: failing.length === 0, records: checked, dmarcPolicy, failing };
}

/** §7.6: the next status after a check whose required records were all valid (`ok`) or not. */
export function nextStatus(
  current: Status,
  since: Date,
  ok: boolean,
  now: Date,
  requested: boolean,
): Status {
  const expired = now.getTime() - since.getTime() >= FAIL_AFTER_MS;
  switch (current) {
    case 'pending':
      return ok ? 'verified' : expired ? 'failed' : 'pending';
    case 'verified':
      return ok ? 'verified' : 'degraded';
    case 'degraded':
      return ok ? 'verified' : expired ? 'failed' : 'degraded';
    case 'failed':
      // failed → pending on a requested re-check; valid records then verify at once.
      if (!requested) return 'failed';
      return ok ? 'verified' : 'pending';
  }
}

/** The tracking domain is a CNAME to the platform tracking host (§8.12.4). */
export async function trackingDomainStatus(
  dns: DnsResolver,
  domain: string,
  target: string,
): Promise<'verified' | 'pending' | null> {
  try {
    const targets = await dns.cname(domain);
    return targets.includes(lower(target)) ? 'verified' : 'pending';
  } catch {
    return null;
  }
}
