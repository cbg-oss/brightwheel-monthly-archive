import {archiveRange, dateInRange} from './month.mjs';
import {httpError, MediaError, storageError} from './media-errors.mjs';

const indexName = 'archive-index.json';
const maxBytes = 25 * 1024 * 1024;

export function mediaKey(post, url) {
  const path = new URL(url).pathname;
  return JSON.stringify(post.activityId ? [post.activityId, path] : [post.date, post.time, path]);
}

export async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

const imageLinkLine = '5dfa64ff40b5355ff24af244d3f28d8177a899936f0005d3b62ca780a772f97f';
const captionEncoder = new TextEncoder();

export async function cleanCaption(caption) {
  if (typeof caption !== 'string') return '';
  const lines = caption.split(/\r?\n/);
  const keep = await Promise.all(lines.map(async line =>
    line.length !== 34 || await sha256(captionEncoder.encode(line)) !== imageLinkLine));
  return keep.every(Boolean) ? caption : lines.filter((_, index) => keep[index]).join('\n');
}

export function extensionFor(bytes) {
  const text = (start, end) => new TextDecoder().decode(bytes.slice(start, end));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x89 && text(1, 8) === 'PNG\r\n\x1a\n') return 'png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return 'gif';
  if (text(4, 8) === 'ftyp') {
    if (['avif', 'avis'].includes(text(8, 12))) return 'avif';
    if (['heic', 'heix', 'hevc'].includes(text(8, 12))) return 'heic';
  }
  return null;
}

export async function downloadPhoto(link) {
  const url = new URL(link);
  if (url.origin !== 'https://cdn.mybrightwheel.com' || url.username || url.password) {
    throw new MediaError('Photo points outside the Brightwheel CDN');
  }
  let bytes;
  try {
    const response = await fetch(url, {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw httpError('Photo', response.status);
    if (Number(response.headers.get('content-length')) > maxBytes) throw new MediaError('Photo exceeds the local size limit');
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError('Photo connection failed or timed out', 'transient');
  }
  if (!bytes.length || bytes.length > maxBytes) throw new MediaError('Photo was empty or too large');
  const extension = extensionFor(bytes);
  if (!extension) throw new MediaError('Unrecognized photo format');
  return {bytes, extension, digest: await sha256(bytes)};
}

export function captionsCsv(records) {
  const quote = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const rows = [['filename', 'feed_date', 'feed_time', 'caption']];
  for (const record of records.filter(record => !record.pending).sort((a, b) => a.filename.localeCompare(b.filename))) {
    rows.push([record.filename, record.date, record.time, record.caption]);
  }
  return '\ufeff' + rows.map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

async function getFile(directory, name) {
  try {
    return await (await directory.getFileHandle(name)).getFile();
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
}

async function writeFile(directory, name, data) {
  const handle = await directory.getFileHandle(name, {create: true});
  const writer = await handle.createWritable();
  try {
    await writer.write(data);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validFilename = /^(\d{4}-\d{2}-\d{2})_(?:[01]\d|2[0-3])-[0-5]\d(?:-\d+)?\.(?:jpg|png|webp|gif|avif|heic|mp4|ts)$/;

export async function openArchive(parentDirectory, month) {
  const range = archiveRange(month);
  if (!range) throw new Error('Invalid archive month');
  const directory = await parentDirectory.getDirectoryHandle(month, {create: true});
  if (await getFile(directory, 'finalized-index.json')) throw new Error('Choose the Chrome staging folder.');
  const existing = await getFile(directory, indexName);
  const index = existing ? JSON.parse(await existing.text()) : {version: 2, media: {}};
  const media = index?.version === 1 ? index.photos : index?.version === 2 ? index.media : null;
  if (!media || typeof media !== 'object' || Array.isArray(media) ||
      Object.values(media).some(record => !dateInRange(validFilename.exec(record?.filename)?.[1], range))) {
    throw new Error('Invalid archive index');
  }
  return {directory, range, media};
}

async function checkpoint(archive) {
  await writeFile(archive.directory, indexName, JSON.stringify({version: 2, media: archive.media}, null, 2));
}

async function updateRecord(archive, id, entry) {
  const previous = archive.media[id];
  archive.media[id] = entry;
  try {
    await checkpoint(archive);
  } catch (error) {
    if (previous) archive.media[id] = previous;
    else delete archive.media[id];
    throw storageError('Could not update the archive index', error);
  }
}

export async function storeMedia(archive, item, fetchMedia = downloadPhoto) {
  const {date, time} = item;
  if (!dateInRange(date, archive.range) || !validTime.test(time ?? '')) {
    throw new MediaError('Media date or time is outside the archive scope');
  }
  const caption = await cleanCaption(item.caption);
  const id = await sha256(new TextEncoder().encode(mediaKey(item, item.url)));
  const previous = archive.media[id];
  let file;
  let matches;
  try {
    file = previous && await getFile(archive.directory, previous.filename);
    matches = file && file.size === previous.size && await sha256(await file.arrayBuffer()) === previous.digest;
  } catch (error) {
    throw storageError('Could not verify the existing file', error);
  }
  if (matches) {
    if (previous.caption !== caption || previous.pending) {
      await updateRecord(archive, id, {...previous, date, time, caption, pending: false});
    }
    return 'existing';
  }

  const {bytes, extension, digest} = await fetchMedia(item.url);
  const base = date + '_' + time.replace(':', '-');
  const reserved = new Set(Object.values(archive.media).map(record => record.filename));
  let filename;
  if (previous && (!file || (previous.pending && file.size === 0)) && previous.filename.endsWith('.' + extension)) {
    filename = previous.filename;
  } else {
    let number = 1;
    do {
      const suffix = number > 1 ? '-' + String(number).padStart(2, '0') : '';
      filename = base + suffix + '.' + extension;
      number += 1;
    } while (reserved.has(filename) || await getFile(archive.directory, filename));
  }
  const pending = {filename, date, time, caption, digest, size: bytes.length, pending: true};
  await updateRecord(archive, id, pending);
  try {
    await writeFile(archive.directory, filename, bytes);
  } catch (error) {
    throw storageError('Chrome could not write the media file', error);
  }
  await updateRecord(archive, id, {...pending, pending: false});
  return 'saved';
}

export async function writeCaptions(archive) {
  try {
    await writeFile(archive.directory, 'captions.csv', captionsCsv(Object.values(archive.media)));
  } catch (error) {
    throw storageError('Could not write captions.csv', error);
  }
}
