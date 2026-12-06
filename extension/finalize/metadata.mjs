import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {extname, basename} from 'node:path';

const pacific = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  year: 'numeric', month: '2-digit', day: '2-digit',
});

export function pacificTimestamp(date, time) {
  const local = new Date(date + 'T' + time + ':00Z');
  if (!Number.isFinite(+local) || local.toISOString().slice(0, 16) !== date + 'T' + time) {
    throw new Error('Invalid feed date or time.');
  }
  const matches = ['-07:00', '-08:00'].filter(offset => {
    const candidate = new Date(date + 'T' + time + ':00' + offset);
    const parts = Object.fromEntries(pacific.formatToParts(candidate).map(part => [part.type, part.value]));
    return [parts.year, parts.month, parts.day].join('-') === date &&
      [parts.hour, parts.minute].join(':') === time;
  });
  if (matches.length !== 1) throw new Error('Feed time is ambiguous or invalid during a daylight-saving change.');
  return {clock: date.replaceAll('-', ':') + ' ' + time + ':00', offset: matches[0]};
}

export function metadataFor(item) {
  const {clock, offset} = pacificTimestamp(item.date, item.time);
  const tagged = clock + offset;
  const extension = extname(item.filename).toLowerCase();
  const fields = {'XMP-exif:DateTimeOriginal': tagged};
  if (extension === '.mp4') {
    const utc = new Date(item.date + 'T' + item.time + ':00' + offset).toISOString();
    fields['QuickTime:CreateDate'] = utc.slice(0, 10).replaceAll('-', ':') + ' ' + utc.slice(11, 19);
    fields['Keys:CreationDate'] = tagged;
    if (item.caption) fields['Keys:Description'] = item.caption;
  } else if (extension !== '.gif') {
    fields['EXIF:DateTimeOriginal'] = clock;
    fields['EXIF:OffsetTimeOriginal'] = offset;
    if (extension === '.jpg' && item.caption && Buffer.byteLength(item.caption) <= 2000) {
      fields['IPTC:CodedCharacterSet'] = 'UTF8';
      fields['IPTC:Caption-Abstract'] = item.caption;
    }
  }
  if (item.caption) fields['XMP-dc:Description'] = item.caption;
  return {SourceFile: item.filename, ...fields};
}

export function nativeRun(executable, args, cwd) {
  return execFileSync(executable, args, {cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']});
}

export async function applyMetadata(directory, rows, exiftool, run = nativeRun) {
  const tagRows = rows.map(metadataFor);
  const filenames = tagRows.map(row => row.SourceFile);
  await writeFile(directory + '/brightwheel-tags.json', JSON.stringify(tagRows), 'utf8');
  await writeFile(directory + '/brightwheel-files.args', filenames.join('\n') + '\n', 'utf8');
  const fileArgs = ['-@', 'brightwheel-files.args'];
  // Supply the movie header's UTC clock explicitly. The Keys date carries
  // its own Pacific offset, independent of the computer's current time zone.
  const timeArgs = ['-api', 'QuickTimeUTC=0'];
  const comparable = value => String(value ?? '').replaceAll('\r\n', '\n');
  let verified;
  try {
    run(exiftool, [...timeArgs, '-overwrite_original', '-json=brightwheel-tags.json', ...fileArgs], directory);
    verified = JSON.parse(run(exiftool, [...timeArgs, '-j', '-G1', '-EXIF:DateTimeOriginal',
      '-EXIF:OffsetTimeOriginal', '-XMP-exif:DateTimeOriginal', '-XMP-dc:Description',
      '-QuickTime:CreateDate', '-Keys:CreationDate', '-Keys:Description', '-IPTC:Caption-Abstract', ...fileArgs], directory));
  } catch {
    throw new Error('ExifTool could not write or read the complete metadata batch. Check that ExifTool is installed and the media files are readable.');
  }
  const byName = new Map(verified.map(record => [basename(record.SourceFile), record]));
  for (const row of tagRows) {
    const actual = byName.get(row.SourceFile);
    const fields = [
      ['XMP-exif:DateTimeOriginal', 'XMP-exif:DateTimeOriginal'],
      ['XMP-dc:Description', 'XMP-dc:Description'],
      ['EXIF:DateTimeOriginal', 'ExifIFD:DateTimeOriginal'],
      ['EXIF:OffsetTimeOriginal', 'ExifIFD:OffsetTimeOriginal'],
      ['QuickTime:CreateDate', 'QuickTime:CreateDate'],
      ['Keys:CreationDate', 'Keys:CreationDate'],
      ['Keys:Description', 'Keys:Description'],
      ['IPTC:Caption-Abstract', 'IPTC:Caption-Abstract'],
    ];
    if (!actual || fields.some(([tag, output]) => tag in row && comparable(row[tag]) !== comparable(actual[output]))) {
      throw new Error('Metadata did not verify for ' + row.SourceFile + '. No new files were published.');
    }
  }
}
