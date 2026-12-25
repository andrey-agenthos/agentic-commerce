const cell = (value: string): string =>
  /[",\n;]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** Text other people typed: a leading formula sign must not run in a spreadsheet. */
export const csvText = (value: string): string =>
  /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

/** RFC 4180 text of a table: one line per row, quotes doubled. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return `${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Hands the text to the browser as a download (client side, nothing is sent anywhere). */
export function downloadCsv(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
