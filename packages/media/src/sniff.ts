import { fileTypeFromBuffer } from 'file-type';

export type Sniffed = {
  /** The type the content is, never the declared one (BR-F09-32). */
  mime: string;
  extension: string | null;
};

const TEXT_BY_EXTENSION: Readonly<Record<string, string>> = {
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  xlf: 'application/xml',
  xliff: 'application/xml',
  vtt: 'text/vtt',
  srt: 'application/x-subrip',
  rtf: 'application/rtf',
  js: 'text/javascript',
  mjs: 'text/javascript',
  sh: 'application/x-sh',
  bat: 'application/x-msdos-program',
  cmd: 'application/x-msdos-program',
  ps1: 'text/x-powershell',
  php: 'application/x-httpd-php',
  html: 'text/html',
  htm: 'text/html',
};

/** Whether the bytes are UTF-8 text (no NUL, no invalid sequences in the head). */
export function looksLikeText(head: Uint8Array): boolean {
  if (head.length === 0) return false;
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return true;
  } catch {
    // The head may end inside a multi-byte sequence: retry without the last 3 bytes.
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(
        head.subarray(0, Math.max(0, head.length - 3)),
      );
      return true;
    } catch {
      return false;
    }
  }
}

function textHead(head: Uint8Array): string {
  return new TextDecoder()
    .decode(head.subarray(0, 4096))
    .replace(/^\uFEFF/, '')
    .trimStart();
}

export function extensionOf(filename: string): string | null {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(filename);
  return match?.[1] ? match[1].toLowerCase() : null;
}

/**
 * Magic-byte detection (§8.2 step 2). `head` is the first few KiB of the file; 4 KiB covers every
 * signature the allow-list needs. Text formats have no magic bytes: they are recognised by their
 * first token (SVG, HTML, shebang) and otherwise by the extension.
 */
export async function sniffFile(head: Uint8Array, filename: string): Promise<Sniffed> {
  const detected = await fileTypeFromBuffer(head);
  const extension = extensionOf(filename);
  // `file-type` calls any XML `application/xml`; SVG is told apart below.
  if (detected && detected.mime !== 'application/xml') {
    return { mime: detected.mime, extension: detected.ext };
  }
  if (looksLikeText(head)) {
    const text = textHead(head).toLowerCase();
    if (text.startsWith('#!')) return { mime: 'application/x-sh', extension: 'sh' };
    if (/^<!doctype\s+html|^<html[\s>]|^<head[\s>]|^<body[\s>]|^<script[\s>]/.test(text)) {
      return { mime: 'text/html', extension: 'html' };
    }
    if (
      /^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype\s+svg[^>]*>\s*)?<svg[\s>]/.test(text)
    ) {
      return { mime: 'image/svg+xml', extension: 'svg' };
    }
    if (text.startsWith('<?xml') || text.startsWith('<')) {
      return { mime: 'application/xml', extension: extension ?? 'xml' };
    }
    if (text.startsWith('webvtt')) return { mime: 'text/vtt', extension: 'vtt' };
    if (text.startsWith('{\\rtf')) return { mime: 'application/rtf', extension: 'rtf' };
    const byExtension = extension === null ? undefined : TEXT_BY_EXTENSION[extension];
    return { mime: byExtension ?? 'text/plain', extension: extension ?? 'txt' };
  }
  return { mime: 'application/octet-stream', extension };
}
