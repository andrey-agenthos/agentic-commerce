import type { Client } from '../api/queries';

/** What every field input needs besides its value. */
export type FieldEnv = {
  client: Client;
  /** The viewer's UI language, for the labels of the definitions (§8.1). */
  language: string;
  timeZone: string;
};

/** The problems of one node by field path (`items[0].question`). */
export type FieldProblems = Readonly<Record<string, string>>;

/** The problem of a field itself or of any part of it that has no input of its own. */
export function problemOf(problems: FieldProblems, path: string, parts: readonly string[] = []) {
  if (problems[path] !== undefined) return problems[path];
  const inner = Object.entries(problems).find(
    ([key]) =>
      (key.startsWith(`${path}.`) || key.startsWith(`${path}[`)) &&
      !parts.some((part) => key.startsWith(`${path}${part}`)),
  );
  return inner?.[1];
}

export const numberOption = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined;

export const listOption = (value: unknown): readonly string[] =>
  Array.isArray(value) ? (value as readonly string[]) : [];

export const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>) : {};

export const textValue = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Characters as people count them, as the API does (§8.2). */
export const charCount = (text: string): number => Array.from(text).length;
