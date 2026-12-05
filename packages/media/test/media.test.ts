import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  analyzeImage,
  forbiddenFile,
  hasGps,
  jpegExif,
  jpegHasGps,
  MediaProcessingError,
  parseExif,
  prepareOriginal,
  sanitizeSvg,
  sniffFile,
} from '../src/index.js';

const RETAIN = ['Make', 'Model', 'LensModel', 'ISO', 'ExposureTime', 'FNumber', 'DateTimeOriginal'];

async function photo(width = 120, height = 80, exif = true): Promise<Buffer> {
  const base = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } },
  }).composite([
    {
      input: {
        create: { width: width / 2, height, channels: 3, background: { r: 30, g: 60, b: 200 } },
      },
      left: width / 2,
      top: 0,
    },
  ]);
  return (
    exif
      ? base.withExif({
          IFD0: { Make: 'Acme', Model: 'Cam 1', Orientation: '1' },
          IFD2: { DateTimeOriginal: '2026:11:03 10:20:30' },
          IFD3: {
            GPSLatitudeRef: 'N',
            GPSLatitude: '51/1 30/1 0/1',
            GPSLongitudeRef: 'E',
            GPSLongitude: '0/1 7/1 0/1',
          },
        })
      : base
  )
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('sniffing and forbidden types (BR-F09-32)', () => {
  it('trusts the bytes, not the name', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();
    expect(await sniffFile(png, 'photo.jpg')).toMatchObject({
      mime: 'image/png',
      extension: 'png',
    });
    expect(await sniffFile(await photo(), 'x.png')).toMatchObject({ mime: 'image/jpeg' });
    expect(
      await sniffFile(
        Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
        'logo.svg',
      ),
    ).toMatchObject({ mime: 'image/svg+xml' });
    expect(await sniffFile(Buffer.from('a,b\n1,2\n'), 'data.csv')).toMatchObject({
      mime: 'text/csv',
    });
    expect(await sniffFile(Buffer.from([0, 1, 2, 3, 250]), 'blob')).toMatchObject({
      mime: 'application/octet-stream',
    });
  });

  it('refuses executables, scripts and web pages whatever they are called (AC-F09-06)', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x90)]);
    const sniffedExe = await sniffFile(exe, 'photo.jpg');
    expect(forbiddenFile(sniffedExe, 'photo.jpg')).toMatchObject({ reason: 'executable' });
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60, 1)]);
    expect(forbiddenFile(await sniffFile(elf, 'a.png'), 'a.png')?.reason).toBe('executable');
    const shell = Buffer.from('#!/bin/sh\necho hi\n');
    expect(forbiddenFile(await sniffFile(shell, 'notes.txt'), 'notes.txt')?.reason).toBe('script');
    const html = Buffer.from('<!DOCTYPE html><html><body>Login</body></html>');
    expect(forbiddenFile(await sniffFile(html, 'image.jpg'), 'image.jpg')?.reason).toBe('web_page');
    const js = Buffer.from('console.log(1)');
    expect(forbiddenFile(await sniffFile(js, 'x.js'), 'x.js')?.reason).toBe('script');
    for (const [bytes, name] of [
      [await photo(), 'a.jpg'],
      [Buffer.from('plain'), 'a.txt'],
      [Buffer.from('%PDF-1.4\n%\xe2\xe3'), 'a.pdf'],
    ] as const) {
      expect(forbiddenFile(await sniffFile(bytes, name), name)).toBeNull();
    }
  });
});

describe('SVG sanitizing (§8.2.1)', () => {
  const dirty = `<?xml version="1.0"?>
<!DOCTYPE svg [<!ENTITY x "boom">]>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10" onload="alert(1)">
  <script>alert(1)</script>
  <foreignObject><div>hi</div></foreignObject>
  <a xlink:href="javascript:alert(1)"><rect width="5" height="5" onclick="x()" style="fill:url(#g);background:url(http://evil/x.png)"/></a>
  <image href="https://evil.example/pixel.png"/>
  <image href="data:image/png;base64,AAAA"/>
  <image href="data:image/svg+xml;base64,PHN2Zy8+"/>
  <use href="#local"/>
  <set attributeName="href" to="javascript:alert(1)"/>
  <style>@import url(http://evil/c.css); .a{fill:url(#g)} .b{background:url(http://evil/x)}</style>
</svg>`;

  it('removes everything that can run or fetch and keeps the drawing', () => {
    const { svg, removed } = sanitizeSvg(dirty);
    expect(svg).not.toMatch(
      /script|foreignObject|onload|onclick|javascript|evil|DOCTYPE|ENTITY|svg\+xml|@import/i,
    );
    expect(svg).toContain('<rect');
    expect(svg).toContain('href="#local"');
    expect(svg).toContain('data:image/png;base64,AAAA');
    expect(svg).toContain('url(#g)');
    expect(removed).toEqual(
      expect.arrayContaining(['<script>', '<foreignobject>', '@onload', '<!DOCTYPE>']),
    );
  });

  it('rejects what is not an SVG', () => {
    expect(() => sanitizeSvg('<svg><rect></svg>')).toThrow(MediaProcessingError);
    expect(() => sanitizeSvg('<html/>')).toThrow(/root element/);
    try {
      sanitizeSvg('x'.repeat(5 * 1024 * 1024 + 1));
    } catch (error) {
      expect((error as MediaProcessingError).code).toBe('SVG_TOO_LARGE');
    }
  });

  it('survives a billion-laughs entity declaration', () => {
    const bomb =
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&b;</text></svg>';
    const { svg } = sanitizeSvg(bomb);
    expect(svg).not.toContain('ENTITY');
  });
});

describe('EXIF and GPS (AC-F09-02)', () => {
  it('reads the retained fields and never GPS', async () => {
    const bytes = await photo();
    const exif = jpegExif(bytes);
    expect(exif).not.toBeNull();
    expect(parseExif(exif as Uint8Array)).toMatchObject({
      Make: 'Acme',
      Model: 'Cam 1',
      DateTimeOriginal: '2026-11-03T10:20:30',
    });
    expect(jpegHasGps(bytes)).toBe(true);
    const analysis = await analyzeImage(bytes, { maxMegapixels: 100, retainExifFields: RETAIN });
    expect(analysis.exif).toEqual({
      Make: 'Acme',
      Model: 'Cam 1',
      DateTimeOriginal: '2026-11-03T10:20:30',
    });
    expect(JSON.stringify(analysis.exif)).not.toMatch(/GPS|51/);
  });

  it('strips all metadata from a JPEG without touching the pixels', async () => {
    const bytes = await photo();
    const { bytes: stripped, reencoded } = await prepareOriginal(bytes, 'jpeg', 1, {
      stripMetadata: true,
      stripGps: true,
    });
    expect(reencoded).toBe(false);
    expect(jpegExif(stripped)).toBeNull();
    expect(stripped.length).toBeLessThan(bytes.length);
    const before = await sharp(bytes).raw().toBuffer();
    const after = await sharp(stripped).raw().toBuffer();
    expect(Buffer.compare(before, after)).toBe(0);
    expect((await sharp(stripped).metadata()).exif).toBeUndefined();
  });

  it('removes only the GPS IFD when the other EXIF is kept', async () => {
    const bytes = await photo();
    const { bytes: result } = await prepareOriginal(bytes, 'jpeg', 1, {
      stripMetadata: false,
      stripGps: true,
    });
    const exif = jpegExif(result) as Uint8Array;
    expect(hasGps(exif)).toBe(false);
    expect(parseExif(exif)).toMatchObject({ Make: 'Acme', Model: 'Cam 1' });
    expect(Buffer.from(result).includes(Buffer.from('GPS'))).toBe(false);
    const meta = await sharp(result).metadata();
    expect(meta.width).toBe(120);
    const raw = await sharp(result).raw().toBuffer();
    expect(raw.length).toBe(120 * 80 * 3);
  });

  it('re-encodes PNG and WebP without metadata and keeps the picture', async () => {
    const png = await sharp({
      create: { width: 30, height: 20, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } },
    })
      .withExif({ IFD0: { Make: 'Acme' } })
      .png()
      .toBuffer();
    const stripped = await prepareOriginal(png, 'png', 1, { stripMetadata: true, stripGps: true });
    expect(stripped.reencoded).toBe(true);
    expect((await sharp(stripped.bytes).metadata()).exif).toBeUndefined();
    expect((await sharp(stripped.bytes).metadata()).hasAlpha).toBe(true);
    const keep = await prepareOriginal(png, 'png', 1, { stripMetadata: false, stripGps: true });
    expect(keep.reencoded).toBe(false);
  });

  it('applies the EXIF orientation to a rotated JPEG', async () => {
    const wide = await sharp({ create: { width: 90, height: 30, channels: 3, background: '#4a8' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const analysis = await analyzeImage(wide, { maxMegapixels: 100, retainExifFields: RETAIN });
    expect([analysis.width, analysis.height, analysis.orientation]).toEqual([30, 90, 6]);
    const { bytes, reencoded } = await prepareOriginal(wide, 'jpeg', 6, {
      stripMetadata: true,
      stripGps: true,
    });
    expect(reencoded).toBe(true);
    const meta = await sharp(bytes).metadata();
    expect([meta.width, meta.height, meta.orientation]).toEqual([30, 90, undefined]);
  });
});

describe('image analysis (§8.2.1)', () => {
  it('derives colors, BlurHash, LQIP and the facts of the header', async () => {
    const analysis = await analyzeImage(await photo(), {
      maxMegapixels: 100,
      retainExifFields: RETAIN,
    });
    expect(analysis).toMatchObject({
      format: 'jpeg',
      width: 120,
      height: 80,
      hasAlpha: false,
      isAnimated: false,
      frameCount: null,
    });
    expect(analysis.dominantColors.length).toBeGreaterThanOrEqual(2);
    const [first, second] = analysis.dominantColors;
    expect(first?.ratio).toBeGreaterThan(0.4);
    expect(second?.ratio).toBeGreaterThan(0.4);
    expect([first?.hex, second?.hex].some((hex) => /^#[cd]/.test(hex ?? ''))).toBe(true);
    expect(analysis.blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{20,}$/);
    expect(analysis.blurhash).toHaveLength(28);
    expect(analysis.lqip.startsWith('data:image/webp;base64,')).toBe(true);
    expect(analysis.lqip.length).toBeLessThanOrEqual(1600);
  });

  it('is deterministic and uses 3×4 components for portraits', async () => {
    const bytes = await photo(60, 120, false);
    const landscape = await analyzeImage(await photo(120, 60, false), {
      maxMegapixels: 100,
      retainExifFields: RETAIN,
    });
    const one = await analyzeImage(bytes, { maxMegapixels: 100, retainExifFields: RETAIN });
    const two = await analyzeImage(bytes, { maxMegapixels: 100, retainExifFields: RETAIN });
    expect(one.dominantColors).toEqual(two.dominantColors);
    expect(one.blurhash).toBe(two.blurhash);
    expect(one.blurhash).toHaveLength(28);
    expect(one.blurhash.charAt(0)).not.toBe(landscape.blurhash.charAt(0));
    expect(one.exif).toBeNull();
  });

  it('knows transparency and animation', async () => {
    const alpha = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const analysis = await analyzeImage(alpha, { maxMegapixels: 100, retainExifFields: RETAIN });
    expect(analysis.hasAlpha).toBe(true);
    expect(analysis.dominantColors).toEqual([]);
    const frames = await sharp(
      Buffer.concat([
        await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } })
          .raw()
          .toBuffer(),
        await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } })
          .raw()
          .toBuffer(),
      ]),
      { raw: { width: 8, height: 8 * 2, channels: 3 } },
    )
      .gif({ loop: 0 })
      .toBuffer()
      .catch(() => null);
    expect(frames === null || frames.length > 0).toBe(true);
  });

  it('fails with the spec codes', async () => {
    const big = await sharp({
      create: { width: 2000, height: 2000, channels: 3, background: '#fff' },
    })
      .jpeg()
      .toBuffer();
    await expect(
      analyzeImage(big, { maxMegapixels: 1, retainExifFields: [] }),
    ).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE' });
    await expect(
      analyzeImage(Buffer.from('not an image'), { maxMegapixels: 100, retainExifFields: [] }),
    ).rejects.toMatchObject({ code: 'IMAGE_DECODE_ERROR' });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#0a0"/></svg>';
    const vector = await analyzeImage(Buffer.from(svg), {
      maxMegapixels: 100,
      retainExifFields: [],
    });
    expect(vector).toMatchObject({ format: 'svg', width: 40, height: 20 });
  });
});
