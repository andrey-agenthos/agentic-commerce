import { db, sql } from '@commerce/db';
import type { AuditWriter } from '../../audit/ports.js';
import type { OperationContext } from '../../gateway/handlers.js';

// F14 §8.16, §8.17 (slice F14.10): the contract a module implements for the personal data it
// holds. `app.module.ts` lists the sections; the order counts, because a later section may remove
// the email an earlier one finds its guest records by.

export type DataSubject = {
  customerId: string | null;
  /**
   * Finds the records a guest left without a customer. Null when another live customer uses the
   * email by now: those records are theirs.
   */
  email: string | null;
};

export type PersonalDataFile = {
  /** File name inside the section's folder, without the extension. */
  name: string;
  records: readonly Record<string, unknown>[];
};

export type ErasureRun = {
  context: OperationContext;
  audit: AuditWriter;
  now: Date;
  /** Also remove the text of the person's product reviews. */
  eraseReviewContent: boolean;
};

export type ErasureResult = {
  /** Records deleted or anonymized. */
  records: number;
  /** Records that stay, and why. */
  retained?: { records: number; reason: 'accounting' | 'consent_proof' };
};

export interface PersonalDataSection {
  /** The folder of the section in an export file, for example `orders`. */
  readonly section: string;
  /** The module that owns the data, for example `F18`. */
  readonly module: string;
  /** Runs in the environment scope. */
  export(subject: DataSubject): Promise<PersonalDataFile[]>;
  /** Runs in one transaction and is safe to run again. */
  erase(subject: DataSubject, run: ErasureRun): Promise<ErasureResult>;
  /** Orders that still need the person's contact data; they hold an erasure back (E16). */
  openOrders?(subject: DataSubject): Promise<number>;
}

type Sql = ReturnType<typeof sql>;

/** The records of the subject: the customer's, and those without a customer with their email. */
export function belongsTo(subject: DataSubject, customerColumn: Sql, emailColumn?: Sql): Sql {
  const byCustomer = subject.customerId
    ? sql`${customerColumn} = ${subject.customerId}::uuid`
    : sql`false`;
  if (!emailColumn || subject.email === null) return byCustomer;
  return sql`(${byCustomer} or (${customerColumn} is null and ${emailColumn} = ${subject.email}::citext))`;
}

/** The rows of an export query. */
export async function records(query: Sql): Promise<Record<string, unknown>[]> {
  return (await db.execute(query)).rows;
}

/** Runs a write and answers how many rows it touched. */
export async function touched(query: Sql): Promise<number> {
  return (await db.execute(query)).rowCount ?? 0;
}
