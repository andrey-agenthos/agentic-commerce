import { describe, expect, it } from 'vitest';
import {
  embedUrl,
  oembedUrl,
  parseExternalVideo,
  posterUrls,
} from '../src/media/external-video.js';
import {
  SafeUrlFetcher,
  UrlFetchError,
  isPublicAddress,
  type Resolved,
  type Transport,
} from '../src/media/fetcher.js';
import { extractEntry, naturalCompare, parseCsv, readZip, ZipError } from '../src/media/zip.js';
import { makeZip } from './support/zip.js';

/**
 * F09.8 guards without a network: the SSRF checks of BR-F09-35 (AC-F09-24), external video
 * links (§8.1.6) and the ZIP guards of BR-F09-36. The fetcher gets a fake resolver and a fake
 * transport, so no real URL is ever requested.
 */

type Reply = { status: number; headers?: Record<string, string>; body?: string };

function fake(dns: Record<string, string[]>, replies: Record<string, Reply | Reply[]>) {
  const connections: { url: string; address: string }[] = [];
  const resolve = (host: string): Promise<Resolved[]> => {
    const answers = dns[host];
    if (!answers) return Promise.reject(new Error('NXDOMAIN'));
    return Promise.resolve(
      answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  };
  const transport: Transport = ({ url, address }) => {
    connections.push({ url: url.href, address: address.address });
    const entry = replies[url.href];
    const reply = Array.isArray(entry) ? entry.shift() : entry;
    if (!reply) return Promise.reject(new Error(`no reply for ${url.href}`));
    const bytes = new TextEncoder().encode(reply.body ?? '');
    return Promise.resolve({
      status: reply.status,
      headers: reply.headers ?? {},
      body: (async function* () {
        await Promise.resolve();
        yield bytes;
      })(),
      close: () => undefined,
    });
  };
  const fetcher = new SafeUrlFetcher({ resolve, transport, sleep: () => Promise.resolve() });
  return { fetcher, connections };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof UrlFetchError ? `${error.code}:${error.reason}` : String(error);
  }
}

describe('public address check (BR-F09-35)', () => {
  it('blocks private, loopback, link-local, metadata and reserved ranges', () => {
    for (const ip of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '127.0.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fe80::1',
      'fd00:ec2::254',
      'fc00::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::a9fe:a9fe',
      '2001:db8::1',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
  it('allows public unicast addresses', () => {
    for (const ip of [
      '93.184.216.34',
      '8.8.8.8',
      '172.32.0.1',
      '2606:4700::1111',
      '::ffff:8.8.8.8',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });
});

describe('SafeUrlFetcher (AC-F09-24)', () => {
  it('refuses a name resolving to the metadata address without connecting', async () => {
    const { fetcher, connections } = fake({ 'evil.test': ['169.254.169.254'] }, {});
    expect(await codeOf(fetcher.fetch('http://evil.test/a.jpg', { maxBytes: 100 }))).toBe(
      'URL_NOT_ALLOWED:private_address',
    );
    expect(await codeOf(fetcher.check('http://169.254.169.254/latest/meta-data'))).toBe(
      'URL_NOT_ALLOWED:private_address',
    );
    expect(connections).toEqual([]);
  });

  it('refuses a name with any private answer, odd schemes, ports and credentials', async () => {
    const { fetcher } = fake({ 'mixed.test': ['93.184.216.34', '10.0.0.5'] }, {});
    expect(await codeOf(fetcher.check('https://mixed.test/x'))).toBe(
      'URL_NOT_ALLOWED:private_address',
    );
    expect(await codeOf(fetcher.check('file:///etc/passwd'))).toBe('URL_NOT_ALLOWED:scheme');
    expect(await codeOf(fetcher.check('ftp://example.test/a'))).toBe('URL_NOT_ALLOWED:scheme');
    expect(await codeOf(fetcher.check('http://example.test:22/a'))).toBe('URL_NOT_ALLOWED:port');
    expect(await codeOf(fetcher.check('http://user:pw@example.test/a'))).toBe(
      'URL_NOT_ALLOWED:credentials',
    );
    expect(await codeOf(fetcher.check('http://[::1]/a'))).toBe('URL_NOT_ALLOWED:private_address');
  });

  it('checks every redirect hop and connects only to the vetted address', async () => {
    const { fetcher, connections } = fake(
      { 'cdn.test': ['93.184.216.34'], 'internal.test': ['192.168.0.10'] },
      {
        'https://cdn.test/a.jpg': { status: 302, headers: { location: 'http://internal.test/x' } },
      },
    );
    expect(await codeOf(fetcher.fetch('https://cdn.test/a.jpg', { maxBytes: 100 }))).toBe(
      'URL_NOT_ALLOWED:private_address',
    );
    expect(connections).toEqual([{ url: 'https://cdn.test/a.jpg', address: '93.184.216.34' }]);
  });

  it('follows at most five redirects', async () => {
    const replies: Record<string, Reply> = {};
    for (let i = 0; i < 7; i += 1) {
      replies[`https://cdn.test/${String(i)}`] = {
        status: 301,
        headers: { location: `/${String(i + 1)}` },
      };
    }
    const { fetcher, connections } = fake({ 'cdn.test': ['93.184.216.34'] }, replies);
    expect(await codeOf(fetcher.fetch('https://cdn.test/0', { maxBytes: 100 }))).toBe(
      'URL_FETCH_FAILED:too_many_redirects',
    );
    expect(connections).toHaveLength(6);
  });

  it('downloads, names the file and enforces the size cap', async () => {
    const { fetcher } = fake(
      { 'cdn.test': ['93.184.216.34'] },
      {
        'https://cdn.test/img/Navy%20Suit.jpg': {
          status: 200,
          headers: { 'content-type': 'image/jpeg; charset=binary' },
          body: 'jpegbytes',
        },
        'https://cdn.test/big': { status: 200, body: 'x'.repeat(50) },
        'https://cdn.test/declared': {
          status: 200,
          headers: { 'content-length': '5000' },
          body: 'x',
        },
        'https://cdn.test/dl': {
          status: 200,
          headers: { 'content-disposition': 'attachment; filename="spec sheet.pdf"' },
          body: 'pdf',
        },
      },
    );
    const got = await fetcher.fetch('https://cdn.test/img/Navy%20Suit.jpg', { maxBytes: 100 });
    expect(new TextDecoder().decode(got.bytes)).toBe('jpegbytes');
    expect(got).toMatchObject({ filename: 'Navy Suit.jpg', contentType: 'image/jpeg' });
    expect(await codeOf(fetcher.fetch('https://cdn.test/big', { maxBytes: 10 }))).toBe(
      'FILE_TOO_LARGE:body',
    );
    expect(await codeOf(fetcher.fetch('https://cdn.test/declared', { maxBytes: 10 }))).toBe(
      'FILE_TOO_LARGE:content_length',
    );
    expect((await fetcher.fetch('https://cdn.test/dl', { maxBytes: 10 })).filename).toBe(
      'spec sheet.pdf',
    );
  });

  it('retries 429 up to three times, then fails on the status', async () => {
    const { fetcher, connections } = fake(
      { 'cdn.test': ['93.184.216.34'] },
      {
        'https://cdn.test/a': [
          { status: 429, headers: { 'retry-after': '1' } },
          { status: 429 },
          { status: 200, body: 'ok' },
        ],
        'https://cdn.test/b': [{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }],
      },
    );
    expect((await fetcher.fetch('https://cdn.test/a', { maxBytes: 10 })).bytes).toHaveLength(2);
    expect(await codeOf(fetcher.fetch('https://cdn.test/b', { maxBytes: 10 }))).toBe(
      'URL_FETCH_FAILED:status',
    );
    expect(connections).toHaveLength(7);
  });
});

describe('external video links (§8.1.6)', () => {
  it('recognises the provider patterns', () => {
    expect(parseExternalVideo('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10')).toEqual({
      provider: 'youtube',
      id: 'dQw4w9WgXcQ',
    });
    for (const url of [
      'https://youtu.be/dQw4w9WgXcQ',
      'https://youtube.com/shorts/dQw4w9WgXcQ',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    ]) {
      expect(parseExternalVideo(url)?.id, url).toBe('dQw4w9WgXcQ');
    }
    expect(parseExternalVideo('https://vimeo.com/76979871/abc123')).toEqual({
      provider: 'vimeo',
      id: '76979871',
      hash: 'abc123',
    });
    expect(parseExternalVideo('https://player.vimeo.com/video/76979871?h=ff00')).toMatchObject({
      id: '76979871',
      hash: 'ff00',
    });
    expect(parseExternalVideo('https://acme.wistia.com/medias/abc123xyz')).toEqual({
      provider: 'wistia',
      id: 'abc123xyz',
    });
    expect(parseExternalVideo('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(parseExternalVideo('https://example.com/video.mp4')).toBeNull();
  });
  it('builds privacy-enhanced embeds, oEmbed and poster URLs', () => {
    const yt = { provider: 'youtube' as const, id: 'dQw4w9WgXcQ' };
    expect(embedUrl(yt)).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(oembedUrl(yt)).toContain('https://www.youtube.com/oembed?url=');
    expect(posterUrls(yt, null)[0]).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
    expect(embedUrl({ provider: 'vimeo', id: '1', hash: 'ab' })).toBe(
      'https://player.vimeo.com/video/1?dnt=1&h=ab',
    );
  });
});

describe('ZIP guards (BR-F09-36)', () => {
  it('lists and extracts entries, skipping unsafe and hidden paths', () => {
    const archive = makeZip([
      { path: 'Suits/Navy/1.jpg', body: 'one' },
      { path: 'Suits/Navy/2.jpg', body: 'two two two two two two', deflate: true },
      { path: '../escape.jpg', body: 'x' },
      { path: '/etc/passwd', body: 'x' },
      { path: '__MACOSX/Suits/._1.jpg', body: 'x' },
      { path: 'Suits/.DS_Store', body: 'x' },
      { path: 'Suits/', body: '' },
    ]);
    const { entries, skipped } = readZip(archive, { skipHidden: true });
    expect(entries.map((entry) => entry.path)).toEqual(['Suits/Navy/1.jpg', 'Suits/Navy/2.jpg']);
    expect(skipped).toEqual([
      { path: '../escape.jpg', reason: 'ZIP_ENTRY_UNSAFE' },
      { path: '/etc/passwd', reason: 'ZIP_ENTRY_UNSAFE' },
      { path: '__MACOSX/Suits/._1.jpg', reason: 'hidden' },
      { path: 'Suits/.DS_Store', reason: 'hidden' },
      { path: 'Suits/', reason: 'directory' },
    ]);
    const second = entries[1];
    if (!second) throw new Error('missing');
    expect(new TextDecoder().decode(extractEntry(archive, second))).toBe('two two two two two two');
    expect(readZip(archive, { skipHidden: false }).entries).toHaveLength(4);
  });

  it('refuses a zip bomb by ratio and an entry that inflates past its declared size', () => {
    const zeros = new Uint8Array(1_000_000);
    expect(() =>
      readZip(makeZip([{ path: 'bomb.bin', body: zeros, deflate: true }]), {
        skipHidden: true,
      }),
    ).toThrow(ZipError);
    const liar = makeZip([{ path: 'a.txt', body: 'a'.repeat(400), deflate: true, claim: 10 }]);
    const { entries } = readZip(liar, { skipHidden: true });
    const [entry] = entries;
    if (!entry) throw new Error('missing');
    expect(() => extractEntry(liar, entry)).toThrow(ZipError);
    expect(() => readZip(new TextEncoder().encode('not a zip'), { skipHidden: true })).toThrow(
      ZipError,
    );
  });

  it('sorts frames naturally and parses manifest.csv', () => {
    expect(['a10.jpg', 'a2.jpg', 'a1.jpg'].sort(naturalCompare)).toEqual([
      'a1.jpg',
      'a2.jpg',
      'a10.jpg',
    ]);
    expect(parseCsv('filename,alt,tags\r\n1.jpg,"Navy, front",suit|navy\n')).toEqual([
      { filename: '1.jpg', alt: 'Navy, front', tags: 'suit|navy' },
    ]);
  });
});
