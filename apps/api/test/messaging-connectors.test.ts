import { createSign, generateKeyPairSync } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../src/integrations/adapters.js';
import {
  createAmazonSesAdapter,
  snsStringToSign,
} from '../src/integrations/connectors/messaging/amazon-ses.js';
import { signRequest } from '../src/integrations/connectors/messaging/aws-sigv4.js';
import type { HttpRequest, HttpResponse } from '../src/integrations/connectors/messaging/http.js';
import { buildMime, encodeWord } from '../src/integrations/connectors/messaging/mime.js';
import { createSmtpAdapter } from '../src/integrations/connectors/messaging/smtp.js';
import {
  createTwilioSmsAdapter,
  twilioSignature,
} from '../src/integrations/connectors/messaging/twilio-sms.js';
import {
  MessagingWebhookOutputSchema,
  SendEmailOutputSchema,
} from '../src/integrations/messaging-contract.js';

/**
 * F24.13 P0 messaging connectors: Amazon SES (SigV4, raw send, domains, SNS events), generic SMTP
 * and Twilio SMS. Provider APIs are fakes: an HTTP stub and a local fake SMTP server.
 */

const NOW = Date.parse('2026-12-01T10:00:00Z');
const context = (credentials: Record<string, unknown>): AdapterContext => ({
  connectionId: 'c1',
  environmentId: 'e1',
  organizationId: 'o1',
  definitionKey: 'x',
  mode: 'live',
  settings: {},
  credentials,
  deadlineAt: Date.now() + 10_000,
  idempotencyKey: 'k',
  requestId: 'req_1',
});

function stubHttp(answer: (request: HttpRequest) => HttpResponse) {
  const calls: HttpRequest[] = [];
  return {
    calls,
    http: (request: HttpRequest) => {
      calls.push(request);
      return Promise.resolve(answer(request));
    },
  };
}

const email = {
  message_id: 'msg_1',
  from: { email: 'hello@shop.ba', name: 'Šop Banja Luka' },
  to: [{ email: 'ana@example.ba', name: 'Ana' }],
  bcc: [{ email: 'archive@shop.ba' }],
  subject: 'Vaša narudžba',
  text: 'Hvala!\n.dot line',
  html: '<p>Hvala!</p>',
  headers: { 'List-Unsubscribe': '<https://u.test/x>', Bcc: 'leak@example.com' },
};

describe('MIME', () => {
  it('encodes non-ASCII headers, builds alternatives and never writes Bcc', () => {
    const built = buildMime(email, { date: new Date(NOW) });
    expect(built.raw).toContain(`Subject: ${encodeWord('Vaša narudžba')}`);
    expect(built.raw).toContain('multipart/alternative');
    expect(built.raw).toContain('List-Unsubscribe: <https://u.test/x>');
    expect(built.raw).not.toMatch(/^Bcc:/im);
    expect(built.messageId).toMatch(/^<msg_1\.[0-9a-f]+@shop\.ba>$/);
  });
});

describe('AWS SigV4', () => {
  it('matches the AWS get-vanilla test vector', () => {
    const headers = signRequest({
      method: 'GET',
      url: 'https://example.amazonaws.com/',
      body: '',
      region: 'us-east-1',
      service: 'service',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      date: new Date('2015-08-30T12:36:00Z'),
      contentHashHeader: false,
    });
    expect(headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
  });
});

describe('Amazon SES', () => {
  const ses = context({
    access_key_id: 'AKIAFAKE',
    secret_access_key: 'secret',
    region: 'eu-central-1',
  });

  it('sends raw MIME with Bcc only in the destination', async () => {
    const stub = stubHttp(() => ({ status: 200, body: JSON.stringify({ MessageId: 'ses-1' }) }));
    const adapter = createAmazonSesAdapter({ http: stub.http, now: () => NOW });
    const result = await adapter.call('send_email', ses, email);
    expect(SendEmailOutputSchema.parse(result)).toEqual({
      provider_message_id: 'ses-1',
      accepted: true,
    });
    const call = stub.calls[0] as HttpRequest;
    expect(call.url).toBe('https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails');
    expect(call.headers['authorization']).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAFAKE\/20261201\/eu-central-1\/ses\/aws4_request/,
    );
    expect(call.headers['host']).toBeUndefined();
    const body = JSON.parse(call.body as string) as {
      Destination: { BccAddresses: string[] };
      Content: { Raw: { Data: string } };
      EmailTags: { Name: string; Value: string }[];
    };
    expect(body.Destination.BccAddresses).toEqual(['archive@shop.ba']);
    const raw = Buffer.from(body.Content.Raw.Data, 'base64').toString('utf8');
    expect(raw).not.toMatch(/archive@shop\.ba/);
    expect(body.EmailTags).toEqual([{ Name: 'message_id', Value: 'msg_1' }]);
  });

  it('maps SES errors', async () => {
    const answers = [
      {
        status: 400,
        body: JSON.stringify({
          __type: 'MessageRejected',
          message: 'Email address is not verified.',
        }),
      },
      { status: 403, body: JSON.stringify({ __type: 'InvalidClientTokenId', message: 'bad' }) },
      {
        status: 429,
        body: JSON.stringify({ __type: 'TooManyRequestsException', message: 'slow' }),
      },
    ];
    const codes = [];
    for (const answer of answers) {
      const adapter = createAmazonSesAdapter({ http: stubHttp(() => answer).http, now: () => NOW });
      const result = (await adapter.call('send_email', ses, email)) as {
        error: { code: string; retryable: boolean };
      };
      codes.push([result.error.code, result.error.retryable]);
    }
    expect(codes).toEqual([
      ['SENDER_NOT_VERIFIED', false],
      ['AUTH_FAILED', false],
      ['RATE_LIMITED', true],
    ]);
  });

  it('creates a domain identity, reading it when it exists already', async () => {
    const stub = stubHttp((request) =>
      request.method === 'POST'
        ? { status: 409, body: JSON.stringify({ __type: 'AlreadyExistsException' }) }
        : {
            status: 200,
            body: JSON.stringify({ DkimAttributes: { Status: 'PENDING', Tokens: ['a1', 'b2'] } }),
          },
    );
    const adapter = createAmazonSesAdapter({ http: stub.http, now: () => NOW });
    const result = await adapter.call('create_domain', ses, { domain: 'Shop.ba' });
    expect(result).toEqual({
      status: 'pending',
      dns_records: [
        {
          type: 'CNAME',
          host: 'a1._domainkey.shop.ba',
          value: 'a1.dkim.amazonses.com',
          purpose: 'dkim',
          verified: false,
        },
        {
          type: 'CNAME',
          host: 'b2._domainkey.shop.ba',
          value: 'b2.dkim.amazonses.com',
          purpose: 'dkim',
          verified: false,
        },
      ],
    });
    expect(stub.calls[1]?.url).toBe(
      'https://email.eu-central-1.amazonaws.com/v2/email/identities/shop.ba',
    );
  });

  it('reports the sandbox on test_connection', async () => {
    const adapter = createAmazonSesAdapter({
      http: stubHttp(() => ({
        status: 200,
        body: JSON.stringify({ SendingEnabled: true, ProductionAccessEnabled: false }),
      })).http,
      now: () => NOW,
    });
    expect(await adapter.call('test_connection', ses, {})).toMatchObject({
      ok: true,
      account: { environment: 'sandbox' },
      warnings: ['ses_sandbox'],
    });
  });

  it('verifies the SNS signature and normalizes bounces', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const ses_event = {
      eventType: 'Bounce',
      mail: {
        messageId: 'ses-1',
        timestamp: '2026-12-01T10:00:00Z',
        tags: { message_id: ['msg_1'] },
      },
      bounce: {
        bounceType: 'Permanent',
        bounceSubType: 'General',
        feedbackId: 'fb-1',
        timestamp: '2026-12-01T10:00:05Z',
        bouncedRecipients: [
          {
            emailAddress: 'ana@example.ba',
            status: '5.1.1',
            diagnosticCode: 'smtp; 550 user unknown',
          },
        ],
      },
    };
    const message: Record<string, string> = {
      Type: 'Notification',
      MessageId: 'sns-1',
      TopicArn: 'arn:aws:sns:eu-central-1:1:ses',
      Message: JSON.stringify(ses_event),
      Timestamp: '2026-12-01T10:00:06Z',
      SignatureVersion: '2',
      SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-x.pem',
    };
    const signer = createSign('RSA-SHA256');
    signer.update(snsStringToSign(message));
    message['Signature'] = signer.sign(privateKey, 'base64');
    const adapter = createAmazonSesAdapter({
      fetchCertificate: () =>
        Promise.resolve(publicKey.export({ type: 'spki', format: 'pem' }).toString()),
    });
    const input = (body: unknown) => ({
      headers: {},
      raw_body_base64: Buffer.from(JSON.stringify(body)).toString('base64'),
    });
    expect(await adapter.call('verify_webhook', ses, input(message))).toEqual({
      valid: true,
      event_id: 'sns-1',
    });
    expect(await adapter.call('verify_webhook', ses, input({ ...message, Message: '{}' }))).toEqual(
      { valid: false },
    );
    expect(
      await adapter.call(
        'verify_webhook',
        ses,
        input({ ...message, SigningCertURL: 'https://evil.test/x.pem' }),
      ),
    ).toEqual({ valid: false });
    const parsed = MessagingWebhookOutputSchema.parse(
      await adapter.call('parse_webhook', ses, input(message)),
    );
    expect(parsed.events).toEqual([
      {
        type: 'message.bounced',
        provider_message_id: 'ses-1',
        message_id: 'msg_1',
        provider_event_id: 'fb-1',
        recipient: 'ana@example.ba',
        occurred_at: '2026-12-01T10:00:05Z',
        bounce_type: 'hard',
        code: '5.1.1',
        diagnostic: 'smtp; 550 user unknown',
      },
    ]);
  });
});

describe('Twilio SMS', () => {
  const twilio = context({ account_sid: 'AC123', auth_token: 'tok' });

  it('sends from an alphanumeric sender and maps errors', async () => {
    const stub = stubHttp(() => ({
      status: 201,
      body: JSON.stringify({ sid: 'SM1', status: 'queued', num_segments: '2' }),
    }));
    const adapter = createTwilioSmsAdapter({ http: stub.http, now: () => NOW });
    const result = await adapter.call('send_sms', twilio, {
      message_id: 'msg_2',
      from: { sender_id: 'SHOPBA' },
      to: '+38765123456',
      body: 'Vaša narudžba je poslana.',
    });
    expect(result).toEqual({ provider_message_id: 'SM1', segments: 2, accepted: true });
    const call = stub.calls[0] as HttpRequest;
    expect(call.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
    expect(call.headers['authorization']).toBe(
      `Basic ${Buffer.from('AC123:tok').toString('base64')}`,
    );
    expect(Object.fromEntries(new URLSearchParams(call.body))).toEqual({
      From: 'SHOPBA',
      To: '+38765123456',
      Body: 'Vaša narudžba je poslana.',
    });
    const failing = createTwilioSmsAdapter({
      http: stubHttp(() => ({
        status: 400,
        body: JSON.stringify({ code: 21211, message: 'Invalid To' }),
      })).http,
    });
    expect(
      await failing.call('send_sms', twilio, {
        message_id: 'msg_3',
        from: { number: '+15005550006' },
        to: '+38765000000',
        body: 'x',
      }),
    ).toMatchObject({
      error: { code: 'RECIPIENT_INVALID', retryable: false, provider_code: '21211' },
    });
  });

  it('verifies callbacks and parses STOP and delivery reports', async () => {
    const adapter = createTwilioSmsAdapter({ now: () => NOW });
    const url = 'https://api.platform.test/webhooks/con_1/abc';
    const form = {
      MessageSid: 'SM9',
      From: '+38765123456',
      To: 'SHOPBA',
      Body: ' stop ',
      SmsStatus: 'received',
    };
    const body = new URLSearchParams(form).toString();
    const signature = twilioSignature('tok', url, Object.entries(form));
    const input = (headers: Record<string, string>) => ({
      headers,
      url,
      raw_body_base64: Buffer.from(body).toString('base64'),
    });
    expect(
      await adapter.call('verify_webhook', twilio, input({ 'X-Twilio-Signature': signature })),
    ).toEqual({
      valid: true,
      event_id: 'SM9:inbound',
    });
    expect(
      await adapter.call('verify_webhook', twilio, input({ 'X-Twilio-Signature': 'bad' })),
    ).toEqual({
      valid: false,
    });
    const inbound = MessagingWebhookOutputSchema.parse(
      await adapter.call('parse_webhook', twilio, input({})),
    );
    expect(inbound.events[0]).toMatchObject({
      type: 'sms.inbound',
      keyword: 'STOP',
      from: '+38765123456',
    });
    const report = new URLSearchParams({
      MessageSid: 'SM1',
      MessageStatus: 'undelivered',
      ErrorCode: '30005',
      To: '+38765123456',
    });
    const parsed = MessagingWebhookOutputSchema.parse(
      await adapter.call('parse_webhook', twilio, {
        headers: {},
        raw_body_base64: Buffer.from(report.toString()).toString('base64'),
      }),
    );
    expect(parsed.events[0]).toMatchObject({ type: 'message.undelivered', code: '30005' });
  });
});

describe('SMTP', () => {
  type Script = { rcptReply?: string; authReply?: string };
  let server: Server;
  let port = 0;
  let script: Script = {};
  const transcript: string[] = [];
  let data = '';

  beforeAll(async () => {
    server = createServer((socket) => {
      socket.setEncoding('utf8');
      let inData = false;
      let buffer = '';
      socket.write('220 fake.smtp.test ESMTP\r\n');
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write('250 2.0.0 queued\r\n');
        }
        let index = buffer.indexOf('\r\n');
        while (!inData && index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          transcript.push(line);
          const verb = line.split(' ')[0]?.toUpperCase();
          if (verb === 'EHLO') socket.write('250-fake.smtp.test\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (verb === 'AUTH') socket.write(script.authReply ?? '235 2.7.0 ok\r\n');
          else if (verb === 'MAIL') socket.write('250 ok\r\n');
          else if (verb === 'RCPT') socket.write(script.rcptReply ?? '250 ok\r\n');
          else if (verb === 'DATA') {
            socket.write('354 go\r\n');
            inData = true;
          } else if (verb === 'QUIT') {
            socket.write('221 bye\r\n');
            socket.end();
          }
          index = buffer.indexOf('\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const smtp = () =>
    context({
      host: '127.0.0.1',
      port: String(port),
      security: 'none',
      username: 'u',
      password: 'p',
    });

  it('authenticates and sends the raw MIME to all recipients, Bcc only in the envelope', async () => {
    transcript.length = 0;
    script = {};
    const adapter = createSmtpAdapter({ heloName: 'test.local' });
    const result = await adapter.call('send_email', smtp(), email);
    expect(SendEmailOutputSchema.parse(result).accepted).toBe(true);
    expect(transcript).toEqual([
      'EHLO test.local',
      `AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`,
      'MAIL FROM:<hello@shop.ba>',
      'RCPT TO:<ana@example.ba>',
      'RCPT TO:<archive@shop.ba>',
      'DATA',
    ]);
    expect(data).toContain('To: "Ana" <ana@example.ba>');
    expect(data).not.toMatch(/^Bcc:/im);
    // nodemailer closes the socket after a send; verify() ends its session with QUIT
    transcript.length = 0;
    expect(await adapter.call('health_check', smtp(), {})).toEqual({ ok: true });
    expect(transcript.slice(0, 2)).toEqual([
      'EHLO test.local',
      `AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`,
    ]);
  });

  it('maps a rejected recipient and failed authentication', async () => {
    const adapter = createSmtpAdapter();
    script = { rcptReply: '550 5.1.1 no such user\r\n' };
    expect(await adapter.call('send_email', smtp(), email)).toMatchObject({
      error: { code: 'RECIPIENT_INVALID', retryable: false, provider_code: '550' },
    });
    script = { authReply: '535 5.7.8 bad credentials\r\n' };
    expect(await adapter.call('test_connection', smtp(), {})).toMatchObject({
      error: { code: 'AUTH_FAILED' },
    });
    script = { rcptReply: '451 4.3.0 try later\r\n' };
    expect(await adapter.call('send_email', smtp(), email)).toMatchObject({
      error: { code: 'UNAVAILABLE', retryable: true },
    });
  });
});
