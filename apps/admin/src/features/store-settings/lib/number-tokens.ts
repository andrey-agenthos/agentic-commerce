import {
  checkNumberFormat,
  renderNumber,
  type NumberFormatInput,
  type NumberFormatKindName,
} from '@commerce/contracts';
import { settingsMessages } from './messages';

const m = settingsMessages.numbering.token;

/** What stands in for values that depend on the document: the channel and the parent order. */
export const SAMPLE_CHANNEL = 'WEB';
export const SAMPLE_ORDER = '1001';

const HAS_ORDER: readonly NumberFormatKindName[] = ['credit_note', 'return', 'fulfillment'];

/** Every placeholder of a number format (F05 §5.1.2), in the order they are offered. */
const NUMBER_TOKENS = [
  { token: '{seq}', label: m.seq, help: m.seqHelp },
  { token: '{seq:4}', label: m.seqPadded, help: m.seqPaddedHelp },
  { token: '{yyyy}', label: m.yyyy, help: m.yyyyHelp },
  { token: '{yy}', label: m.yy, help: m.yyHelp },
  { token: '{mm}', label: m.mm, help: m.mmHelp },
  { token: '{dd}', label: m.dd, help: m.ddHelp },
  { token: '{channel_code}', label: m.channel, help: m.channelHelp },
  { token: '{order_number}', label: m.order, help: m.orderHelp },
] as const;

/** The placeholders a kind of document accepts; all of them without a kind. */
export function numberTokens(kind?: NumberFormatKindName) {
  return NUMBER_TOKENS.filter(
    ({ token }) => token !== '{order_number}' || kind === undefined || HAS_ORDER.includes(kind),
  );
}

export type NumberProblem = keyof typeof settingsMessages.numbering.problem;

/** Why a format cannot be saved, or null. */
export function numberProblem(
  kind: NumberFormatKindName,
  spec: NumberFormatInput,
): NumberProblem | null {
  if (spec.format === '') return 'empty';
  const problem = checkNumberFormat(kind, spec);
  if (!problem) return null;
  return problem.reason in settingsMessages.numbering.problem
    ? (problem.reason as NumberProblem)
    : 'invalid_literal';
}

/** A number as this format would write it, with the sample channel and order. */
export function sampleNumber(format: string, seq: number, timeZone: string, at: Date): string {
  return renderNumber(format, {
    seq,
    at,
    timeZone,
    channelCode: SAMPLE_CHANNEL,
    orderNumber: SAMPLE_ORDER,
  });
}
