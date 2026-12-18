import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SRCSET_WIDTHS,
  TransformError,
  assertAllowed,
  canonicalTransform,
  negotiateFormat,
  paramsHash,
  parseDeliveryPath,
  parseTransform,
  pickSrc,
  resolveFormat,
  resolveQuality,
  sign,
  signatureInput,
  srcsetEntries,
  transformGeometry,
  mediaOrigin,
  transformUrl,
  unsignedVerdict,
  verifySignature,
} from '../src/index.js';

const ALLOWED = [
  16, 32, 48, 64, 96, 128, 160, 240, 320, 400, 480, 560, 640, 768, 960, 1024, 1280, 1440, 1600,
  1920, 2048, 2560, 3200, 3840,
];
const geo = (src: [number, number], t: string, extra = {}) =>
  transformGeometry({ width: src[0], height: src[1] }, parseTransform(t), {
    maxOutputDimension: 4096,
    ...extra,
  });

describe('transform grammar (§8.3.1)', () => {
  it('parses in any order and canonicalizes to sorted keys with defaults', () => {
    const a = canonicalTransform(parseTransform('h_600,w_800,fit_cover'), { autoFormat: true });
    const b = canonicalTransform(parseTransform('fit_cover,w_800,h_600'), { autoFormat: true });
    expect(a).toBe(b);
    expect(a).toBe('dpr_1,f_auto,fit_cover,g_focal,h_600,q_auto,w_800');
    expect(canonicalTransform({}, { autoFormat: false })).toBe(
      'dpr_1,f_original,fit_cover,g_focal,q_auto',
    );
  });

  it('reads the crop, ratio and focal gravity forms', () => {
    expect(parseTransform('c_0.1:0.05:0.8:0.9,ar_16:9,g_x0.25y0.75')).toEqual({
      c: [0.1, 0.05, 0.8, 0.9],
      ar: [16, 9],
      g: 'x0.25y0.75',
    });
    expect(parseTransform('-')).toEqual({});
  });

  it.each([
    'w_0',
    'w_9000',
    'w_x',
    'fit_zoom',
    'dpr_5',
    'ar_0:1',
    'c_0.5:0.5:0.6:0.6',
    'w_1,w_2',
    'nope_1',
    'q_101',
    'bg_xyz',
    'w',
  ])('rejects %s as TRANSFORM_PARAM_INVALID', (segment) => {
    expect(() => parseTransform(segment)).toThrow(TransformError);
    try {
      parseTransform(segment);
    } catch (e) {
      expect((e as TransformError).code).toBe('TRANSFORM_PARAM_INVALID');
    }
  });

  it('hashes to 16 base62 characters that change with the revision', () => {
    const one = paramsHash('w_1', 'ast_1', 'asv_1', 1);
    expect(one).toMatch(/^[0-9A-Za-z]{16}$/);
    expect(paramsHash('w_1', 'ast_1', 'asv_1', 2)).not.toBe(one);
    expect(paramsHash('w_1', 'ast_1', 'asv_1', 1)).toBe(one);
  });
});

describe('geometry (§8.3.2)', () => {
  it('AC-F09-08: a focal point at (0.8, 0.2) pulls the crop window right and up', () => {
    const g = geo([4000, 3000], 'w_400,h_400,fit_cover,g_focal', { focal: { x: 0.8, y: 0.2 } });
    expect([g.width, g.height]).toEqual([400, 400]);
    expect(g.resize).toEqual({ width: 533, height: 400 });
    expect(g.crop).toEqual({ left: 133, top: 0, width: 400, height: 400 });
  });

  it('without a focal point the window is centred', () => {
    const g = geo([4000, 3000], 'w_400,h_400,fit_cover');
    expect(g.crop?.left).toBe(67);
  });

  it('AC-F09-11: never enlarges without upscale, and enlarges with it', () => {
    expect(geo([1000, 500], 'w_2000').width).toBe(1000);
    expect(geo([1000, 500], 'w_2000,upscale_true').width).toBe(2000);
  });

  it('shrinks a cover window proportionally, keeping the requested aspect', () => {
    const g = geo([1000, 1000], 'w_2000,h_1000,fit_cover');
    expect([g.width, g.height]).toEqual([1000, 500]);
  });

  it('derives the other side from ar, and applies dpr', () => {
    expect(geo([4000, 3000], 'w_480,ar_1:1,fit_cover')).toMatchObject({ width: 480, height: 480 });
    expect(geo([4000, 3000], 'w_400,dpr_2')).toMatchObject({ width: 800, height: 600 });
    expect(geo([4000, 3000], 'h_300,ar_4:3')).toMatchObject({ width: 400, height: 300 });
  });

  it('pad and contain letterbox to the canvas', () => {
    const g = geo([2000, 1000], 'w_400,h_400,fit_pad');
    expect(g).toMatchObject({ width: 400, height: 400, resize: { width: 400, height: 200 } });
    expect(g.extend).toEqual({ left: 0, top: 100 });
  });

  it('inside and outside keep the aspect, fill stretches', () => {
    expect(geo([2000, 1000], 'w_400,h_400,fit_inside')).toMatchObject({ width: 400, height: 200 });
    expect(geo([2000, 1000], 'w_400,h_400,fit_outside')).toMatchObject({ width: 800, height: 400 });
    expect(geo([2000, 1000], 'w_300,h_300,fit_fill')).toMatchObject({ width: 300, height: 300 });
  });

  it('honours an explicit pre-crop and the stored crop', () => {
    const g = geo([1000, 1000], 'c_0:0:0.5:0.5,w_100');
    expect(g.region).toEqual({ left: 0, top: 0, width: 500, height: 500 });
    expect(g.width).toBe(100);
    const stored = geo([1000, 1000], 'c_stored,w_100', { storedCrop: [0.5, 0.5, 0.5, 0.5] });
    expect(stored.region).toMatchObject({ left: 500, top: 500, width: 500 });
  });

  it('keeps the output inside max_output_dimension and the pixel budget', () => {
    expect(geo([8000, 8000], 'w_8000,upscale_true').width).toBe(4096);
    const g = transformGeometry(
      { width: 8000, height: 8000 },
      parseTransform('w_8000,upscale_true'),
      {
        maxOutputDimension: 8192,
      },
    );
    expect(g.width * g.height).toBeLessThanOrEqual(50_000_000);
  });

  it('never produces a zero-pixel side', () => {
    expect(geo([4000, 10], 'w_16').height).toBe(1);
  });
});

describe('format negotiation (§8.3.3)', () => {
  const still = { isAnimated: false, hasAlpha: false };
  it('AC-F09-09: avif, then webp, then jpeg (png with alpha)', () => {
    expect(negotiateFormat('image/avif,image/webp,*/*', still)).toBe('avif');
    expect(negotiateFormat('image/webp', still)).toBe('webp');
    expect(negotiateFormat('*/*', still)).toBe('jpeg');
    expect(negotiateFormat('*/*', { isAnimated: false, hasAlpha: true })).toBe('png');
    expect(negotiateFormat('image/avif;q=0,image/webp', still)).toBe('webp');
  });
  it('animated sources stay animated unless anim_false', () => {
    const anim = { isAnimated: true, hasAlpha: false };
    expect(negotiateFormat('image/avif,image/webp', anim)).toBe('webp');
    expect(negotiateFormat('image/avif,image/webp', anim, { avifAnimation: true })).toBe('avif');
    expect(negotiateFormat('*/*', anim)).toBe('gif');
    expect(negotiateFormat('image/webp', anim, { anim: false })).toBe('webp');
  });
  it('serves WebP for an AVIF too large to encode in time', () => {
    const src = { ...still, format: 'jpeg' as const };
    expect(resolveFormat('auto', 'avif', src, { width: 6000, height: 5000 })).toEqual({
      format: 'webp',
      fallback: 'avif-too-large',
    });
    expect(resolveFormat('original', 'avif', src, { width: 10, height: 10 }).format).toBe('jpeg');
    expect(resolveFormat('png', 'avif', src, { width: 10, height: 10 }).format).toBe('png');
  });
  it('q_auto steps down for avif, webp and dpr 2+', () => {
    expect(resolveQuality('auto', 'jpeg', 1, 80)).toBe(80);
    expect(resolveQuality('auto', 'avif', 1, 80)).toBe(60);
    expect(resolveQuality('auto', 'webp', 1, 80)).toBe(75);
    expect(resolveQuality('auto', 'jpeg', 2, 80)).toBe(70);
    expect(resolveQuality('auto', 'avif', 3, 50)).toBe(40);
    expect(resolveQuality(85, 'avif', 1, 80)).toBe(85);
    expect(resolveQuality('auto_high', 'jpeg', 1, 80)).toBe(90);
  });
});

describe('signatures (§8.5.2)', () => {
  const input = signatureInput({
    token: 'aB3dE5gH7j',
    type: 'i',
    assetId: 'ast_01',
    rev: 3,
    path: 'w_777',
  });
  it('is 22 base64url characters and verifies against the current or previous key', () => {
    const sig = sign('current', input);
    expect(sig).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(verifySignature(['current'], input, sig)).toBe(true);
    expect(verifySignature(['new', 'current'], input, sig)).toBe(true);
    expect(verifySignature(['other'], input, sig)).toBe(false);
    expect(verifySignature(['current'], `${input}x`, sig)).toBe(false);
    expect(verifySignature(['current'], input, undefined)).toBe(false);
    expect(verifySignature(['current'], input, 'short')).toBe(false);
  });
  it('private URLs sign expiry, key id and the attachment flag', () => {
    expect(
      signatureInput({
        token: 'aB3dE5gH7j',
        type: 'x',
        assetId: 'ast_01',
        rev: 1,
        path: 'w_1',
        private: { exp: 9, kid: 'k1', dl: true },
      }),
    ).toBe('/aB3dE5gH7j/x/ast_01/r1/w_1?exp=9&kid=k1&dl=1');
  });
});

describe('paths (§8.5.1)', () => {
  it('serves a bare media host over HTTPS and keeps a local origin as given', () => {
    expect(mediaOrigin('media.eu.example.com')).toBe('https://media.eu.example.com');
    expect(mediaOrigin('http://localhost:4000/')).toBe('http://localhost:4000');
    expect(
      transformUrl({
        host: 'http://localhost:4000',
        token: 't0k',
        assetId: 'ast_1',
        rev: 1,
        transform: '-',
        filename: 'a',
        extension: 'jpg',
      }),
    ).toBe('http://localhost:4000/t0k/i/ast_1/r1/-/a.jpg');
  });

  it('builds and parses a transform URL', () => {
    const url = transformUrl({
      host: 'media.eu.example.com',
      token: 'aB3dE5gH7j',
      assetId: 'ast_01HX',
      rev: 2,
      transform: 'p_card_480,dpr_2',
      filename: 'red-shoe',
      extension: 'webp',
      signature: 'abc',
    });
    expect(url).toBe(
      'https://media.eu.example.com/aB3dE5gH7j/i/ast_01HX/r2/p_card_480,dpr_2/red-shoe.webp?s=abc',
    );
    expect(parseDeliveryPath(new URL(url).pathname)).toEqual({
      token: 'aB3dE5gH7j',
      type: 'i',
      assetId: 'ast_01HX',
      rev: 2,
      rest: 'p_card_480,dpr_2',
      filename: 'red-shoe',
      extension: 'webp',
    });
  });
  it('parses originals and renditions, and refuses anything else', () => {
    expect(parseDeliveryPath('/aB3dE5gH7j/o/ast_01HX/r1/red-shoe.jpg')).toMatchObject({
      type: 'o',
      rest: 'red-shoe.jpg',
      filename: 'red-shoe',
      extension: 'jpg',
    });
    expect(parseDeliveryPath('/aB3dE5gH7j/v/ast_01HX/r1/hls/master.m3u8')).toMatchObject({
      type: 'v',
      rest: 'hls/master.m3u8',
    });
    expect(parseDeliveryPath('/short/i/ast_1/r1/-/a.jpg')).toBeNull();
    expect(parseDeliveryPath('/aB3dE5gH7j/i/ast_01HX/r1/nofilename')).toBeNull();
  });
});

describe('unsigned policy (§8.5.3)', () => {
  const policy = (
    t: string,
    mode: 'off' | 'presets_unsigned' | 'required' = 'presets_unsigned',
    preset?: { allowOverrides: string[]; srcsetWidths?: number[] },
    sourceWidth?: number,
  ) => {
    const params = parseTransform(t);
    delete params.p;
    return unsignedVerdict({ mode, params, preset, allowedWidths: ALLOWED, sourceWidth }).ok;
  };
  it('AC-F09-10: w_777 needs a signature, w_768 and a preset with dpr do not', () => {
    expect(policy('w_777')).toBe(false);
    expect(policy('w_768')).toBe(true);
    expect(policy('p_card_480,dpr_2', 'presets_unsigned', { allowOverrides: ['dpr', 'f'] })).toBe(
      true,
    );
    expect(() => {
      assertAllowed({
        mode: 'presets_unsigned',
        params: { w: 777 },
        allowedWidths: ALLOWED,
        signatureValid: false,
      });
    }).toThrow(/allowed width/);
    expect(() => {
      assertAllowed({
        mode: 'presets_unsigned',
        params: { w: 777 },
        allowedWidths: ALLOWED,
        signatureValid: true,
      });
    }).not.toThrow();
  });
  it('the no-op and the listed ad-hoc keys are open; the rest are not', () => {
    expect(policy('-')).toBe(true);
    expect(policy('w_480,ar_16:9,fit_cover,g_north,f_webp,q_auto_low,dpr_1.5')).toBe(true);
    expect(policy('h_640,ar_1:1')).toBe(true);
    expect(policy('h_777')).toBe(false);
    expect(policy('w_480,ar_7:5')).toBe(false);
    expect(policy('w_480,dpr_4')).toBe(false);
    expect(policy('w_480,q_90')).toBe(false);
    expect(policy('w_480,g_x0.2y0.2')).toBe(false);
    expect(policy('w_480,blur_20')).toBe(false);
    expect(policy('w_480,bg_FFFFFF')).toBe(false);
  });
  it('a preset only lets through the overrides it lists, and its own widths', () => {
    const preset = { allowOverrides: ['dpr', 'f'], srcsetWidths: [480, 1200] };
    expect(policy('p_pdp_main,f_webp', 'presets_unsigned', preset)).toBe(true);
    expect(policy('p_pdp_main,blur_5', 'presets_unsigned', preset)).toBe(false);
    expect(policy('p_pdp_main,h_5', 'presets_unsigned', preset)).toBe(false);
    expect(policy('p_pdp_main,w_1200', 'presets_unsigned', preset)).toBe(true);
    expect(policy('p_pdp_main,w_1500', 'presets_unsigned', preset, 1500)).toBe(true);
    expect(policy('p_pdp_main,w_1300', 'presets_unsigned', preset, 1500)).toBe(false);
  });
  it('signed-only keys are refused in every mode; off allows the rest; required allows nothing', () => {
    for (const t of ['upscale_true', 'meta_keep', 't_3'])
      expect(policy(`w_480,${t}`, 'off')).toBe(false);
    expect(policy('w_777,blur_9', 'off')).toBe(true);
    expect(policy('-', 'required')).toBe(false);
  });
});

describe('srcset (§8.7)', () => {
  const base = {
    maxOutputDimension: 4096,
    allowedWidths: ALLOWED,
    signingMode: 'presets_unsigned' as const,
  };
  it('AC-F09-28: a preset on a 1500 px image gives 480…1200 and the intrinsic width', () => {
    const entries = srcsetEntries({
      ...base,
      source: { width: 1500, height: 1000 },
      presetWidths: [480, 640, 768, 960, 1200, 1600, 2048],
    });
    expect(entries.map((e) => e.width)).toEqual([480, 640, 768, 960, 1200, 1500]);
    expect(entries.map((e) => e.height)).toEqual([320, 427, 512, 640, 800, 1000]);
    expect(entries.every((e) => e.params.ar === undefined)).toBe(true);
    expect(pickSrc(entries).width).toBe(960);
  });
  it('snaps caller widths up to the allowed list and drops those past the source', () => {
    const entries = srcsetEntries({
      ...base,
      source: { width: 1000, height: 1000 },
      widths: [300, 700, 2000],
    });
    expect(entries.map((e) => e.width)).toEqual([320, 768, 1000]);
  });
  it('leaves widths as asked when every URL is signed', () => {
    const entries = srcsetEntries({
      ...base,
      signingMode: 'required',
      source: { width: 1000, height: 1000 },
      widths: [300, 700],
    });
    expect(entries.map((e) => e.width)).toEqual([300, 700, 1000]);
  });
  it('uses the default widths and an explicit ratio for the heights', () => {
    const entries = srcsetEntries({
      ...base,
      source: { width: 3000, height: 2000 },
      base: { w: 480, h: 480 },
      maxWidth: 1000,
    });
    expect(entries.map((e) => e.width)).toEqual([320, 480, 640, 768, 960, 1000]);
    expect(entries[0]).toMatchObject({ height: 320, params: { w: 320, ar: [1, 1] } });
    expect(DEFAULT_SRCSET_WIDTHS[0]).toBe(320);
  });
  it('a source smaller than every width yields just itself', () => {
    expect(
      srcsetEntries({ ...base, source: { width: 100, height: 50 } }).map((e) => e.width),
    ).toEqual([100]);
  });
});
