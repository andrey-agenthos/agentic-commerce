import type { EntityRef } from './types.js';

const BASE62_ID = /^[0-9A-Za-z]{22}$/;
const PREFIX_OF: Record<EntityRef['entity_type'], string> = {
  product: 'prd',
  variant: 'var',
  collection: 'col',
  category: 'cat',
  brand: 'brd',
  page: 'pag',
};

export const isPublicId = (prefix: string, value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith(`${prefix}_`) &&
  BASE62_ID.test(value.slice(prefix.length + 1));

export const isEntityId = (type: EntityRef['entity_type'], value: unknown): value is string =>
  isPublicId(PREFIX_OF[type], value);

export const ENTITY_TYPES = Object.keys(PREFIX_OF) as EntityRef['entity_type'][];

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** BR-F21-21: block ids are 10 base62 characters. */
export const BLOCK_ID = /^[0-9A-Za-z]{10}$/;
export function newBlockId(random: (size: number) => Uint8Array): string {
  let out = '';
  for (const byte of random(10)) out += BASE62.charAt(byte % 62);
  return out;
}
