import type { GdprRequest } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';
import { dataRequestMessages as m } from './messages';

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

export const REQUEST_STATUS: Record<
  GdprRequest['status'],
  { label: MessageDescriptor; tone: Tone }
> = {
  pending: { label: m.statuses.pending, tone: 'info' },
  scheduled: { label: m.statuses.scheduled, tone: 'warn' },
  processing: { label: m.statuses.processing, tone: 'info' },
  completed: { label: m.statuses.completed, tone: 'ok' },
  failed: { label: m.statuses.failed, tone: 'bad' },
  cancelled: { label: m.statuses.cancelled, tone: 'neutral' },
  rejected: { label: m.statuses.rejected, tone: 'neutral' },
};

export const sectionLabel = (section: string): MessageDescriptor | undefined =>
  (m.sections as Partial<Record<string, MessageDescriptor>>)[section];

export type FailureText = { message: MessageDescriptor; section?: string };

/** `section:<name>`, or what went wrong with the file. */
export function failureOf(reason: string): FailureText {
  const section = reason.startsWith('section:') ? reason.slice('section:'.length) : undefined;
  if (section !== undefined) return { message: m.failures.section, section };
  const known = (m.failures as Partial<Record<string, MessageDescriptor>>)[reason];
  return { message: known ?? m.sheet.failed };
}
