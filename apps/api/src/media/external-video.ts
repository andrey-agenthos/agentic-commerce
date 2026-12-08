/**
 * F09.8 §8.1.6 / §8.6.6: recognising YouTube, Vimeo and Wistia links, their privacy-enhanced
 * embed URLs and their oEmbed endpoints.
 */

export type ExternalProvider = 'youtube' | 'vimeo' | 'wistia';
export type ExternalVideo = { provider: ExternalProvider; id: string; hash?: string };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function host(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\.|^m\./, '');
}

/** The provider and video id of a link, or null when it is not an external video link. */
export function parseExternalVideo(input: string): ExternalVideo | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const name = host(url);
  const parts = url.pathname.split('/').filter((part) => part !== '');
  if (name === 'youtube.com' || name === 'youtube-nocookie.com' || name === 'youtu.be') {
    let id: string | undefined;
    if (name === 'youtu.be') id = parts[0];
    else if (parts[0] === 'watch') id = url.searchParams.get('v') ?? undefined;
    else if (parts[0] === 'shorts' || parts[0] === 'embed') id = parts[1];
    return id !== undefined && YOUTUBE_ID.test(id) ? { provider: 'youtube', id } : null;
  }
  if (name === 'vimeo.com' && parts[0] !== undefined && /^\d+$/.test(parts[0])) {
    const hash = parts[1] !== undefined && /^[0-9a-f]+$/i.test(parts[1]) ? parts[1] : undefined;
    return { provider: 'vimeo', id: parts[0], ...(hash ? { hash } : {}) };
  }
  if (name === 'player.vimeo.com' && parts[0] === 'video' && /^\d+$/.test(parts[1] ?? '')) {
    const hash = url.searchParams.get('h') ?? undefined;
    return { provider: 'vimeo', id: parts[1] ?? '', ...(hash ? { hash } : {}) };
  }
  if (name.endsWith('wistia.com') && parts[0] === 'medias' && parts[1]) {
    return /^[a-z0-9]+$/i.test(parts[1]) ? { provider: 'wistia', id: parts[1] } : null;
  }
  if (name === 'fast.wistia.net' && parts[0] === 'embed' && parts[1] === 'iframe' && parts[2]) {
    return /^[a-z0-9]+$/i.test(parts[2]) ? { provider: 'wistia', id: parts[2] } : null;
  }
  return null;
}

/** The privacy-enhanced player URL (§8.6.6). */
export function embedUrl(video: ExternalVideo): string {
  switch (video.provider) {
    case 'youtube':
      return `https://www.youtube-nocookie.com/embed/${video.id}`;
    case 'vimeo':
      return `https://player.vimeo.com/video/${video.id}?dnt=1${video.hash ? `&h=${video.hash}` : ''}`;
    case 'wistia':
      return `https://fast.wistia.net/embed/iframe/${video.id}`;
  }
}

/** The canonical watch URL, as sent to oEmbed. */
export function canonicalUrl(video: ExternalVideo): string {
  switch (video.provider) {
    case 'youtube':
      return `https://www.youtube.com/watch?v=${video.id}`;
    case 'vimeo':
      return `https://vimeo.com/${video.id}${video.hash ? `/${video.hash}` : ''}`;
    case 'wistia':
      return `https://fast.wistia.com/medias/${video.id}`;
  }
}

export function oembedUrl(video: ExternalVideo): string {
  const url = encodeURIComponent(canonicalUrl(video));
  switch (video.provider) {
    case 'youtube':
      return `https://www.youtube.com/oembed?url=${url}&format=json`;
    case 'vimeo':
      return `https://vimeo.com/api/oembed.json?url=${url}`;
    case 'wistia':
      return `https://fast.wistia.com/oembed?url=${url}`;
  }
}

/** Poster candidates, best first (YouTube: maxresdefault, then hqdefault). */
export function posterUrls(video: ExternalVideo, oembedThumbnail: string | null): string[] {
  if (video.provider === 'youtube') {
    return [
      `https://i.ytimg.com/vi/${video.id}/maxresdefault.jpg`,
      `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`,
    ];
  }
  return oembedThumbnail ? [oembedThumbnail] : [];
}
