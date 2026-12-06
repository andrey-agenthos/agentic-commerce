/** What the device list shows of a `User-Agent` (F01 §5.3 `ua_browser`, `ua_os`, `ua_device_type`). */
export type ParsedUserAgent = {
  browser: string | null;
  os: string | null;
  deviceType: 'desktop' | 'mobile' | 'tablet' | 'cli' | 'unknown';
};

function major(match: RegExpMatchArray | null): string | null {
  return match?.[1]?.split('.')[0] ?? null;
}

/** A small parser for the browsers we support: enough for "Chrome 131 on macOS", never for security decisions. */
export function parseUserAgent(userAgent: string | null): ParsedUserAgent {
  if (userAgent === null || userAgent.trim() === '') {
    return { browser: null, os: null, deviceType: 'unknown' };
  }
  const ua = userAgent;
  if (/^(curl|wget|httpie|python-requests|node|undici|axios|go-http-client)\b/i.test(ua)) {
    return { browser: ua.split(/[\s/]/)[0] ?? null, os: null, deviceType: 'cli' };
  }
  let browser: string | null = null;
  const edge = major(ua.match(/Edg(?:e|A|iOS)?\/([\d.]+)/));
  const opera = major(ua.match(/OPR\/([\d.]+)/));
  const firefox = major(ua.match(/(?:Firefox|FxiOS)\/([\d.]+)/));
  const chrome = major(ua.match(/(?:Chrome|CriOS)\/([\d.]+)/));
  const safari = major(ua.match(/Version\/([\d.]+).*Safari/));
  if (edge) browser = `Edge ${edge}`;
  else if (opera) browser = `Opera ${opera}`;
  else if (firefox) browser = `Firefox ${firefox}`;
  else if (chrome) browser = `Chrome ${chrome}`;
  else if (safari) browser = `Safari ${safari}`;

  let os: string | null = null;
  const android = ua.match(/Android ([\d.]+)/);
  const ios = ua.match(/(?:iPhone|iPad|CPU) OS ([\d_]+)/);
  const mac = ua.match(/Mac OS X ([\d_]+)/);
  if (android) os = `Android ${android[1]?.split('.')[0] ?? ''}`.trim();
  else if (ios) os = `iOS ${ios[1]?.split('_')[0] ?? ''}`.trim();
  else if (/Windows NT/.test(ua)) os = 'Windows';
  else if (mac) os = `macOS ${mac[1]?.split('_')[0] ?? ''}`.trim();
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux|X11/.test(ua)) os = 'Linux';

  let deviceType: ParsedUserAgent['deviceType'] = 'desktop';
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) deviceType = 'tablet';
  else if (/Mobi|iPhone|Android/.test(ua)) deviceType = 'mobile';
  else if (browser === null && os === null) deviceType = 'unknown';
  return { browser, os, deviceType };
}
