import { randomBytes } from 'node:crypto';
import type { SendEmailInput } from '../../messaging-contract.js';

// RFC 5322 / 2045 message building for the SMTP and SES (raw) connectors: headers with RFC 2047
// encoded words, text and HTML alternatives, attachments. Bodies are base64 so any content is
// 7-bit safe. Bcc recipients are never written into the headers.

const CRLF = '\r\n';

/** An RFC 2047 encoded word when the text is not plain printable ASCII. */
export function encodeWord(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

const quoted = (name: string) => {
  const encoded = encodeWord(name);
  return encoded === name ? `"${name.replace(/(["\\])/g, '\\$1')}"` : encoded;
};

export function formatAddress(address: { email: string; name?: string | undefined }): string {
  return address.name ? `${quoted(address.name)} <${address.email}>` : `<${address.email}>`;
}

const base64Lines = (data: Buffer | string) =>
  (typeof data === 'string' ? Buffer.from(data, 'utf8') : data)
    .toString('base64')
    .replace(/.{1,76}/g, (line) => `${line}${CRLF}`);

const boundary = () => `=_${randomBytes(12).toString('hex')}`;

/** Header names a caller may not set: the builder owns them. */
const RESERVED = new Set([
  'from',
  'to',
  'cc',
  'bcc',
  'subject',
  'date',
  'message-id',
  'mime-version',
  'content-type',
  'content-transfer-encoding',
  'reply-to',
]);

export type BuiltMessage = { messageId: string; raw: string };

export function buildMime(
  input: SendEmailInput,
  options: { date?: Date; messageIdDomain?: string } = {},
): BuiltMessage {
  const domain = options.messageIdDomain ?? input.from.email.split('@')[1] ?? 'localhost';
  const messageId = `<${input.message_id}.${randomBytes(6).toString('hex')}@${domain}>`;
  const headers: string[] = [
    `From: ${formatAddress(input.from)}`,
    `To: ${input.to.map(formatAddress).join(', ')}`,
    ...(input.cc && input.cc.length > 0 ? [`Cc: ${input.cc.map(formatAddress).join(', ')}`] : []),
    ...(input.reply_to ? [`Reply-To: <${input.reply_to}>`] : []),
    `Subject: ${encodeWord(input.subject)}`,
    `Date: ${(options.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ];
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (RESERVED.has(name.toLowerCase()) || /[\r\n]/.test(name + value)) continue;
    headers.push(`${name}: ${value}`);
  }

  const textPart = (type: 'plain' | 'html', content: string) =>
    [
      `Content-Type: text/${type}; charset=UTF-8`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(content),
    ].join(CRLF);

  const parts: string[] = [];
  if (input.text !== undefined) parts.push(textPart('plain', input.text));
  if (input.html !== undefined) parts.push(textPart('html', input.html));
  if (parts.length === 0) parts.push(textPart('plain', ''));
  let body: { type: string; content: string };
  if (parts.length === 1) {
    const [first] = parts as [string];
    const split = first.indexOf(`${CRLF}${CRLF}`);
    body = { type: first.slice(0, split), content: first.slice(split + 4) };
  } else {
    const alt = boundary();
    body = {
      type: `Content-Type: multipart/alternative; boundary="${alt}"`,
      content: `${parts.map((part) => `--${alt}${CRLF}${part}`).join('')}--${alt}--${CRLF}`,
    };
  }

  const attachments = input.attachments ?? [];
  if (attachments.length > 0) {
    const mixed = boundary();
    const files = attachments.map((file) =>
      [
        `--${mixed}`,
        `Content-Type: ${file.content_type}; name="${encodeWord(file.filename)}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${encodeWord(file.filename)}"`,
        '',
        base64Lines(Buffer.from(file.data_base64, 'base64')),
      ].join(CRLF),
    );
    body = {
      type: `Content-Type: multipart/mixed; boundary="${mixed}"`,
      content: `--${mixed}${CRLF}${body.type}${CRLF}${CRLF}${body.content}${files.join('')}--${mixed}--${CRLF}`,
    };
  }

  return {
    messageId,
    raw: `${headers.join(CRLF)}${CRLF}${body.type}${CRLF}${CRLF}${body.content}`,
  };
}
