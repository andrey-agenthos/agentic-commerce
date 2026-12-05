import { extensionOf, type Sniffed } from './sniff.js';

/** BR-F09-32: executables and scripts are refused whatever the kind. */
const FORBIDDEN_MIMES: ReadonlySet<string> = new Set([
  'application/x-msdownload',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  'application/x-msdos-program',
  'application/x-msi',
  'application/x-elf',
  'application/x-executable',
  'application/x-mach-binary',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-httpd-php',
  'application/x-java-archive',
  'application/java-archive',
  'application/vnd.android.package-archive',
  'application/javascript',
  'text/javascript',
  'text/x-powershell',
  'text/html',
  'application/xhtml+xml',
]);

const FORBIDDEN_EXTENSIONS: ReadonlySet<string> = new Set([
  'exe',
  'dll',
  'msi',
  'com',
  'scr',
  'bat',
  'cmd',
  'ps1',
  'vbs',
  'sh',
  'bash',
  'js',
  'mjs',
  'php',
  'html',
  'htm',
  'xhtml',
  'jar',
  'apk',
  'elf',
  'so',
  'dylib',
]);

export type ForbiddenFile = { reason: 'executable' | 'script' | 'web_page'; hint: string };

/**
 * Whether the file may not be stored. The content decides; the extension only decides for text,
 * where the content cannot tell a `.js` from a `.txt`. A `.jpg` that is a Windows executable is
 * caught by its magic bytes (AC-F09-06).
 */
export function forbiddenFile(sniffed: Sniffed, filename: string): ForbiddenFile | null {
  const extension = extensionOf(filename);
  const byContent = FORBIDDEN_MIMES.has(sniffed.mime);
  const textual = sniffed.mime.startsWith('text/') || sniffed.mime === 'application/octet-stream';
  const byName = textual && extension !== null && FORBIDDEN_EXTENSIONS.has(extension);
  if (!byContent && !byName) return null;
  if (
    sniffed.mime === 'text/html' ||
    sniffed.mime === 'application/xhtml+xml' ||
    extension === 'html' ||
    extension === 'htm'
  ) {
    return { reason: 'web_page', hint: 'The file is a web page, not a file.' };
  }
  const script =
    sniffed.mime.startsWith('text/') ||
    sniffed.mime.includes('javascript') ||
    sniffed.mime.includes('shell') ||
    sniffed.mime === 'application/x-sh' ||
    sniffed.mime === 'application/x-httpd-php';
  return script
    ? { reason: 'script', hint: 'Scripts cannot be stored in the media library.' }
    : { reason: 'executable', hint: 'Executable files cannot be stored in the media library.' };
}
