import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {access, mkdir, mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

await mkdir(join(process.cwd(), '.test-work'), {recursive: true});

const root = await mkdtemp(join(process.cwd(), '.test-work', 'repair-test-'));
const month = join(root, '2025-04');
const nested = join(month, '2025-04');
const script = resolve('tools/april-repair/repair.mjs');
const sha = value => createHash('sha256').update(value).digest('hex');
const ui = 'Synthetic link to full-size image';
const make = (filename, caption, pending = false) => ({
  filename, caption, pending, date: '2025-04-15', time: '11:13', size: 7, digest: sha('fixture'),
});
const photos = {
  [sha('photo')]: make('2025-04-15_11-13.jpg', 'Real caption\n' + ui),
  [sha('blank')]: make('2025-04-15_11-13-02.jpg', ui),
  [sha('pending')]: make('2025-04-15_11-13-03.jpg', ui, true),
};
const video = make('2025-04-15_11-13.ts', 'Clip caption');
await mkdir(nested, {recursive: true});
await writeFile(join(month, 'archive-index.json'), JSON.stringify({version: 2, media: photos}));
await writeFile(join(nested, 'archive-index.json'), JSON.stringify({version: 2, media: {[sha('video')]: video}}));
await writeFile(join(month, 'captions.csv'), 'old photos csv');
await writeFile(join(nested, 'captions.csv'), 'old video csv');
for (const row of Object.values(photos).filter(row => !row.pending)) await writeFile(join(month, row.filename), 'fixture');
await writeFile(join(nested, video.filename), 'fixture');
const run = (...extra) => execFileSync(process.execPath,
  [script, '--month', month, '--line-hash', sha(ui), ...extra], {encoding: 'utf8'});
assert.match(run(), /1 video\(s\).*3 caption row\(s\).*2 becoming blank/);
assert.equal(await readFile(join(month, 'captions.csv'), 'utf8'), 'old photos csv');
assert.match(run('--apply'), /Cleanup complete/);
await assert.rejects(access(nested), {code: 'ENOENT'});
assert.equal(await readFile(join(month, video.filename), 'utf8'), 'fixture');
const repaired = JSON.parse(await readFile(join(month, 'archive-index.json')));
assert.equal(repaired.media[sha('photo')].caption, 'Real caption');
assert.equal(repaired.media[sha('blank')].caption, '');
assert.equal(repaired.media[sha('pending')].pending, true);
assert.equal(repaired.media[sha('video')].caption, video.caption);
const csv = await readFile(join(month, 'captions.csv'), 'utf8');
assert.match(csv, /Clip caption/);
assert.doesNotMatch(csv, /Synthetic link|11-13-03.jpg/);
const backup = (await readdir(root)).find(name => name.startsWith('Brightwheel April repair backup'));
assert.equal(await readFile(join(root, backup, 'original-main-captions.csv'), 'utf8'), 'old photos csv');
assert.equal(await readFile(join(root, backup, 'original-video-captions.csv'), 'utf8'), 'old video csv');
assert.match(run('--apply'), /already clean/);
console.log('PASS April repair preview, merge, exact-line removal, preserved pending records, original sidecar backups, and rerun');
