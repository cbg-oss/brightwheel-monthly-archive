import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {access, mkdir, mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

await mkdir(join(process.cwd(), '.test-work'), {recursive: true});
import {finalizeMonth, inspectMonth} from '../extension/finalize/month.mjs';
import {metadataFor, pacificTimestamp} from '../extension/finalize/metadata.mjs';

const workspace = await mkdtemp(join(process.cwd(), '.test-work', 'brightwheel-finalizer-test-'));
const staging = join(workspace, 'staging', '2025-05');
const destination = join(workspace, 'finished');
const monthTarget = join(destination, '2025-05');
const index = join(staging, 'archive-index.json');
await mkdir(staging, {recursive: true});
const files = {};
const content = 'fixture only';
const digest = createHash('sha256').update(content).digest('hex');
const firstName = '2025-05-29_14-48.jpg';
const mp4Name = '2025-05-29_14-48.mp4';
const tsName = '2025-05-29_14-48-02.ts';
const originalCaption = '= Caption, "quotes", and line breaks\nRésumé.';

async function raw(name, caption) {
  await writeFile(join(staging, name), content);
  files[name] = {filename: name, date: '2025-05-29', time: '14:48', caption, digest, pending: false};
  await writeFile(index, JSON.stringify({version: 2, media: files}));
}

const commands = [];
function simulate(executable, args, cwd) {
  commands.push({executable, args});
  if (args.includes('-ver') || args.includes('-version')) return '13.64';
  if (executable === 'ffmpeg') {
    assert.ok(args.includes('copy'));
    writeFileSync(args.at(-1), 'synthetic MP4');
    return '';
  }
  const rows = JSON.parse(readFileSync(join(cwd, 'brightwheel-tags.json'), 'utf8'));
  if (args.includes('-overwrite_original')) {
    for (const row of rows) appendFileSync(join(cwd, row.SourceFile), JSON.stringify(row));
    return '';
  }
  return JSON.stringify(rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key.replace(/^EXIF:/, 'ExifIFD:'), value]))));
}

assert.equal(pacificTimestamp('2025-05-29', '14:48').offset, '-07:00');
assert.equal(pacificTimestamp('2025-12-29', '14:48').offset, '-08:00');
assert.throws(() => pacificTimestamp('2025-11-02', '01:05'), /ambiguous/);
assert.throws(() => pacificTimestamp('2025-03-09', '02:05'), /invalid/);
assert.throws(() => pacificTimestamp('2025-02-29', '10:00'), /Invalid/);
assert.equal(metadataFor({filename: mp4Name, date: '2025-05-29', time: '14:48', caption: ''})['QuickTime:CreateDate'], '2025:05:29 21:48:00');

await raw(firstName, originalCaption);
const before = await readFile(index);
const doRun = async (extra = {}) => finalizeMonth({month: await inspectMonth(staging), destination, run: simulate, ...extra});
const preview = await doRun({preview: true});
assert.equal(preview.updated, 1);
assert.equal(commands.length, 0);
await assert.rejects(access(destination), {code: 'ENOENT'});
const first = await doRun();
assert.equal(first.updated, 1);
assert.deepEqual(await readFile(index), before);
assert.equal(await readFile(join(staging, firstName), 'utf8'), content);
const metadata = JSON.parse((await readFile(join(monthTarget, firstName), 'utf8')).slice(content.length));
assert.equal(metadata['EXIF:DateTimeOriginal'], '2025:05:29 14:48:00');
assert.equal(metadata['XMP-dc:Description'], originalCaption);
assert.match(await readFile(join(monthTarget, 'captions.csv'), 'utf8'), /"'= Caption, ""quotes""/);
const commandCount = commands.length;
assert.equal((await doRun()).existing, 1);
assert.equal(commands.length, commandCount);

await raw(mp4Name, 'MP4 caption');
await raw(tsName, 'TS caption');
const more = await doRun();
assert.deepEqual([more.updated, more.existing, more.remux], [2, 1, 1]);
assert.deepEqual((await readdir(monthTarget)).sort(), [firstName, mp4Name, '2025-05-29_14-48-02.mp4',
  'captions.csv', 'finalized-index.json'].sort());
assert.match(await readFile(join(monthTarget, 'captions.csv'), 'utf8'), /2025-05-29_14-48-02.mp4.*TS caption/);
assert.equal(await readFile(join(staging, tsName), 'utf8'), content);

await raw(firstName, 'Revised caption');
assert.equal((await doRun()).updated, 1);
assert.match(await readFile(join(monthTarget, 'captions.csv'), 'utf8'), /Revised caption/);
const failedDestination = join(workspace, 'failed');
await assert.rejects(doRun({destination: failedDestination, run(exe, args, dir) {
  return args.includes('-j') ? '[]' : simulate(exe, args, dir);
}}), /did not verify/);
await assert.rejects(access(join(failedDestination, '2025-05')), {code: 'ENOENT'});
assert.equal((await readdir(workspace)).some(name => name.startsWith('.brightwheel-finalize-')), false);

await appendFileSync(join(monthTarget, firstName), 'user edit');
await assert.rejects(doRun(), /was edited/);
await assert.rejects(doRun({destination: join(staging, 'nested')}), /separate/);
await writeFile(join(staging, firstName), 'corrupted');
await assert.rejects(inspectMonth(staging), /does not match/);
console.log('PASS Pacific timestamps, exact UTF-8 captions, preview, staged download protection, MP4 remux workflow, updates, and safe failure');
