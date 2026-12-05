import { db, schema, sql } from '@commerce/db';
import type { CountryRow, SubdivisionRow } from './rules.js';

type CurrencyRow = typeof schema.currency.$inferSelect;
type Loaded<T> = { value: T; loadedAt: number };

/** Reference data changes with a platform release only, so a few minutes of staleness is fine. */
export const REFERENCE_CACHE_TTL_MS = 5 * 60_000;

/**
 * Reads the global reference tables (class G, no RLS) and keeps them in memory (F05 §9.4
 * "global, cached"). Reads run in whatever scope the request has; the rows are the same in all.
 */
export class ReferenceData {
  #countries: Loaded<ReadonlyMap<string, CountryRow>> | undefined;
  #currencies: Loaded<ReadonlyMap<string, CurrencyRow>> | undefined;
  readonly #subdivisions = new Map<string, Loaded<readonly SubdivisionRow[]>>();

  constructor(private readonly ttlMs: number = REFERENCE_CACHE_TTL_MS) {}

  /** Forgets everything; tests and the seed call it after the data changed. */
  clear(): void {
    this.#countries = undefined;
    this.#currencies = undefined;
    this.#subdivisions.clear();
  }

  #fresh<T>(entry: Loaded<T> | undefined): entry is Loaded<T> {
    return entry !== undefined && Date.now() - entry.loadedAt < this.ttlMs;
  }

  async countries(): Promise<ReadonlyMap<string, CountryRow>> {
    if (this.#fresh(this.#countries)) return this.#countries.value;
    const rows = await db.select().from(schema.country);
    this.#countries = { value: new Map(rows.map((row) => [row.code, row])), loadedAt: Date.now() };
    return this.#countries.value;
  }

  async currencies(): Promise<ReadonlyMap<string, CurrencyRow>> {
    if (this.#fresh(this.#currencies)) return this.#currencies.value;
    const rows = await db.select().from(schema.currency);
    this.#currencies = { value: new Map(rows.map((row) => [row.code, row])), loadedAt: Date.now() };
    return this.#currencies.value;
  }

  /** Active subdivisions of one country in picker order. */
  async subdivisions(countryCode: string): Promise<readonly SubdivisionRow[]> {
    const cached = this.#subdivisions.get(countryCode);
    if (this.#fresh(cached)) return cached.value;
    const rows = await db
      .select()
      .from(schema.countrySubdivision)
      .where(sql`${schema.countrySubdivision.country_code} = ${countryCode}`)
      .orderBy(schema.countrySubdivision.sort_order);
    const active = rows.filter((row) => row.is_active);
    this.#subdivisions.set(countryCode, { value: active, loadedAt: Date.now() });
    return active;
  }
}
