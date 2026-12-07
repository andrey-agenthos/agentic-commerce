import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseTransform, renderImage, type RenderOptions } from '../src/index.js';

const SETTINGS = { maxOutputDimension: 4096, defaultQuality: 80, autoFormat: true };
const RED = { r: 255, g: 0, b: 0 };
const BLUE = { r: 0, g: 0, b: 255 };

/** 400×300: the left 200 px red, the right 200 px blue. */
let split: Buffer;

beforeAll(async () => {
  const half = (color: typeof RED, width: number) =>
    sharp({ create: { width, height: 300, channels: 3, background: color } })
      .png()
      .toBuffer();
  split = await sharp({ create: { width: 400, height: 300, channels: 3, background: BLUE } })
    .composite([{ input: await half(RED, 200), left: 0, top: 0 }])
    .png()
    .toBuffer();
});

const render = (segment: string, extra: Partial<RenderOptions> = {}, source = split) =>
  renderImage(source, {
    params: parseTransform(segment),
    bucket: 'jpeg',
    settings: SETTINGS,
    ...extra,
  });

async function pixel(buffer: Buffer, x: number, y: number) {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return { r: data[at] ?? -1, g: data[at + 1] ?? -1, b: data[at + 2] ?? -1, a: data[at + 3] };
}
const near = (actual: { r: number; g: number; b: number }, want: typeof RED, slack = 40) =>
  Math.abs(actual.r - want.r) <= slack &&
  Math.abs(actual.g - want.g) <= slack &&
  Math.abs(actual.b - want.b) <= slack;

describe('geometry', () => {
  it('cover follows the focal point (§8.3.2)', async () => {
    const left = await render('w_100,h_100,fit_cover,f_png', { focal: { x: 0.1, y: 0.5 } });
    expect([left.width, left.height]).toEqual([100, 100]);
    expect(near(await pixel(left.body, 25, 50), RED)).toBe(true);
    const right = await render('w_100,h_100,fit_cover,f_png', { focal: { x: 0.9, y: 0.5 } });
    expect(near(await pixel(right.body, 75, 50), BLUE)).toBe(true);
    // The window sits at the far side of the scaled picture: red still shows at its left edge.
    expect(near(await pixel(right.body, 5, 50), RED)).toBe(true);
    expect(near(await pixel(left.body, 90, 50), BLUE)).toBe(true);
  });

  it('contain pads with the background colour', async () => {
    const out = await render('w_200,h_200,fit_contain,bg_00FF00,f_png');
    expect([out.width, out.height]).toEqual([200, 200]);
    expect(near(await pixel(out.body, 100, 2), { r: 0, g: 255, b: 0 })).toBe(true);
    expect(near(await pixel(out.body, 20, 100), RED)).toBe(true);
  });

  it('pads transparent for formats with alpha and white for jpeg', async () => {
    const png = await render('w_200,h_200,fit_pad,f_png');
    expect((await pixel(png.body, 100, 2)).a).toBe(0);
    const jpeg = await render('w_200,h_200,fit_pad,f_jpeg');
    expect(near(await pixel(jpeg.body, 100, 2), { r: 255, g: 255, b: 255 })).toBe(true);
  });

  it('does not upscale unless asked (AC-F09-11)', async () => {
    const small = await render('w_2000,f_png');
    expect([small.width, small.height]).toEqual([400, 300]);
    const big = await render('w_800,upscale_true,f_png');
    expect([big.width, big.height]).toEqual([800, 600]);
  });

  it('applies dpr and the output cap', async () => {
    const dpr = await render('w_100,dpr_2,f_png');
    expect(dpr.width).toBe(200);
    const capped = await render('w_300,upscale_true,f_png', {
      settings: { ...SETTINGS, maxOutputDimension: 256 },
    });
    expect(capped.width).toBe(256);
  });

  it('turns by `rot` and the stored rotation before the geometry', async () => {
    const turned = await render('rot_90,f_png');
    expect([turned.width, turned.height]).toEqual([300, 400]);
    const both = await render('rot_90,f_png', { storedRotation: 90 });
    expect([both.width, both.height]).toEqual([400, 300]);
  });

  it('flips', async () => {
    const out = await render('flip_h,f_png');
    expect(near(await pixel(out.body, 10, 10), BLUE)).toBe(true);
    expect(near(await pixel(out.body, 390, 10), RED)).toBe(true);
  });

  it('crops to a normalized region', async () => {
    const out = await render('c_0:0:0.5:1,f_png');
    expect([out.width, out.height]).toEqual([200, 300]);
    expect(near(await pixel(out.body, 100, 100), RED)).toBe(true);
  });
});

describe('formats (§8.3.3)', () => {
  const magic = (body: Buffer) => body.subarray(0, 16).toString('latin1');

  it('encodes the format of the request', async () => {
    const jpeg = await render('w_100,f_jpeg');
    expect(jpeg.body[0]).toBe(0xff);
    expect(jpeg.contentType).toBe('image/jpeg');
    expect(magic((await render('w_100,f_webp')).body)).toMatch(/^RIFF.{4}WEBP/s);
    expect(magic((await render('w_100,f_avif')).body)).toContain('ftypavif');
    expect(magic((await render('w_100,f_png')).body)).toContain('PNG');
  });

  it('follows the negotiated bucket for f_auto and the default', async () => {
    const auto = await render('w_100,f_auto', { bucket: 'webp' });
    expect(auto.format).toBe('webp');
    const unset = await render('w_100', { bucket: 'avif' });
    expect(unset.format).toBe('avif');
    const original = await render('w_100,f_original', { bucket: 'webp' });
    expect(original.format).toBe('png');
  });

  it('keeps the original format when auto format is off', async () => {
    const out = await render('w_100', {
      bucket: 'avif',
      settings: { ...SETTINGS, autoFormat: false },
    });
    expect(out.format).toBe('png');
  });

  it('orders the automatic quality modes', async () => {
    const noisy = await sharp({
      create: {
        width: 600,
        height: 400,
        channels: 3,
        background: BLUE,
        noise: { type: 'gaussian', mean: 128, sigma: 40 },
      },
    })
      .png()
      .toBuffer();
    const [low, auto, high] = await Promise.all(
      (['auto_low', 'auto', 'auto_high'] as const).map((q) =>
        render(`w_600,f_jpeg,q_${q}`, {}, noisy),
      ),
    );
    expect(low?.body.length).toBeLessThan(auto?.body.length ?? 0);
    expect(auto?.body.length).toBeLessThan(high?.body.length ?? 0);
  });

  it('honours an explicit quality', async () => {
    const low = await render('w_400,f_jpeg,q_20');
    const high = await render('w_400,f_jpeg,q_95');
    expect(low.body.length).toBeLessThan(high.body.length);
  });
});

describe('animation', () => {
  it('keeps the frames of an animated source unless `anim_false`', async () => {
    const frame = (color: typeof RED) =>
      sharp({ create: { width: 40, height: 30, channels: 3, background: color } })
        .png()
        .toBuffer();
    const animated = await sharp(
      [await frame(RED), await frame(BLUE), await frame({ r: 0, g: 255, b: 0 })],
      { join: { animated: true } },
    )
      .gif({ delay: [100, 100, 100], loop: 0 })
      .toBuffer();
    const kept = await render('w_20,f_webp', {}, animated);
    expect(kept.frames).toBe(3);
    expect(kept.format).toBe('webp');
    expect(kept.width).toBe(20);
    const still = await render('w_20,f_webp,anim_false', {}, animated);
    expect(still.frames).toBe(1);
  });
});
