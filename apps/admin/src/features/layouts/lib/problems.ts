import { ApiRequestError } from '@commerce/api-client';
import type { LayoutIssue } from '@commerce/contracts';
import type { Translate } from '../../../shared/i18n';
import { placeOf, type LayoutDocument } from './draft';
import { layoutsMessages as m } from './messages';

type FieldErrors = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The problems of a refused save, at their fields; `general` is what has no field on the page. */
export type SaveProblems = { byNode: FieldErrors; general: readonly string[] };

export const NO_PROBLEMS: SaveProblems = { byNode: {}, general: [] };

/** An issue of `storefront_layout.validate`, which has a code and no text. */
export function issueText(t: Translate, issue: Pick<LayoutIssue, 'code'>): string {
  const texts: Partial<Record<string, (typeof m.problems)[keyof typeof m.problems]>> = m.problems;
  return t(texts[issue.code] ?? m.problems.INVALID);
}

/** Puts the errors of a refused write at the fields they mean. */
export function problemsOf(error: unknown, doc: LayoutDocument, fallback: string): SaveProblems {
  const errors = error instanceof ApiRequestError ? (error.body?.errors ?? []) : [];
  if (errors.length === 0) return { byNode: {}, general: [fallback] };
  const byNode: Record<string, Record<string, string>> = {};
  const general: string[] = [];
  for (const item of errors) {
    const place = item.field ? placeOf(doc, item.field) : null;
    if (place?.node && place.field !== null) {
      (byNode[place.node.id] ??= {})[place.field] = item.message;
    } else general.push(item.message);
  }
  return { byNode, general };
}

/** The problems left after a field changed: its own are for the API to check again. */
export function withoutField(problems: SaveProblems, nodeId: string, key: string): SaveProblems {
  const own = problems.byNode[nodeId];
  if (!own) return problems;
  const rest = Object.fromEntries(
    Object.entries(own).filter(
      ([path]) => path !== key && !path.startsWith(`${key}.`) && !path.startsWith(`${key}[`),
    ),
  );
  return { ...problems, byNode: { ...problems.byNode, [nodeId]: rest } };
}
