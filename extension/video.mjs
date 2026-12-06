import {sha256} from './archive.mjs';
import {httpError, MediaError} from './media-errors.mjs';

const cdn = 'https://cdn.mybrightwheel.com';
const maximumBytes = 256 * 1024 * 1024;
const signingFields = ['Policy', 'Signature', 'Key-Pair-Id'];

export class VideoDownloadError extends MediaError {}

function cdnURL(link, base) {
  const url = new URL(link, base);
  if (url.origin !== cdn || url.username || url.password) {
    throw new VideoDownloadError('Video points outside the Brightwheel CDN');
  }
  return url;
}

function clipURL(link, parent, root) {
  const url = cdnURL(link, parent);
  if (!url.pathname.startsWith(new URL('.', root).pathname) || /%2f|%5c|%2e/i.test(url.pathname)) {
    throw new VideoDownloadError('Playlist points outside its clip folder');
  }
  // Brightwheel supplies a clip-wide signed prefix on the source URL. Keep
  // a child URL's own signature when present, and let the CDN validate it.
  if (!signingFields.some(key => url.searchParams.has(key))) {
    for (const signatureSource of [parent, root]) {
      const fields = signingFields.map(key => [key, signatureSource.searchParams.get(key + '-PREFIX')]);
      if (!fields.every(([, value]) => value)) continue;
      for (const [key, value] of fields) url.searchParams.set(key, value);
      break;
    }
  }
  return url;
}

function attributes(value) {
  const pairs = /(?:^|,)\s*([\w-]+)=("[^"]*"|[^,]*)/g;
  return Object.fromEntries([...value.matchAll(pairs)].map(([, key, field]) =>
    [key, field.replace(/^"|"$/g, '')]));
}

function parsePlaylist(text) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new VideoDownloadError('CDN did not return a video playlist');
  if (lines.some(line => /^#EXT-X-(?:SESSION-KEY|KEY):/.test(line) && !/^#EXT-X-KEY:METHOD=NONE(?:,|$)/.test(line))) {
    throw new VideoDownloadError('Encrypted stream needs review');
  }

  const variants = [];
  const externalAudio = new Set();
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const fields = attributes(line.slice('#EXT-X-MEDIA:'.length));
      if (fields.TYPE === 'AUDIO' && fields.URI) externalAudio.add(fields['GROUP-ID']);
    }
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const fields = attributes(line.slice('#EXT-X-STREAM-INF:'.length));
    const uri = lines[index + 1];
    if (uri && !uri.startsWith('#')) variants.push({uri, bandwidth: Number(fields.BANDWIDTH) || 0, audio: fields.AUDIO});
  }
  if (variants.length) {
    const candidate = variants.filter(variant => !externalAudio.has(variant.audio))
      .sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (!candidate) throw new VideoDownloadError('Video uses separate audio and video playlists');
    return {variant: candidate.uri};
  }

  if (!lines.includes('#EXT-X-ENDLIST')) throw new VideoDownloadError('Video playlist is incomplete');
  if (lines.some(line => /^#EXT-X-(?:BYTERANGE:|DISCONTINUITY$|GAP$|SKIP:|PART:)/.test(line))) {
    throw new VideoDownloadError('Unsupported video segment layout');
  }
  let initialization;
  let awaitingSegment = false;
  const segments = [];
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const map = attributes(line.slice('#EXT-X-MAP:'.length));
      if (!map.URI || map.BYTERANGE || (initialization && initialization !== map.URI) || (segments.length && !initialization)) {
        throw new VideoDownloadError('Unsupported video initialization layout');
      }
      initialization = map.URI;
    } else if (line.startsWith('#EXTINF:')) {
      if (awaitingSegment) throw new VideoDownloadError('Video playlist is missing a segment');
      awaitingSegment = true;
    } else if (!line.startsWith('#')) {
      if (!awaitingSegment) throw new VideoDownloadError('Unexpected video playlist entry');
      segments.push(line);
      awaitingSegment = false;
    }
  }
  if (awaitingSegment || !segments.length || segments.length > 1500) {
    throw new VideoDownloadError('Video playlist is missing segments or is too long');
  }
  return {initialization, segments};
}

async function request(url, limit, fetcher) {
  let response;
  try {
    response = await fetcher(url, {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.timeout(45000),
    });
  } catch {
    throw new VideoDownloadError('Video connection failed or timed out', 'transient');
  }
  if (!response.ok) throw httpError('Video', response.status);
  if (Number(response.headers.get('content-length')) > limit) throw new VideoDownloadError('Video exceeds the local size limit');
  let bytes;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new VideoDownloadError('Video connection failed or timed out', 'transient');
  }
  if (!bytes.length || bytes.length > limit) throw new VideoDownloadError('Video response was empty or too large');
  return bytes;
}

function hasBox(bytes, box) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index + 8 <= bytes.length;) {
    const size = view.getUint32(index);
    if (size < 8 || size > bytes.length - index) return false;
    if (String.fromCharCode(...bytes.subarray(index + 4, index + 8)) === box) return true;
    index += size;
  }
  return false;
}

function isTransportStream(bytes) {
  if (bytes.length < 188 || bytes.length % 188 !== 0) return false;
  for (let index = 0; index < bytes.length; index += 188) {
    if (bytes[index] !== 0x47) return false;
  }
  return true;
}

export async function downloadVideo(link, fetcher = fetch) {
  const root = cdnURL(link);
  if (/\.mp4$/i.test(root.pathname)) {
    const bytes = await request(root, maximumBytes, fetcher);
    if (!hasBox(bytes, 'ftyp') || !hasBox(bytes, 'moov')) throw new VideoDownloadError('Unrecognized MP4 video');
    return {bytes, extension: 'mp4', digest: await sha256(bytes)};
  }
  if (!/\.m3u8$/i.test(root.pathname)) throw new VideoDownloadError('Unrecognized video link');

  let playlistURL = root;
  let playlist;
  for (let depth = 0; depth < 4; depth++) {
    const bytes = await request(playlistURL, 1024 * 1024, fetcher);
    playlist = parsePlaylist(new TextDecoder().decode(bytes));
    if (playlist.segments) break;
    playlistURL = clipURL(playlist.variant, playlistURL, root);
  }
  if (!playlist.segments) throw new VideoDownloadError('Video playlists are nested too deeply');

  const parts = [];
  const extension = playlist.initialization ? 'mp4' : 'ts';
  let total = 0;
  if (playlist.initialization) {
    const initialization = await request(clipURL(playlist.initialization, playlistURL, root), maximumBytes, fetcher);
    if (!hasBox(initialization, 'ftyp') || !hasBox(initialization, 'moov')) {
      throw new VideoDownloadError('Unrecognized video initialization');
    }
    parts.push(initialization);
    total += initialization.length;
  }
  for (const segment of playlist.segments) {
    const bytes = await request(clipURL(segment, playlistURL, root), maximumBytes - total, fetcher);
    const valid = extension === 'ts' ? isTransportStream(bytes) : hasBox(bytes, 'moof') && hasBox(bytes, 'mdat');
    if (!valid) throw new VideoDownloadError('Unrecognized video segment');
    parts.push(bytes);
    total += bytes.length;
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return {bytes, extension, digest: await sha256(bytes)};
}
