import { randomUUID } from 'node:crypto';
import {
  encodePublicId,
  type vatCheckNumber,
  type VatValidation,
  type vatOverride,
  type vatValidate,
  type vatValidationHistory,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { actorOf, type EventContext } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { taxConfiguration } from './channel-tax.js';

// F12 §5.6, §8.8, BR-F12-21/22 (slice F12.4): VAT number validation. IDs are normalized and
// format-checked per prefix; EU numbers go to VIES (the `VatRegistry` port) unless the environment
// validates by format only. Every check is a `vat_number_validation` row, reused until it expires
// (valid: cache days, invalid: 7 days, unavailable: 1 hour). A valid buyer VAT ID of the
// destination country lets the engine apply reverse charge, with the check as evidence.

export type VatValidationRow = typeof schema.vatNumberValidation.$inferSelect;

/** The answer of a VAT registry (VIES): valid or not, or the registry could not answer. */
export type VatRegistryAnswer =
  | {
      available: true;
      valid: boolean;
      name: string | null;
      address: string | null;
      consultationNumber: string | null;
    }
  | { available: false; reason: string };

export interface VatRegistry {
  check(request: {
    prefix: string;
    number: string;
    requester: { prefix: string; number: string } | null;
    timeoutMs: number;
  }): Promise<VatRegistryAnswer>;
}

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';

/**
 * The EU VIES REST service. Anything but a clear valid/invalid answer (HTTP error, timeout, a
 * member state down) is `unavailable`. Tests inject a fake; this client is not called by them.
 */
export class ViesRestRegistry implements VatRegistry {
  async check(request: Parameters<VatRegistry['check']>[0]): Promise<VatRegistryAnswer> {
    try {
      const response = await fetch(VIES_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          countryCode: request.prefix,
          vatNumber: request.number,
          ...(request.requester
            ? {
                requesterMemberStateCode: request.requester.prefix,
                requesterNumber: request.requester.number,
              }
            : {}),
        }),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
      if (!response.ok) return { available: false, reason: `http_${String(response.status)}` };
      const body = (await response.json()) as Record<string, unknown>;
      const userError = typeof body['userError'] === 'string' ? body['userError'] : null;
      if (
        typeof body['valid'] !== 'boolean' ||
        (userError && !['VALID', 'INVALID'].includes(userError))
      ) {
        return { available: false, reason: userError ?? 'unexpected_response' };
      }
      const text = (key: string) => {
        const value = body[key];
        return typeof value === 'string' && value.trim() !== '' && value.trim() !== '---'
          ? value.trim()
          : null;
      };
      return {
        available: true,
        valid: body['valid'],
        name: text('name'),
        address: text('address'),
        consultationNumber: text('requestIdentifier'),
      };
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.name : 'error' };
    }
  }
}

/** §8.8 prefix → number format (after the prefix). GB and CH have no VIES lookup. */
const FORMATS: Record<string, RegExp> = {
  AT: /^U\d{8}$/,
  BE: /^[01]\d{9}$/,
  BG: /^\d{9,10}$/,
  CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/,
  DE: /^\d{9}$/,
  DK: /^\d{8}$/,
  EE: /^\d{9}$/,
  EL: /^\d{9}$/,
  ES: /^[0-9A-Z]\d{7}[0-9A-Z]$/,
  FI: /^\d{8}$/,
  FR: /^[0-9A-Z]{2}\d{9}$/,
  HR: /^\d{11}$/,
  HU: /^\d{8}$/,
  IE: /^(\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^\d{11}$/,
  LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/,
  LV: /^\d{11}$/,
  MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/,
  PL: /^\d{10}$/,
  PT: /^\d{9}$/,
  RO: /^\d{2,10}$/,
  SE: /^\d{12}$/,
  SI: /^\d{8}$/,
  SK: /^\d{10}$/,
  XI: /^(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
  GB: /^(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
  CH: /^E\d{9}(MWST|TVA|IVA)?$/,
};
const NO_VIES = new Set(['GB', 'CH']);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const VIES_TIMEOUT_MS = 5000;

/** Uppercase, without spaces, dots and dashes; Greek `GR` becomes the VIES prefix `EL`. */
export function normalizeVatId(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[\s.-]/g, '');
  return cleaned.startsWith('GR') ? `EL${cleaned.slice(2)}` : cleaned;
}

/** The country a VAT prefix belongs to (EL ↔ GR, XI ↔ GB for Northern Ireland). */
export function countryOfPrefix(prefix: string): string {
  if (prefix === 'EL') return 'GR';
  if (prefix === 'XI') return 'GB';
  return prefix;
}

const mask = (vatId: string) => `…${vatId.slice(-4)}`;
const iso = (value: Date) => value.toISOString();

export function presentVat(row: VatValidationRow, cached: boolean): VatValidation {
  return {
    id: encodePublicId('vnv', row.id),
    vat_id: row.vat_id,
    country_prefix: row.country_prefix,
    status: row.status,
    source: row.source,
    registered_name: row.registered_name,
    registered_address: row.registered_address,
    consultation_number: row.consultation_number,
    requester_vat_id: row.requester_vat_id,
    note: row.note,
    checked_at: iso(row.checked_at),
    expires_at: iso(row.expires_at),
    cached,
  };
}

export const systemVatContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

export class VatValidator {
  constructor(
    private readonly registry: VatRegistry,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async #record(
    context: EventContext,
    values: Omit<
      typeof schema.vatNumberValidation.$inferInsert,
      'environment_id' | 'expires_at'
    > & {
      expiresInMs: number;
    },
  ): Promise<VatValidationRow> {
    const actor = actorOf(context);
    const now = this.now();
    const { expiresInMs, ...rest } = values;
    const [row] = await db
      .insert(schema.vatNumberValidation)
      .values({
        ...rest,
        checked_at: now,
        expires_at: new Date(now.getTime() + expiresInMs),
        checked_by_type: actor.type,
        checked_by_id: actor.id,
        created_by_type: actor.type,
        created_by_id: actor.id,
      })
      .returning();
    const saved = row as VatValidationRow;
    await emitEvent({
      type: 'vat_number.validated',
      subject: { id: saved.id },
      data: {
        vat_id: mask(saved.vat_id),
        status: saved.status,
        source: saved.source,
        context: saved.context,
      },
      actor,
      ...(context.via ? { actorVia: context.via } : {}),
      correlationId: context.requestId,
    });
    return saved;
  }

  /** §8.8 `vat.validate`; returns the row and whether an earlier check answered. */
  async validate(
    context: EventContext,
    raw: string,
    subject: Record<string, unknown> = {},
  ): Promise<{ row: VatValidationRow; cached: boolean }> {
    const vatId = normalizeVatId(raw);
    const prefix = vatId.slice(0, 2);
    const format = FORMATS[prefix];
    const base = {
      vat_id: vatId.slice(0, 20),
      country_prefix: /^[A-Z]{2}$/.test(prefix) ? prefix : 'XX',
      context: subject,
    };
    const config = await taxConfiguration();
    if (!format?.test(vatId.slice(2))) {
      const row = await this.#record(context, {
        ...base,
        status: 'format_invalid',
        source: 'format_only',
        expiresInMs: 7 * DAY_MS,
      });
      return { row, cached: false };
    }
    const cacheMs = config.vat_validation_cache_days * DAY_MS;
    if (config.vat_validation_mode !== 'vies' || NO_VIES.has(prefix)) {
      const row = await this.#record(context, {
        ...base,
        status: 'valid',
        source: 'format_only',
        expiresInMs: cacheMs,
      });
      return { row, cached: false };
    }
    const cached = await this.latest(vatId, true);
    if (cached && cached.status !== 'format_invalid' && cached.status !== 'error') {
      return { row: cached, cached: true };
    }
    const requester = requesterOf(config.vat_registrations, config.origin_country);
    const answer = await this.registry.check({
      prefix,
      number: vatId.slice(2),
      requester,
      timeoutMs: VIES_TIMEOUT_MS,
    });
    const requesterId = requester ? `${requester.prefix}${requester.number}` : null;
    const row = answer.available
      ? await this.#record(context, {
          ...base,
          status: answer.valid ? 'valid' : 'invalid',
          source: 'vies',
          registered_name: answer.name,
          registered_address: answer.address,
          consultation_number: answer.consultationNumber,
          requester_vat_id: requesterId,
          expiresInMs: answer.valid ? cacheMs : 7 * DAY_MS,
        })
      : await this.#record(context, {
          ...base,
          status: 'unavailable',
          source: 'vies',
          requester_vat_id: requesterId,
          note: answer.reason.slice(0, 500),
          expiresInMs: HOUR_MS,
        });
    return { row, cached: false };
  }

  /** The newest check of a VAT ID, optionally only one still inside its reuse window. */
  async latest(vatId: string, unexpired = false): Promise<VatValidationRow | null> {
    const t = schema.vatNumberValidation;
    const [row] = await db
      .select()
      .from(t)
      .where(
        unexpired
          ? sql`${t.vat_id} = ${vatId} and ${t.expires_at} > ${this.now()}`
          : sql`${t.vat_id} = ${vatId}`,
      )
      .orderBy(sql`${t.checked_at} desc`, sql`${t.id} desc`)
      .limit(1);
    return row ?? null;
  }

  async override(
    context: EventContext,
    raw: string,
    status: 'valid' | 'invalid',
    note: string,
  ): Promise<VatValidationRow> {
    const vatId = normalizeVatId(raw);
    const config = await taxConfiguration();
    const prefix = vatId.slice(0, 2);
    return this.#record(context, {
      vat_id: vatId.slice(0, 20),
      country_prefix: /^[A-Z]{2}$/.test(prefix) ? prefix : 'XX',
      status,
      source: 'manual',
      note,
      context: {},
      expiresInMs: status === 'valid' ? config.vat_validation_cache_days * DAY_MS : 7 * DAY_MS,
    });
  }
}

/** The store's VAT ID used as VIES requester: the registration of the origin country, else any EU one. */
function requesterOf(
  registrations: readonly { country: string; vat_id: string }[],
  origin: string | null,
): { prefix: string; number: string } | null {
  const chosen =
    registrations.find((entry) => entry.country === origin) ??
    registrations.find((entry) => FORMATS[normalizeVatId(entry.vat_id).slice(0, 2)] !== undefined);
  if (!chosen) return null;
  const vatId = normalizeVatId(chosen.vat_id);
  return { prefix: vatId.slice(0, 2), number: vatId.slice(2) };
}

export type BuyerVat = {
  validFor: (country: string) => boolean;
  evidence: Record<string, unknown> | null;
};
const NO_BUYER_VAT: BuyerVat = { validFor: () => false, evidence: null };

/**
 * BR-F12-21/22 for a calculation: checks the buyer's VAT ID only when reverse charge could apply
 * (enabled, an EU origin, a destination other than the origin), and answers whether it is valid
 * for a destination country. `accept_format_valid` treats VIES being down as valid.
 */
export async function buyerVat(
  validator: VatValidator,
  vatId: string | null | undefined,
  engine: {
    config: { reverse_charge: boolean };
    env: { origin_country: string | null };
    address: { country: string };
  },
  subject: Record<string, unknown>,
): Promise<BuyerVat> {
  if (!vatId || !engine.config.reverse_charge) return NO_BUYER_VAT;
  const origin = engine.env.origin_country;
  if (origin === null || engine.address.country === origin) return NO_BUYER_VAT;
  const config = await taxConfiguration();
  if (config.vat_validation_mode === 'off') return NO_BUYER_VAT;
  const { row } = await validator.validate(systemVatContext(), vatId, subject);
  const accepted =
    row.status === 'valid' ||
    (row.status === 'unavailable' &&
      config.vat_validation_unavailable_policy === 'accept_format_valid');
  if (!accepted) return NO_BUYER_VAT;
  const country = countryOfPrefix(row.country_prefix);
  return {
    validFor: (destination) => destination === country,
    evidence: {
      vat_id: row.vat_id,
      validation_id: encodePublicId('vnv', row.id),
      status: row.status,
      source: row.source,
      consultation_number: row.consultation_number,
      checked_at: iso(row.checked_at),
    },
  };
}

export function vatHandlers(validator: VatValidator) {
  const validate: OperationHandler<typeof vatValidate> = async (input, context) => {
    const { row, cached } = await validator.validate(context, input.vat_id, input.context ?? {});
    return presentVat(row, cached);
  };
  const override: OperationHandler<typeof vatOverride> = async (input, context) =>
    presentVat(await validator.override(context, input.vat_id, input.status, input.note), false);
  const history: OperationHandler<typeof vatValidationHistory> = async (input) => {
    const t = schema.vatNumberValidation;
    const rows = await db
      .select()
      .from(t)
      .where(sql`${t.vat_id} = ${normalizeVatId(input.vat_id)}`)
      .orderBy(sql`${t.checked_at} desc`, sql`${t.id} desc`)
      .limit(200);
    return { items: rows.map((row) => presentVat(row, false)) };
  };
  const check: OperationHandler<typeof vatCheckNumber> = async (input, context) => {
    const { row } = await validator.validate(context, input.vat_id, { subject: 'storefront' });
    return {
      vat_id: row.vat_id,
      status: row.status,
      registered_name: row.status === 'valid' ? row.registered_name : null,
    };
  };
  return { validate, override, history, check };
}
