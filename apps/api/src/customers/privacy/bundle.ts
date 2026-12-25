import type { ServerMessages } from '../../i18n/server-messages.js';
import { writeZip } from '../../media/zip.js';
import { EXPORT_README } from './export-messages.js';
import type { PersonalDataFile, PersonalDataSection } from './personal-data.js';

// F14 §8.16 the export file: README.txt, manifest.json and per section a .json and a .csv.

export type ExportedSection = {
  section: PersonalDataSection;
  files: PersonalDataFile[];
};

export const recordCount = (files: readonly PersonalDataFile[]) =>
  files.reduce((sum, file) => sum + file.records.length, 0);

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text =
    typeof value === 'string'
      ? value
      : value instanceof Date
        ? value.toISOString()
        : JSON.stringify(value);
  // A cell that starts like a formula stays text in a spreadsheet.
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(records: PersonalDataFile['records']): string {
  const columns = Object.keys(records[0] ?? {});
  const lines = [columns, ...records.map((record) => columns.map((key) => record[key]))];
  // The byte order mark makes spreadsheets read the text as UTF-8.
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

async function readme(messages: ServerMessages | undefined, locale: string | null) {
  const language = (locale ?? 'en').split('-')[0] ?? 'en';
  const translator = await messages?.translator({ language }, ['storefront']);
  return EXPORT_README.map(
    (message) => translator?.key(message.key, {}, message.source) ?? message.source,
  ).join('\r\n\r\n');
}

export async function exportBundle(input: {
  requestId: string;
  environmentId: string;
  generatedAt: Date;
  locale: string | null;
  sections: readonly ExportedSection[];
  messages: ServerMessages | undefined;
}): Promise<Buffer> {
  const text = (path: string, content: string) => ({ path, bytes: Buffer.from(content, 'utf8') });
  const manifest = {
    request_id: input.requestId,
    generated_at: input.generatedAt.toISOString(),
    environment: input.environmentId,
    sections: input.sections.map(({ section, files }) => ({
      name: section.section,
      records: recordCount(files),
      files: files.map((file) => ({ name: file.name, records: file.records.length })),
    })),
  };
  return writeZip([
    text('README.txt', `${await readme(input.messages, input.locale)}\r\n`),
    text('manifest.json', JSON.stringify(manifest, null, 2)),
    ...input.sections.flatMap(({ section, files }) =>
      files.flatMap((file) => [
        text(`${section.section}/${file.name}.json`, JSON.stringify(file.records, null, 2)),
        ...(file.records.length === 0
          ? []
          : [text(`${section.section}/${file.name}.csv`, toCsv(file.records))]),
      ]),
    ),
  ]);
}
