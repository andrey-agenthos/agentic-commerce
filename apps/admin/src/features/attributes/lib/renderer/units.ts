/**
 * The F06 §5.13.7 unit catalog on the client: factor of each unit to the base unit of its system.
 * The renderer converts an entry in another unit to the attribute's unit on blur (AC-F06-52); the
 * server does the same conversion again (§8.2), so the client value is only a preview.
 */
const FACTORS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  weight: {
    mg: 0.001,
    g: 1,
    kg: 1000,
    t: 1_000_000,
    oz: 28.349523125,
    lb: 453.59237,
    st: 6350.29318,
  },
  length: {
    mm: 1,
    cm: 10,
    dm: 100,
    m: 1000,
    km: 1_000_000,
    in: 25.4,
    ft: 304.8,
    yd: 914.4,
    mi: 1_609_344,
  },
  area: {
    mm2: 1,
    cm2: 100,
    dm2: 10_000,
    m2: 1_000_000,
    ha: 1e10,
    km2: 1e12,
    in2: 645.16,
    ft2: 92_903.04,
    yd2: 836_127.36,
    ac: 4_046_856_422.4,
    acre: 4_046_856_422.4,
  },
  volume: {
    ml: 1,
    cl: 10,
    dl: 100,
    l: 1000,
    m3: 1_000_000,
    cm3: 1,
    tsp: 4.92892159375,
    tbsp: 14.78676478125,
    fl_oz: 29.5735295625,
    cup: 236.5882365,
    pt: 473.176473,
    qt: 946.352946,
    gal: 3785.411784,
    ft3: 28_316.846592,
    in3: 16.387064,
  },
  time: {
    ms: 0.001,
    s: 1,
    min: 60,
    h: 3600,
    d: 86_400,
    day: 86_400,
    wk: 604_800,
    week: 604_800,
    mo: 2_629_746,
    month: 2_629_746,
    yr: 31_556_952,
    year: 31_556_952,
  },
  data_size: {
    b: 1,
    kb: 1000,
    mb: 1e6,
    gb: 1e9,
    tb: 1e12,
    kib: 1024,
    mib: 1_048_576,
    gib: 1_073_741_824,
    tib: 1_099_511_627_776,
  },
};

const TEMPERATURE = ['c', 'f', 'k'] as const;

/** Units an entry can be typed in for this attribute: the units of its system, or none. */
export function convertibleUnits(system: string, unit: string | null): readonly string[] {
  if (unit === null) return [];
  if (system === 'temperature') return TEMPERATURE;
  const table = FACTORS[system];
  return table && unit in table ? Object.keys(table) : [];
}

function toCelsius(value: number, unit: string): number {
  if (unit === 'f') return ((value - 32) * 5) / 9;
  if (unit === 'k') return value - 273.15;
  return value;
}

function fromCelsius(value: number, unit: string): number {
  if (unit === 'f') return (value * 9) / 5 + 32;
  if (unit === 'k') return value + 273.15;
  return value;
}

/** Rounds half up (away from zero for the magnitude) to `places` and prints without exponent. */
export function roundHalfUp(value: number, places: number): string {
  const factor = 10 ** places;
  const rounded = (Math.sign(value) * Math.round(Math.abs(value) * factor + 1e-9)) / factor;
  const text = rounded.toFixed(places);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** `value` in `from` expressed in `to`, rounded to `places`; null when the units do not convert. */
export function convertUnit(
  value: number,
  from: string,
  to: string,
  system: string,
  places: number,
): string | null {
  if (from === to) return roundHalfUp(value, places);
  if (system === 'temperature') return roundHalfUp(fromCelsius(toCelsius(value, from), to), places);
  const table = FACTORS[system];
  const a = table?.[from];
  const b = table?.[to];
  if (a === undefined || b === undefined) return null;
  return roundHalfUp((value * a) / b, places);
}
