export type DominantColor = { hex: string; ratio: number };

type Lab = [number, number, number];

function srgbToLinear(value: number): number {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function toLab(r: number, g: number, b: number): Lab {
  const [lr, lg, lb] = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)] as const;
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

const hex = (value: number) =>
  Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, '0');

/**
 * §8.2.1: k-means (k=5, Lab, 10 iterations) over RGBA pixels, fully transparent ones ignored.
 * Seeding is deterministic (evenly spaced by lightness), so the same image gives the same palette.
 * Clusters under 3 % are dropped; the result is sorted by share.
 */
export function dominantColors(rgba: Uint8Array, k = 5, iterations = 10): DominantColor[] {
  const labs: Lab[] = [];
  const rgbs: [number, number, number][] = [];
  for (let at = 0; at + 3 < rgba.length; at += 4) {
    if ((rgba[at + 3] ?? 0) < 8) continue;
    const [r, g, b] = [rgba[at] ?? 0, rgba[at + 1] ?? 0, rgba[at + 2] ?? 0] as const;
    rgbs.push([r, g, b]);
    labs.push(toLab(r, g, b));
  }
  if (labs.length === 0) return [];
  const order = labs
    .map((_, index) => index)
    .sort((a, b) => (labs[a]?.[0] ?? 0) - (labs[b]?.[0] ?? 0));
  const centroids: Lab[] = Array.from({ length: Math.min(k, labs.length) }, (_, index) => {
    const pick = order[Math.floor(((index + 0.5) * order.length) / Math.min(k, labs.length))] ?? 0;
    return [...(labs[pick] as Lab)] as Lab;
  });
  const assignment = new Int32Array(labs.length);
  for (let round = 0; round < iterations; round += 1) {
    labs.forEach((lab, index) => {
      let best = 0;
      let bestDistance = Infinity;
      centroids.forEach((centroid, c) => {
        const distance =
          (lab[0] - centroid[0]) ** 2 + (lab[1] - centroid[1]) ** 2 + (lab[2] - centroid[2]) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = c;
        }
      });
      assignment[index] = best;
    });
    const sums = centroids.map(() => [0, 0, 0, 0]);
    labs.forEach((lab, index) => {
      const sum = sums[assignment[index] as number] as number[];
      sum[0] = (sum[0] ?? 0) + lab[0];
      sum[1] = (sum[1] ?? 0) + lab[1];
      sum[2] = (sum[2] ?? 0) + lab[2];
      sum[3] = (sum[3] ?? 0) + 1;
    });
    sums.forEach((sum, c) => {
      if ((sum[3] ?? 0) > 0)
        centroids[c] = [
          (sum[0] ?? 0) / (sum[3] ?? 1),
          (sum[1] ?? 0) / (sum[3] ?? 1),
          (sum[2] ?? 0) / (sum[3] ?? 1),
        ];
    });
  }
  const totals = centroids.map(() => ({ r: 0, g: 0, b: 0, n: 0 }));
  rgbs.forEach((rgb, index) => {
    const total = totals[assignment[index] as number] as {
      r: number;
      g: number;
      b: number;
      n: number;
    };
    total.r += rgb[0];
    total.g += rgb[1];
    total.b += rgb[2];
    total.n += 1;
  });
  return totals
    .filter((total) => total.n / labs.length >= 0.03)
    .map((total) => ({
      hex: `#${hex(total.r / total.n)}${hex(total.g / total.n)}${hex(total.b / total.n)}`,
      ratio: Math.round((total.n / labs.length) * 1000) / 1000,
    }))
    .sort((a, b) => b.ratio - a.ratio);
}
