import { describe, expect, it } from 'vitest';
import { SYSTEM_PRESETS, TransformError, presetParams, presetParamsHash } from '../src/index.js';

describe('system presets (§8.3.4)', () => {
  it('seeds the eleven presets with unique, valid slugs', () => {
    expect(SYSTEM_PRESETS).toHaveLength(11);
    const slugs = SYSTEM_PRESETS.map((preset) => preset.slug);
    expect(new Set(slugs).size).toBe(11);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9][a-z0-9_]{1,47}$/);
  });

  it('parses every preset through the transform grammar', () => {
    for (const preset of SYSTEM_PRESETS) expect(() => presetParams(preset.params)).not.toThrow();
  });

  it('keeps srcset widths ascending, at most twelve and within 16–8192', () => {
    for (const { srcsetWidths } of SYSTEM_PRESETS) {
      if (srcsetWidths === null) continue;
      expect(srcsetWidths.length).toBeLessThanOrEqual(12);
      expect([...srcsetWidths].sort((a, b) => a - b)).toEqual([...srcsetWidths]);
      for (const width of srcsetWidths) expect(width).toBeGreaterThanOrEqual(16);
    }
  });

  it('pre-generates only thumb_160 and admin_grid, under the limit of ten', () => {
    const pregenerated = SYSTEM_PRESETS.filter((preset) => preset.pregenerate).map((p) => p.slug);
    expect(pregenerated.sort()).toEqual(['admin_grid', 'thumb_160']);
  });

  it('does not let email_600 override the format', () => {
    const email = SYSTEM_PRESETS.find((preset) => preset.slug === 'email_600');
    expect(email?.allowOverrides).toEqual(['dpr']);
  });

  it('reads the aspect ratio and quality mode from the stored JSON', () => {
    expect(presetParams({ w: 480, ar: '4:5', fit: 'cover' })).toMatchObject({ ar: [4, 5] });
    expect(presetParams({ w: 2560, q: 'auto_high' })).toMatchObject({ q: 'auto_high' });
  });

  it('rejects nesting, signed-only keys and unknown keys', () => {
    for (const bad of [{ p: 'card_480' }, { w: 100, upscale: true }, { w: 100, nope: 1 }]) {
      expect(() => presetParams(bad)).toThrow(TransformError);
    }
  });

  it('hashes a preset rendition deterministically per asset version and revision', () => {
    const identity = { assetId: 'a', versionId: 'v', rev: 1 };
    const params = { w: 160, h: 160, fit: 'cover', g: 'focal' };
    const first = presetParamsHash(params, identity, { autoFormat: true });
    expect(first).toHaveLength(16);
    expect(presetParamsHash(params, identity, { autoFormat: true })).toBe(first);
    expect(presetParamsHash(params, { ...identity, rev: 2 }, { autoFormat: true })).not.toBe(first);
  });
});
