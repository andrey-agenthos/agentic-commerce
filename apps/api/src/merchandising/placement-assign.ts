import { EXPERIMENT_BUCKETS, type PlacementExperiment } from '@commerce/contracts';

// F11 §5.10.3 A/B assignment (slice F11.8): `bucket = murmur3_32(placement_id + ":" + subject)
// mod 10 000`; the variant is the first whose cumulative weight × 100 exceeds the bucket. Pure,
// so the same subject gets the same variant on every instance and in every session.

const encoder = new TextEncoder();

/** MurmurHash3 x86 32-bit of the UTF-8 bytes of `text` (seed 0), as an unsigned integer. */
export function murmur3_32(text: string, seed = 0): number {
  const bytes = encoder.encode(text);
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let h = seed >>> 0;
  const blocks = bytes.length - (bytes.length % 4);
  for (let i = 0; i < blocks; i += 4) {
    let k =
      (bytes[i] ?? 0) |
      ((bytes[i + 1] ?? 0) << 8) |
      ((bytes[i + 2] ?? 0) << 16) |
      ((bytes[i + 3] ?? 0) << 24);
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  const tail = bytes.length % 4;
  if (tail === 3) k ^= (bytes[blocks + 2] ?? 0) << 16;
  if (tail >= 2) k ^= (bytes[blocks + 1] ?? 0) << 8;
  if (tail >= 1) {
    k ^= bytes[blocks] ?? 0;
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
  }
  h ^= bytes.length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The bucket (0–9 999) of a subject in a placement. */
export function bucketOf(placementId: string, subject: string): number {
  return murmur3_32(`${placementId}:${subject}`) % EXPERIMENT_BUCKETS;
}

/** The variant a bucket falls in: the first whose cumulative weight × 100 exceeds it. */
export function variantForBucket<V extends { weight: number }>(
  variants: readonly V[],
  bucket: number,
): V | undefined {
  let cumulative = 0;
  for (const variant of variants) {
    cumulative += variant.weight;
    if (cumulative * 100 > bucket) return variant;
  }
  return undefined;
}

export type AssignmentSubjects = {
  visitorId?: string | undefined;
  customerId?: string | undefined;
  sessionId?: string | undefined;
};

/**
 * Who the experiment follows (§8.8.1 `subject = customer ?? visitor ?? session`, ordered by the
 * experiment's `assignment`): `visitor` the storefront's visitor id, else the customer; `customer`
 * the signed-in customer, else the visitor; `session` the customer session, else the visitor.
 * Undefined when the request carries none: the shopper then gets the placement itself.
 */
export function subjectOf(
  assignment: PlacementExperiment['assignment'],
  subjects: AssignmentSubjects,
): string | undefined {
  const { visitorId: visitor, customerId: customer, sessionId: session } = subjects;
  switch (assignment) {
    case 'customer':
      return customer ?? visitor;
    case 'session':
      return session ?? visitor;
    case 'visitor':
      return visitor ?? customer;
  }
}

/** The running experiment's variant for these subjects, or undefined (no experiment, no subject). */
export function assignVariant(
  placementId: string,
  experiment: PlacementExperiment | null,
  subjects: AssignmentSubjects,
): PlacementExperiment['variants'][number] | undefined {
  if (experiment?.status !== 'running') return undefined;
  const subject = subjectOf(experiment.assignment, subjects);
  if (subject === undefined) return undefined;
  return variantForBucket(experiment.variants, bucketOf(placementId, subject));
}
