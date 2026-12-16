import { createTransport } from 'nodemailer';
import type { Adapter, AdapterContext } from '../../adapters.js';
import { SendEmailInputSchema } from '../../messaging-contract.js';
import { adapterError, credential, timeoutOf } from './http.js';
import { buildMime } from './mime.js';

// F24.13 the generic SMTP connector (F24 §9.9 `smtp`): `send_email`, `test_connection` and
// `health_check` over nodemailer's SMTP transport (04 §9): STARTTLS or implicit TLS, AUTH, the
// message sent as the raw MIME from `buildMime` (shared with SES) with an explicit envelope, so Bcc
// recipients get the mail without appearing in the headers. No delivery events. Tests talk to a
// local fake server and never to a real one.

export type SmtpSecurity = 'none' | 'starttls' | 'tls';

type SmtpSettings = {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  password: string;
};

function settingsOf(context: AdapterContext): SmtpSettings {
  const security = credential(context, 'security');
  return {
    host: credential(context, 'host'),
    port: Number(credential(context, 'port')) || 587,
    security: security === 'tls' || security === 'none' ? security : 'starttls',
    username: credential(context, 'username'),
    password: credential(context, 'password'),
  };
}

function transportOf(settings: SmtpSettings, timeoutMs: number, heloName: string) {
  return createTransport({
    host: settings.host,
    port: settings.port,
    name: heloName,
    // implicit TLS on connect; STARTTLS is required, never silently skipped; `none` stays plain
    secure: settings.security === 'tls',
    requireTLS: settings.security === 'starttls',
    ignoreTLS: settings.security === 'none',
    tls: { servername: settings.host },
    ...(settings.username === ''
      ? {}
      : { auth: { user: settings.username, pass: settings.password } }),
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    logger: false,
  });
}

type SmtpFailure = Error & { code?: string; responseCode?: number; command?: string };

/** nodemailer's error (`responseCode`, `code`, `command`) → the F24 error model. */
function mapError(error: unknown) {
  const failure = (error instanceof Error ? error : new Error(String(error))) as SmtpFailure;
  const status = failure.responseCode;
  if (failure.code === 'EAUTH' || status === 530 || status === 534 || status === 535) {
    return adapterError(
      'AUTH_FAILED',
      failure.message,
      false,
      status ? { provider_code: String(status) } : {},
    );
  }
  if (status === undefined || status < 400) {
    // connection, TLS, DNS, timeout: nothing was refused, the server was not reachable
    return adapterError('UNAVAILABLE', failure.message, true);
  }
  const details = { provider_code: String(status) };
  if (status < 500) return adapterError('UNAVAILABLE', failure.message, true, details);
  if (failure.code === 'EENVELOPE' && failure.command?.startsWith('RCPT')) {
    return adapterError('RECIPIENT_INVALID', failure.message, false, details);
  }
  return adapterError('CONTENT_REJECTED', failure.message, false, details);
}

export type SmtpOptions = { heloName?: string; now?: () => number };

export function createSmtpAdapter(options: SmtpOptions = {}): Adapter {
  const heloName = options.heloName ?? 'commerce.localhost';
  const now = options.now ?? Date.now;

  async function check(context: AdapterContext): Promise<unknown> {
    const transport = transportOf(settingsOf(context), timeoutOf(context, now), heloName);
    try {
      await transport.verify();
      return { ok: true };
    } catch (error) {
      return mapError(error);
    } finally {
      transport.close();
    }
  }

  async function send(context: AdapterContext, raw: unknown): Promise<unknown> {
    const parsed = SendEmailInputSchema.safeParse(raw);
    if (!parsed.success) return adapterError('INVALID_REQUEST', parsed.error.message, false);
    const input = parsed.data;
    const built = buildMime(input);
    const transport = transportOf(settingsOf(context), timeoutOf(context, now), heloName);
    try {
      // A recipient refused while others were accepted does not fail the send: the message went
      // out to the rest, and failing it would make the retry deliver it twice.
      await transport.sendMail({
        envelope: {
          from: input.from.email,
          to: [...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])].map((r) => r.email),
        },
        raw: built.raw,
      });
      return { provider_message_id: built.messageId, accepted: true };
    } catch (error) {
      return mapError(error);
    } finally {
      transport.close();
    }
  }

  return {
    call(method, context, input) {
      switch (method) {
        case 'test_connection':
          return check(context).then((result) => {
            if (result && typeof result === 'object' && 'error' in result) return result;
            const settings = settingsOf(context);
            return {
              ok: true,
              account: { id: `${settings.username}@${settings.host}`, name: settings.host },
              warnings: [],
            };
          });
        case 'health_check':
          return check(context);
        case 'send_email':
          return send(context, input);
        default:
          return Promise.resolve(
            adapterError('UNSUPPORTED', `The SMTP connector has no method "${method}".`, false),
          );
      }
    },
  };
}
