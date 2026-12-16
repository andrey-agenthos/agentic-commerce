// Same helper as price-lists/lib/download.ts; moves to shared/ when a third feature needs it.
/** Hands text to the browser as a file download (client side, nothing is sent anywhere). */
export function downloadText(filename: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
