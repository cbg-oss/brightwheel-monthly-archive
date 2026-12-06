import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile} from 'node:fs/promises';
import {join} from 'node:path';

await mkdir(join(process.cwd(), '.test-work'), {recursive: true});
import {captionsCsv, extensionFor, openArchive, mediaKey, sha256, storeMedia, writeCaptions} from '../extension/archive.mjs';
import {archiveRange, dateInRange, displayRange, pacificToday} from '../extension/month.mjs';
import {downloadVideo} from '../extension/video.mjs';

const index = 'archive-index.json';
const folders = new Map();
const root = {
  async getDirectoryHandle(name) {
    if (!folders.has(name)) folders.set(name, new Map());
    const files = folders.get(name);
    return {getFileHandle: (file, options) => getFileHandle(files, file, options)};
  },
};
async function getFileHandle(fixtures, name, {create} = {}) {
    if (!fixtures.has(name) && !create) throw new DOMException('missing', 'NotFoundError');
    return {
      async getFile() {
        return new File([fixtures.get(name)], name);
      },
      async createWritable() {
        let data;
        return {
          async write(value) { data = value; },
          async close() { fixtures.set(name, data); },
          async abort() {},
        };
      },
    };
}
const april = archiveRange('2025-04', '2026-12-05');
assert.equal(displayRange(april), '04/02/2025 to 04/30/2025');
for (const date of ['2025-04-02','2025-04-30']) assert.equal(dateInRange(date, april), true);
for (const date of ['2025-04-01','2025-04-31','2025-05-01', null]) assert.equal(dateInRange(date, april), false);
assert.equal(archiveRange('2025-03', '2026-12-05'), null);
assert.equal(archiveRange('2027-01', '2026-12-05'), null);
assert.equal(archiveRange('2025-13', '2026-12-05'), null);
assert.equal(archiveRange('2026-12', '2026-12-05').end, '2026-12-05');
assert.equal(archiveRange('2026-02', '2026-12-05').end, '2026-02-28');
assert.equal(archiveRange('2028-02', '2028-03-01').end, '2028-02-29');
assert.equal(archiveRange('2025-12', '2026-01-01').end, '2025-12-31');
assert.equal(pacificToday(new Date('2026-12-06T04:00:00Z')), '2026-12-05');
const fakeBytes = Uint8Array.of(255, 216, 255, 224);
assert.equal(extensionFor(fakeBytes), 'jpg');
assert.equal(extensionFor(new TextEncoder().encode('<html>')), null);
const fakeFetch = async () => ({bytes: fakeBytes, digest: await sha256(fakeBytes), extension: 'jpg'});
const photo = {date: '2025-04-30', time: '15:09', caption: 'A "caption" on two\nlines.', url: 'https://cdn.mybrightwheel.com/a.jpg?Signature=first'};
assert.equal(mediaKey(photo, photo.url), mediaKey(photo, photo.url.replace('first', 'fresh')));
let archive = await openArchive(root, '2025-04');
const fixtures = folders.get('2025-04');
assert.equal(await storeMedia(archive, photo, fakeFetch), 'saved');
assert.equal(await storeMedia(archive, {...photo, url: photo.url.replace('first', 'fresh')}, () => assert.fail('duplicate fetched')), 'existing');
assert.equal(await storeMedia(archive, {...photo, caption: '=1+1', url: 'https://cdn.mybrightwheel.com/b.jpg'}, fakeFetch), 'saved');
const secondName = '2025-04-30_15-09-02.jpg';
assert.ok(fixtures.has(secondName));
assert.match(captionsCsv(Object.values(archive.media)), /"'=1\+1"/);
assert.doesNotMatch(fixtures.get(index), /Signature|https:/);
await writeCaptions(archive);
assert.match(fixtures.get('captions.csv'), /A ""caption"" on two\nlines\./);
const priorIndex = JSON.parse(fixtures.get(index));
Object.values(priorIndex.media).find(record => record.filename === secondName).pending = true;
fixtures.set(index, JSON.stringify({version: 1, photos: priorIndex.media}));
archive = await openArchive(root, '2025-04');
assert.equal(await storeMedia(archive, {...photo, caption: 'Changed', url: 'https://cdn.mybrightwheel.com/b.jpg'}, () => assert.fail('pending photo fetched')), 'existing');
assert.ok(Object.values(archive.media).some(record => record.caption === 'Changed' && !record.pending));
const may = await openArchive(root, '2025-05');
await assert.rejects(storeMedia(may, photo, () => assert.fail('out-of-month photo fetched')), /outside/);
const mayPhoto = {...photo, date: '2025-05-31', caption: ''};
assert.equal(await storeMedia(may, mayPhoto, fakeFetch), 'saved');
assert.equal(await storeMedia(may, mayPhoto, () => assert.fail('duplicate fetched')), 'existing');
await writeCaptions(may);
assert.match(folders.get('2025-05').get('captions.csv'), /"2025-05-31_15-09.jpg","2025-05-31","15:09",""/);
assert.doesNotMatch(fixtures.get('captions.csv'), /2025-05/);
assert.doesNotMatch(folders.get('2025-05').get('captions.csv'), /2025-04/);
console.log('PASS month boundaries, leap year, separate folders and CSVs, duplicates, and interruption recovery');

const cdn = 'https://cdn.mybrightwheel.com/videos/synthetic';
const source = cdn + '/master.m3u8?Policy-PREFIX=fixture-policy&Signature-PREFIX=fixture-signature&Key-Pair-Id-PREFIX=fixture-key';
const playlist = (...segments) => '#EXTM3U\n' + segments.map(segment => '#EXTINF:2.0,\n' + segment).join('\n') + '\n#EXT-X-ENDLIST';
const ts = marker => Uint8Array.from({length: 188}, (_, index) => index === 0 ? 0x47 : marker);
const variants = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nsmall.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=200\nlarge.m3u8';
const requested = [];
const mock = paths => async (link, options) => {
  const url = new URL(link);
  requested.push(url);
  assert.equal(options.redirect, 'error');
  const value = paths[url.pathname.split('/').at(-1)];
  if (value === undefined) return new Response(null, {status: 403});
  return new Response(value);
};
const stream = await downloadVideo(source, mock({
  'master.m3u8': variants, 'large.m3u8': playlist('one.ts', 'two.ts?Policy=own'),
  'one.ts': ts(1), 'two.ts': ts(2),
}));
assert.equal(stream.extension, 'ts');
assert.deepEqual(stream.bytes, Uint8Array.from([...ts(1), ...ts(2)]));
assert.deepEqual(requested.map(url => url.pathname.split('/').at(-1)), ['master.m3u8', 'large.m3u8', 'one.ts', 'two.ts']);
assert.equal(requested[2].searchParams.get('Signature'), 'fixture-signature');
assert.equal(requested[3].searchParams.get('Policy'), 'own');
assert.equal(requested[3].searchParams.has('Signature'), false);
const box = type => Uint8Array.of(0, 0, 0, 8, ...Buffer.from(type));
const init = Uint8Array.from([...box('ftyp'), ...box('moov')]);
const frag = Uint8Array.from([...box('moof'), ...box('mdat')]);
const mp4 = await downloadVideo(cdn + '/master.m3u8', mock({
  'master.m3u8': playlist('first.m4s').replace('#EXTINF:', '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:'),
  'init.mp4': init, 'first.m4s': frag,
}));
assert.equal(mp4.extension, 'mp4');
assert.deepEqual(mp4.bytes, Uint8Array.from([...init, ...frag]));
assert.equal((await downloadVideo(cdn + '/original.mp4', mock({'original.mp4': init}))).extension, 'mp4');
await assert.rejects(downloadVideo(source, mock({'master.m3u8': playlist('../different/other.ts')})), /outside its clip folder/);
await assert.rejects(downloadVideo(source, mock({'master.m3u8': playlist('https://example.invalid/other.ts')})), /outside the Brightwheel CDN/);
await assert.rejects(downloadVideo(source, mock({'master.m3u8': playlist('missing.ts')})), /expired or was denied/);
await assert.rejects(downloadVideo(source, mock({'master.m3u8': '#EXTM3U\n#EXTINF:2.0,\na.ts'})), /incomplete/);
await assert.rejects(downloadVideo(source, mock({
  'master.m3u8': '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:2.0,\na.ts\n#EXT-X-ENDLIST',
})), /Encrypted stream/);
const mayFiles = folders.get('2025-05');
mayFiles.set(index, JSON.stringify({version: 1, photos: JSON.parse(mayFiles.get(index)).media}));
const upgraded = await openArchive(root, '2025-05');
const video = {...mayPhoto, caption: 'A video caption', url: source};
assert.equal(await storeMedia(upgraded, video, async () => stream), 'saved');
assert.equal(await storeMedia(upgraded, video, () => assert.fail('duplicate video fetched')), 'existing');
assert.equal(JSON.parse(mayFiles.get(index)).version, 2);
assert.doesNotMatch(mayFiles.get(index), /fixture-signature|https:/);
await writeCaptions(upgraded);
assert.match(mayFiles.get('captions.csv'), /2025-05-31_15-09.jpg/);
assert.match(mayFiles.get('captions.csv'), /2025-05-31_15-09.ts".*"A video caption"/);
console.log('PASS signed HLS playlist traversal, MP4 and TS assembly, safe rejection, and mixed archive migration');

const feedSource = await readFile(new URL('../extension/feed.mjs', import.meta.url));
const page = `<!doctype html><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="img-src 'none'; media-src 'none'"><body>
<div><label>Action type</label><button id="action-type">Photo</button></div>
<div><label>Date range</label><input value="4/2/2025 - 4/30/2025"></div><label>Photo</label><main>
<div><span>04/30/2025</span><button>Daily Report</button></div>
<article data-activity-id="demo-1"><header><h2>Photo</h2><span>3:09 PM</span><div>A student was in a photo</div></header>
<p>Caption with "quotes", and two attachments.</p>
<a target="_blank" href="https://cdn.mybrightwheel.com/media_images%2Fone.jpg?Expires=12"><img width="100" height="100"></a>
<a target="_blank" href="https://cdn.mybrightwheel.com/media_images%2Ftwo.jpg?Expires=12"><img width="100" height="100"></a></article>
<article><div><span>Photo</span><span>11:12 AM</span><p>A student was in a photo</p></div>
<a target="_blank" href="https://cdn.mybrightwheel.com/three.jpg?Expires=12"><img width="100" height="100"></a></article>
<div><span>04/02/2025</span><button>Daily Report</button></div>
<article><div><span>Photo</span><span>12:01 AM</span><div>A student was in a photo</div></div>
<img src="https://cdn.mybrightwheel.com/preview.jpg" width="100" height="100"></article>
<button onclick="document.body.dataset.advanced='yes';this.remove()">Load more</button>
</main>
<template id="live-shape">
  <div class="activity-card-module-dayLabel-67f9e7f80b9ac5bb">05/31/2025<button type="button">Daily Report</button></div>
  <div><header><h2>Photo</h2><div>A student was in a photo</div><p>8:08 AM</p></header>
    <a href="https://cdn.mybrightwheel.com/may-31.jpg"><img width="100" height="100"></a>
  </div>
  <div class="activity-card-module-dayLabel-67f9e7f80b9ac5bb">05/29/2025<button type="button">Daily Report</button></div>
  <div><header><h2>Photo</h2><div>A student was in a photo</div><p>2:48 PM</p></header>
    <p>05/28/2025</p><a href="https://cdn.mybrightwheel.com/may-29.jpg"><img width="100" height="100"></a>
  </div>
  <div class="activity-card-module-dayLabel-67f9e7f80b9ac5bb">Date unavailable<button type="button">Daily Report</button></div>
  <div><header><h2>Photo</h2><div>A student was in a photo</div><p>2:52 PM</p></header>
    <a href="https://cdn.mybrightwheel.com/unverified.jpg"><img width="100" height="100"></a>
  </div>
</template>
<template id="video-shape">
  <div class="activity-card-module-dayLabel-67f9e7f80b9ac5bb">05/30/2025<button type="button">Daily Report</button></div>
  <article><header><h2>Video</h2><p>4:29 PM</p><div>A student was in a video</div></header>
  <p>A video caption.</p><div class="video-react">
  <video preload="none" src="blob:https://schools.mybrightwheel.com/synthetic" poster="https://cdn.mybrightwheel.com/videos/synthetic/thumb.jpg"><source src="https://cdn.mybrightwheel.com/videos/synthetic/master.m3u8?Policy=fixture&amp;Signature=fixture" type="application/x-mpegURL"></video>
  <button>Play Video</button></div></article>
</template>
<script>
${feedSource.toString().replace('export function', 'function')}
const result = inspectFeed('inspect');
const filter = inspectFeed('filter');
const action = inspectFeed('activity');
const advance = inspectFeed('advance');
const posts = result.posts;
const valid = action === 'photo' && filter?.start === '2025-04-02' && filter?.end === '2025-04-30' &&
  result.days.join(',') === '2025-04-30,2025-04-02' && posts.length === 3 &&
  posts[0].urls.length === 2 && posts[0].time === '15:09' && posts[0].activityId === 'demo-1' &&
  posts[0].caption === 'Caption with "quotes", and two attachments.' &&
  posts[1].time === '11:12' && posts[1].caption === '' &&
  posts[2].date === '2025-04-02' && posts[2].time === '00:01' && posts[2].unmatchedMedia === 1 &&
  advance.advanced && document.body.dataset.advanced === 'yes';
document.querySelector('main').replaceChildren(document.querySelector('#live-shape').content.cloneNode(true));
const live = inspectFeed('inspect');
const liveValid = live.days.join(',') === '2025-05-31,2025-05-29' && live.posts.length === 3 &&
  live.posts[0].date === '2025-05-31' && live.posts[0].time === '08:08' &&
  live.posts[1].date === '2025-05-29' && live.posts[1].time === '14:48' &&
  live.posts[1].caption === '05/28/2025' && live.posts[2].date === null && live.posts[2].time === '14:52';
document.querySelector('main').replaceChildren(document.querySelector('#video-shape').content.cloneNode(true));
document.querySelector('#action-type').textContent = 'Video';
const videoAction = inspectFeed('activity');
const videoFeed = inspectFeed('inspect', 'video');
const videoPost = videoFeed.posts[0];
const videoValid = videoAction === 'video' && videoFeed.posts.length === 1 &&
  videoPost.date === '2025-05-30' && videoPost.time === '16:29' && videoPost.caption === 'A video caption.' &&
  videoPost.unmatchedMedia === 0 && videoPost.urls[0].endsWith('master.m3u8?Policy=fixture&Signature=fixture');
document.body.dataset.result = valid && liveValid && videoValid ? 'pass' : JSON.stringify({filter, result, live, videoAction, videoFeed});
</script>`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(callback) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await callback().catch(() => null);
    if (result) return result;
    await sleep(200);
  }
  throw new Error('Timed out waiting for the synthetic Chrome test.');
}
const profile = await mkdtemp(join(process.cwd(), '.test-work', 'brightwheel-synthetic-'));
const chrome = process.env.BRIGHTWHEEL_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browserProcess = spawn(chrome, [
  '--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run',
  '--disable-crash-reporter', '--disable-breakpad', '--no-sandbox',
  '--user-data-dir=' + profile, '--remote-debugging-pipe', 'about:blank',
], {windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
let buffer = '';
let id = 0;
const replies = new Map();
browserProcess.stdio[4].setEncoding('utf8').on('data', chunk => {
  buffer += chunk;
  const messages = buffer.split('\0');
  buffer = messages.pop();
  for (const message of messages.filter(Boolean)) {
    const value = JSON.parse(message);
    replies.set(value.id, value);
  }
});
browserProcess.stdio[3].on('error', () => {});
async function call(method, params, sessionId) {
  const requestId = ++id;
  browserProcess.stdio[3].write(JSON.stringify({id: requestId, method, params, sessionId}) + '\0');
  const reply = await until(async () => replies.get(requestId));
  if (reply.error) throw new Error(reply.error.message);
  return reply.result;
}
try {
  const {targetId} = await call('Target.createTarget', {url: 'data:text/html;base64,' + Buffer.from(page).toString('base64')});
  const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
  const result = await until(async () => {
    const reply = await call('Runtime.evaluate', {
      expression: 'document.body?.dataset.result',
      returnByValue: true,
    }, sessionId);
    return reply.result?.value;
  });
  assert.equal(result, 'pass');
  console.log('PASS Chrome feed fixtures for date boundaries, photo and video filters, and signed player source');
} finally {
  browserProcess.stdio[3].end(JSON.stringify({id: ++id, method: 'Browser.close'}) + '\0');
  const exit = once(browserProcess, 'exit').catch(() => {});
  if (browserProcess.exitCode === null) await Promise.race([exit, sleep(1500)]);
  if (browserProcess.exitCode === null) browserProcess.kill();
}
