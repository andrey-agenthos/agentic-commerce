// Format rules shared by the attribute configuration (rules.ts) and value validation (validate.ts).

/** C0 controls, DEL and C1 controls; `allowed` lists code points to let through (a line feed in multiline text). */
export function hasControlCharacter(text: string, allowed: readonly number[] = []): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 0x20 || (code >= 0x7f && code <= 0x9f)) && !allowed.includes(code)) return true;
  }
  return false;
}

/** Why a configured pattern cannot be used, or undefined. RE2 syntax is a subset of what JS accepts: no look-around, no back-references. */
export function regexProblem(pattern: string): string | undefined {
  if (/\(\?(?:=|!|<=|<!)/.test(pattern)) return 'lookaround_not_supported';
  if (/\\[1-9]|\\k</.test(pattern)) return 'backreference_not_supported';
  // A repeated group that itself repeats can backtrack without bound in JS.
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) return 'nested_repetition';
  try {
    new RegExp(`^(?:${pattern})$`, 'u');
  } catch {
    return 'invalid_pattern';
  }
  return undefined;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

export function parseIsoDate(text: string): string | undefined {
  const match = ISO_DATE.exec(text);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined;
  return text;
}

export const addDays = (isoDate: string, days: number): string => {
  const [year = 0, month = 1, day = 1] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

/** Today in the store's time zone as `YYYY-MM-DD`. */
export function todayIn(timezone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export const RELATIVE_DAYS = /^(today|now)(?:([+-])(\d{1,5})d)?$/;

export function dateBound(spec: string, today: string): string | undefined {
  const relative = RELATIVE_DAYS.exec(spec);
  if (relative?.[1] === 'today') {
    const offset =
      relative[3] === undefined ? 0 : Number(relative[3]) * (relative[2] === '-' ? -1 : 1);
    return addDays(today, offset);
  }
  return parseIsoDate(spec);
}

/** Whether a configured date bound is well formed (used when an attribute is saved). */
export const isDateBound = (spec: string): boolean =>
  /^today(?:[+-]\d{1,5}d)?$/.test(spec) || parseIsoDate(spec) !== undefined;
export const isDateTimeBound = (spec: string): boolean =>
  /^now(?:[+-]\d{1,5}d)?$/.test(spec) || parseTimestamp(spec) !== undefined;

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
export const NAIVE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

export function parseTimestamp(text: string): Date | undefined {
  const match = TIMESTAMP.exec(text);
  if (!match) return undefined;
  const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((i) => Number(match[i]));
  const offset = match[7] ?? 'Z';
  const offsetHours = offset === 'Z' || offset === 'z' ? 0 : Number(offset.slice(1, 3));
  const offsetMinutes = offset === 'Z' || offset === 'z' ? 0 : Number(offset.slice(4, 6));
  if (
    month === undefined ||
    day === undefined ||
    year === undefined ||
    hour === undefined ||
    minute === undefined ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    Number(match[6] ?? 0) > 59 ||
    offsetHours > 23 ||
    offsetMinutes > 59
  ) {
    return undefined;
  }
  const time = new Date(text);
  return Number.isNaN(time.getTime()) ? undefined : time;
}

const EMAIL_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function isEmailAddress(text: string): boolean {
  if (text.length > 254) return false;
  const at = text.lastIndexOf('@');
  if (at < 1) return false;
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  if (local.length > 64 || !EMAIL_LOCAL.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every((label) => EMAIL_LABEL.test(label));
}

/** `*.vimeo.com` matches any subdomain of vimeo.com (and not vimeo.com itself); a bare domain matches exactly. */
export function domainAllowed(host: string, allowed: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return allowed.some((entry) => {
    const pattern = entry.toLowerCase();
    return pattern.startsWith('*.') ? name.endsWith(pattern.slice(1)) : name === pattern;
  });
}

/** §8.6 for a URL: lower-case host and path, query kept, scheme and trailing slash dropped. */
export function urlUniqueKey(href: string): string | null {
  try {
    const url = new URL(href);
    return `${url.host.toLowerCase()}${url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '')}${url.search}`;
  } catch {
    return null;
  }
}
