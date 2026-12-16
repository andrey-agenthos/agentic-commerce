import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { Adapter, AdapterContext } from '../../adapters.js';
import { SendEmailInputSchema } from '../../messaging-contract.js';
import { adapterError, credential, timeoutOf } from './http.js';
import { buildMime } from './mime.js';

// F24.13 the generic SMTP connector (F24 §9.9 `smtp`): `send_email`, `test_connection` and
// `health_check` over SMTP (RFC 5321) with STARTTLS (RFC 3207) or implicit TLS and AUTH PLAIN /
// LOGIN (RFC 4954). No delivery events. The socket comes from `SmtpDialer`, so tests talk to a
// local fake server and never to a real one.

export type SmtpSecurity = 'none' | 'starttls' | 'tls';
export type SmtpDialer = {
  /** A connected socket (implicit TLS when `tls`). */
  connect(options: {
    host: string;
    port: number;
    tls: boolean;
    timeoutMs: number;
  }): Promise<Socket>;
  /** Upgrades a plain socket after STARTTLS. */
  upgrade(socket: Socket, host: string): Promise<Socket>;
};

export const systemDialer: SmtpDialer = {
  connect: ({ host, port, tls, timeoutMs }) =>
    new Promise((resolve, reject) => {
      const socket: Socket | TLSSocket = tls
        ? tlsConnect({ host, port, servername: host }, () => {
            resolve(socket);
          })
        : netConnect({ host, port }, () => {
            resolve(socket);
          });
      socket.setTimeout(timeoutMs, () => {
        socket.destroy(new Error('SMTP connection timed out.'));
      });
      socket.once('error', reject);
    }),
  upgrade: (socket, host) =>
    new Promise((resolve, reject) => {
      const secured = tlsConnect({ socket, servername: host }, () => {
        resolve(secured);
      });
      secured.once('error', reject);
    }),
};

type Reply = { code: number; lines: string[] };

export class SmtpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** One SMTP conversation: reads multi-line replies and writes commands. */
class Session {
  #buffer = '';
  #waiting: ((reply: Reply) => void)[] = [];
  #failed: ((error: Error) => void)[] = [];
  #ready: Reply[] = [];
  #current: string[] = [];
  #socket: Socket;
  #detach: () => void = () => undefined;

  constructor(socket: Socket) {
    this.#socket = socket;
    this.#attach(socket);
  }

  #attach(socket: Socket) {
    socket.setEncoding('utf8');
    const onData = (chunk: string) => {
      this.#buffer += chunk;
      let index = this.#buffer.indexOf('\r\n');
      while (index >= 0) {
        const line = this.#buffer.slice(0, index);
        this.#buffer = this.#buffer.slice(index + 2);
        this.#current.push(line.slice(4));
        if (line.charAt(3) !== '-') {
          const reply = { code: Number(line.slice(0, 3)), lines: this.#current };
          this.#current = [];
          const waiter = this.#waiting.shift();
          this.#failed.shift();
          if (waiter) waiter(reply);
          else this.#ready.push(reply);
        }
        index = this.#buffer.indexOf('\r\n');
      }
    };
    const fail = (error: Error) => {
      for (const reject of this.#failed.splice(0)) reject(error);
      this.#waiting = [];
    };
    const onClose = () => {
      fail(new Error('SMTP connection closed.'));
    };
    socket.on('data', onData);
    socket.on('error', fail);
    socket.on('close', onClose);
    this.#detach = () => {
      socket.off('data', onData);
      socket.off('error', fail);
      socket.off('close', onClose);
    };
  }

  /** Stops reading the plain socket before the TLS upgrade takes it over. */
  detach() {
    this.#detach();
  }

  replace(socket: Socket) {
    this.#socket = socket;
    this.#attach(socket);
  }

  read(): Promise<Reply> {
    const ready = this.#ready.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      this.#waiting.push(resolve);
      this.#failed.push(reject);
    });
  }

  async command(line: string | null, expected: number[]): Promise<Reply> {
    if (line !== null) this.#socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!expected.includes(reply.code)) throw new SmtpError(reply.code, reply.lines.join(' '));
    return reply;
  }

  write(data: string) {
    this.#socket.write(data);
  }

  close() {
    this.#socket.end();
  }
}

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

/** Connects, greets, upgrades and authenticates; the caller continues the conversation. */
async function open(
  dialer: SmtpDialer,
  settings: SmtpSettings,
  timeoutMs: number,
  heloName: string,
): Promise<Session> {
  const socket = await dialer.connect({
    host: settings.host,
    port: settings.port,
    tls: settings.security === 'tls',
    timeoutMs,
  });
  const session = new Session(socket);
  await session.command(null, [220]);
  let ehlo = await session.command(`EHLO ${heloName}`, [250]);
  if (settings.security === 'starttls') {
    await session.command('STARTTLS', [220]);
    session.detach();
    session.replace(await dialer.upgrade(socket, settings.host));
    ehlo = await session.command(`EHLO ${heloName}`, [250]);
  }
  const auth = ehlo.lines.find((line) => line.toUpperCase().startsWith('AUTH'))?.toUpperCase();
  if (settings.username !== '') {
    if (auth?.includes('PLAIN') ?? true) {
      const token = Buffer.from(`\0${settings.username}\0${settings.password}`).toString('base64');
      await session.command(`AUTH PLAIN ${token}`, [235]);
    } else {
      await session.command('AUTH LOGIN', [334]);
      await session.command(Buffer.from(settings.username).toString('base64'), [334]);
      await session.command(Buffer.from(settings.password).toString('base64'), [235]);
    }
  }
  return session;
}

/** RFC 5321 §4.5.2 transparency: a line starting with a dot gets another one. */
export const dotStuff = (raw: string) => raw.replace(/(^|\r\n)\./g, '$1..');

function mapError(error: unknown, stage: 'connect' | 'recipient' | 'send') {
  if (error instanceof SmtpError) {
    if (error.code === 535 || error.code === 534 || error.code === 530) {
      return adapterError('AUTH_FAILED', error.message, false, {
        provider_code: String(error.code),
      });
    }
    if (error.code >= 400 && error.code < 500) {
      return adapterError('UNAVAILABLE', error.message, true, {
        provider_code: String(error.code),
      });
    }
    if (stage === 'recipient') {
      return adapterError('RECIPIENT_INVALID', error.message, false, {
        provider_code: String(error.code),
      });
    }
    return adapterError('CONTENT_REJECTED', error.message, false, {
      provider_code: String(error.code),
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return adapterError('UNAVAILABLE', message, true);
}

export type SmtpOptions = { dialer?: SmtpDialer; heloName?: string; now?: () => number };

export function createSmtpAdapter(options: SmtpOptions = {}): Adapter {
  const dialer = options.dialer ?? systemDialer;
  const heloName = options.heloName ?? 'commerce.localhost';
  const now = options.now ?? Date.now;

  async function check(context: AdapterContext): Promise<unknown> {
    const settings = settingsOf(context);
    let session: Session | undefined;
    try {
      session = await open(dialer, settings, timeoutOf(context, now), heloName);
      await session.command('QUIT', [221]);
      return { ok: true };
    } catch (error) {
      return mapError(error, 'connect');
    } finally {
      session?.close();
    }
  }

  async function send(context: AdapterContext, raw: unknown): Promise<unknown> {
    const parsed = SendEmailInputSchema.safeParse(raw);
    if (!parsed.success) return adapterError('INVALID_REQUEST', parsed.error.message, false);
    const input = parsed.data;
    const built = buildMime(input);
    const settings = settingsOf(context);
    let session: Session | undefined;
    let stage: 'connect' | 'recipient' | 'send' = 'connect';
    try {
      session = await open(dialer, settings, timeoutOf(context, now), heloName);
      await session.command(`MAIL FROM:<${input.from.email}>`, [250]);
      stage = 'recipient';
      const recipients = [...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])];
      for (const recipient of recipients) {
        await session.command(`RCPT TO:<${recipient.email}>`, [250, 251]);
      }
      stage = 'send';
      await session.command('DATA', [354]);
      session.write(`${dotStuff(built.raw)}${built.raw.endsWith('\r\n') ? '' : '\r\n'}.\r\n`);
      await session.command(null, [250]);
      await session.command('QUIT', [221]).catch(() => undefined);
      return { provider_message_id: built.messageId, accepted: true };
    } catch (error) {
      return mapError(error, stage);
    } finally {
      session?.close();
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
