import {inspectFeed} from './feed.mjs';
import {cleanCaption, openArchive, mediaKey, storeMedia, writeCaptions} from './archive.mjs';
import {archiveRange, dateInRange, displayRange, firstMonth, intersectDateRanges, pacificToday} from './month.mjs';
import {downloadVideo} from './video.mjs';
import {savePass, splitRetries} from './download-retry.mjs';

const month = document.querySelector('#month');
const kindPicker = document.querySelector('#kind');
const instructions = document.querySelector('#instructions');
const scan = document.querySelector('#scan');
const save = document.querySelector('#save');
const retry = document.querySelector('#retry');
const status = document.querySelector('#status');
const coverage = document.querySelector('#coverage');
const dateCounts = document.querySelector('#date-counts');
const review = document.querySelector('#review');
const reviewPosts = document.querySelector('#posts');
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const feedUrl = /^https:\/\/schools\.mybrightwheel\.com\/students\/[\w-]+\/feed\/?(?:[?#]|$)/;
let selectedMedia = [];
let scannedMonth = null;
let scannedKind = null;
let scannedFeed = null;
let downloadRun = null;
let isBusy = false;

month.min = firstMonth;
month.max = pacificToday().slice(0, 7);
const savedMonth = localStorage.getItem('archive-month');
month.value = archiveRange(savedMonth) ? savedMonth : '2025-05';
showRange();

function showRange() {
  const range = archiveRange(month.value);
  scan.disabled = !range;
  status.textContent = '';
  instructions.textContent = range
    ? 'Archive dates: ' + displayRange(range) + '. On the feed, use a range that covers those dates and choose Photo or Video.'
    : 'Choose a month from April 2025 through the current month.';
}

function clearScan() {
  selectedMedia = [];
  scannedMonth = null;
  scannedKind = null;
  scannedFeed = null;
  downloadRun = null;
  retry.hidden = true;
  retry.disabled = true;
  save.disabled = true;
  review.hidden = true;
  reviewPosts.replaceChildren();
  coverage.hidden = true;
  dateCounts.replaceChildren();
}

month.addEventListener('input', () => {
  clearScan();
  showRange();
  if (archiveRange(month.value)) localStorage.setItem('archive-month', month.value);
});

kindPicker.addEventListener('change', () => {
  clearScan();
  showRange();
});

async function activeFeed() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (!tab || !feedUrl.test(tab.url ?? '')) return null;
  return {id: tab.id, url: tab.url};
}

async function readTab(feed, command, kind = 'photo') {
  const tab = await chrome.tabs.get(feed.id);
  if (!feedUrl.test(tab.url ?? '') ||
      new URL(tab.url).pathname.replace(/\/$/, '') !== new URL(feed.url).pathname.replace(/\/$/, '')) {
    throw new Error('Feed closed or changed');
  }
  const [execution] = await chrome.scripting.executeScript({
    target: {tabId: feed.id}, func: inspectFeed, args: [command, kind],
  });
  return execution.result;
}

// If Chrome exposes the active filter's date range, open on that month so
// choosing dates in Brightwheel can also set the archive month.
async function useCurrentFilter() {
  const initialMonth = month.value;
  try {
    const feed = await activeFeed();
    const filter = feed && await readTab(feed, 'filter');
    if (!filter || isBusy || month.value !== initialMonth) return;
    const selectedMonth = filter.start.slice(0, 7);
    const range = archiveRange(selectedMonth);
    if (range && filter.end.slice(0, 7) === selectedMonth && intersectDateRanges(range, filter)) {
      month.value = selectedMonth;
      showRange();
    }
  } catch {
    // The archive month picker also works without reading the filter control.
  }
}

void useCurrentFilter();

async function scanFeed(feed, kind) {
  const posts = new Map();
  const days = new Set();
  let stillAtBottom = 0;
  await readTab(feed, 'reset', kind);
  await wait(500);
  for (let step = 0; step < 120; step++) {
    const result = await readTab(feed, 'inspect', kind);
    for (const day of result.days) days.add(day);
    const priorCount = posts.size;
    for (const post of result.posts) {
      const paths = post.urls.map(url => new URL(url).pathname).sort();
      const key = JSON.stringify([post.date, post.time, post.activityId, post.caption, paths]);
      posts.set(key, post);
    }
    stillAtBottom = posts.size > priorCount ? 0 : stillAtBottom;
    const {advanced} = await readTab(feed, 'advance', kind);
    stillAtBottom = advanced ? 0 : stillAtBottom + 1;
    if (stillAtBottom >= 4) return {posts, days, reachedBottom: true};
    status.textContent = 'Scanning ' + kind + 's… ' + posts.size + ' recognizable posts so far.';
    await wait(650);
  }
  return {posts, days, reachedBottom: false};
}

function renderReview(posts) {
  for (const post of posts) {
    const item = document.createElement('li');
    const info = [];
    if (!post.date || !post.time) info.push('date or time needs review');
    if (!post.urls.length || post.unmatchedMedia) info.push(post.kind + ' link needs review');
    const time = (post.date || 'Date unknown') + ' ' + (post.time || 'time unknown');
    item.textContent = time + ' · ' + post.urls.length + ' linked ' + post.kind + '(s)' +
      (info.length ? ' · ' + info.join(', ') : '') +
      (post.caption ? '\n' + post.caption : '');
    reviewPosts.append(item);
  }
  review.hidden = posts.length === 0;
}

function renderCoverage(items, kind) {
  const counts = new Map();
  for (const {date} of items) counts.set(date, (counts.get(date) ?? 0) + 1);
  for (const [date, count] of [...counts].sort(([left], [right]) => left.localeCompare(right))) {
    const item = document.createElement('li');
    item.textContent = date + ' · ' + count;
    dateCounts.append(item);
  }
  coverage.open = true;
  coverage.querySelector('summary').textContent = kind === 'video' ? 'Videos ready by date' : 'Photos ready by date';
  coverage.hidden = counts.size === 0;
  return counts.size;
}

scan.addEventListener('click', async () => {
  if (isBusy) return;
  const range = archiveRange(month.value);
  if (!range) return;
  isBusy = true;
  month.disabled = true;
  kindPicker.disabled = true;
  scan.disabled = true;
  clearScan();
  status.textContent = 'Checking the active tab…';
  try {
    const feed = await activeFeed();
    if (!feed) {
      status.textContent = 'Open the Brightwheel student feed in this window, then scan again.';
      return;
    }
    const filter = await readTab(feed, 'filter');
    const scope = filter ? intersectDateRanges(range, filter) : range;
    if (!scope) {
      status.textContent = 'Brightwheel is showing ' + displayRange(filter) + ', outside the selected archive dates ' +
        displayRange(range) + '. Change the feed range or archive month.';
      return;
    }
    const coverageNote = scope.start !== range.start || scope.end !== range.end
      ? 'The feed filter covers only ' + displayRange(scope) + ' of the selected archive month.\n'
      : '';
    const actionType = await readTab(feed, 'activity');
    let kind = kindPicker.value === 'auto' ? actionType : kindPicker.value;
    if (actionType && kind !== actionType) {
      status.textContent = 'Brightwheel is set to ' + actionType + '. Change its Action type to ' + kind + ' and scan again.';
      return;
    }
    if (!kind) {
      const possible = [];
      for (const candidate of ['photo', 'video']) {
        const visible = await readTab(feed, 'inspect', candidate);
        if (visible.posts.length) possible.push(candidate);
      }
      if (possible.length !== 1) {
        status.textContent = 'Choose Photo or Video on the feed. If the filter is already set, choose the same media type here and scan again.';
        return;
      }
      [kind] = possible;
    }
    const result = await scanFeed(feed, kind);
    const allPosts = [...result.posts.values()];
    const posts = await Promise.all(allPosts.filter(post => !post.date || dateInRange(post.date, scope))
      .map(async post => ({...post, caption: await cleanCaption(post.caption)})));
    const excluded = allPosts.length - posts.length;
    const excludedNote = excluded ? excluded + ' post(s) skipped outside ' + displayRange(scope) + '.\n' : '';
    renderReview(posts);
    if (!posts.length) {
      status.textContent = coverageNote + excludedNote + 'No recognizable ' + kind + ' posts from ' + displayRange(scope) + '.';
      return;
    }
    const items = new Map();
    let needsReview = 0;
    for (const post of posts) {
      const eligible = post.time && dateInRange(post.date, scope);
      if (!eligible || !post.urls.length || post.unmatchedMedia) needsReview++;
      if (!eligible) continue;
      for (const url of post.urls) items.set(mediaKey(post, url), {...post, url});
    }
    selectedMedia = [...items.values()];
    const datesWithMedia = renderCoverage(selectedMedia, kind);
    scannedMonth = range.month;
    scannedKind = kind;
    scannedFeed = feed;
    localStorage.setItem('archive-month', scannedMonth);
    const seenDates = [...result.days].filter(date => dateInRange(date, scope)).sort();
    status.textContent = coverageNote + excludedNote +
      posts.length + ' post(s) recognized, ' + selectedMedia.length + ' ' + kind + '(s) ready across ' +
      datesWithMedia + ' date(s), ' +
      needsReview + ' post(s) to review.\n' +
      (seenDates.length ? 'Date headers seen ' + seenDates[0] + ' through ' + seenDates.at(-1) + '.\n' : '') +
      (result.reachedBottom ? 'Reached the apparent end of the results. ' : 'Stopped before confirming the end of results. ') +
      'Compare the first and last posts and a few captions with the feed before saving.';
  } catch {
    status.textContent = 'The scan was interrupted. Keep the feed and panel open and try again.';
  } finally {
    isBusy = false;
    month.disabled = false;
    kindPicker.disabled = false;
    scan.disabled = false;
    save.disabled = selectedMedia.length === 0;
  }
});

function hasRetry(run) {
  return Boolean(run && (run.failures.length || run.captionsError));
}

function setSaveBusy(busy) {
  isBusy = busy;
  month.disabled = busy;
  kindPicker.disabled = busy;
  scan.disabled = busy;
  save.disabled = busy || !selectedMedia.length;
  retry.hidden = !hasRetry(downloadRun);
  retry.disabled = busy || retry.hidden;
  retry.textContent = downloadRun?.failures.length ? 'Retry failed downloads (' + downloadRun.failures.length + ')' : 'Retry saving captions';
}

async function downloadPass(run, archive, items, retrying) {
  return savePass(items, {
    save: item => storeMedia(archive, item, run.kind === 'video' ? downloadVideo : undefined),
    progress: (index, total) => {
      status.textContent = (retrying ? 'Retrying failed ' : 'Saving ') + run.kind + ' ' + index + ' of ' + total + '…';
    },
    pause: wait,
  });
}

async function retryFailures(run, archive, automatic) {
  if (!run.failures.length) return;
  let posts = [];
  try {
    // Reuse links from the loaded feed. This does not scroll, reload, or run a month scan.
    posts = (await readTab(run.feed, 'inspect', run.kind)).posts;
  } catch {
    // A transient local error can still be retried with the original link.
  }
  const {retry: items, remaining} = splitRetries(run.failures, posts, automatic);
  await wait(automatic && items.length ? 750 : 0);
  const result = await downloadPass(run, archive, items, true);
  run.saved += result.saved;
  run.existing += result.existing;
  run.recovered += result.saved + result.existing;
  run.failures = [...remaining, ...result.failures];
}

async function writeRunCaptions(run, archive) {
  try {
    await writeCaptions(archive);
    run.captionsError = '';
  } catch (error) {
    run.captionsError = error.message;
  }
}

function showSaveResult(run) {
  const expired = run.failures.some(failure => failure.reason === 'expired');
  const list = run.failures.map(({item, message}) => item.date + ' ' + item.time + ' · ' + message);
  const instructions = hasRetry(run) ? '' : (run.kind === 'photo'
    ? '\nFor videos, keep this month and switch the Brightwheel filter to Video.'
    : '\nWhen both passes are saved, open Finalize Brightwheel Month from the extension folder.');
  status.textContent = run.saved + ' new, ' + run.existing + ' already saved, ' + list.length +
    ' failed in ' + run.month + '.' +
    (run.recovered ? ' Recovered on retry: ' + run.recovered + '.' : '') +
    (list.length ? '\n\nItems needing review\n' + list.join('\n') : '') +
    (expired ? '\nOpen or refresh the listed day in the Brightwheel feed, then click Retry failed downloads.' : '') +
    (run.captionsError ? '\n' + run.captionsError + '. The media already saved is still in the folder.' : '') +
    instructions + '\n\n' + run.scanStatus;
}

function showSaveError(error, priorStatus) {
  if (error.name === 'AbortError') status.textContent = priorStatus;
  else if (error.message === 'Choose the Chrome staging folder.') {
    status.textContent = 'This month is in the finished archive. Choose the Chrome staging parent folder.';
  } else {
    status.textContent = 'Chrome could not open the staging month for writing. Check the folder permissions and try again.\n\n' + priorStatus;
  }
}

save.addEventListener('click', async () => {
  if (isBusy || !selectedMedia.length || scannedMonth !== month.value) return;
  const scanStatus = downloadRun?.scanStatus ?? status.textContent;
  setSaveBusy(true);
  try {
    const directory = await window.showDirectoryPicker({mode: 'readwrite', id: 'brightwheel-archive-parent'});
    await navigator.locks.request('brightwheel-archive-write', async () => {
      const archive = await openArchive(directory, scannedMonth);
      const run = {directory, month: scannedMonth, kind: scannedKind, feed: scannedFeed, scanStatus,
        recovered: 0, captionsError: ''};
      Object.assign(run, await downloadPass(run, archive, selectedMedia, false));
      downloadRun = run;
      await retryFailures(run, archive, true);
      await writeRunCaptions(run, archive);
      showSaveResult(run);
    });
  } catch (error) {
    showSaveError(error, scanStatus);
  } finally {
    setSaveBusy(false);
  }
});

retry.addEventListener('click', async () => {
  if (isBusy || !hasRetry(downloadRun)) return;
  const run = downloadRun;
  const priorStatus = status.textContent;
  setSaveBusy(true);
  try {
    await navigator.locks.request('brightwheel-archive-write', async () => {
      const archive = await openArchive(run.directory, run.month);
      await retryFailures(run, archive, false);
      await writeRunCaptions(run, archive);
      showSaveResult(run);
    });
  } catch (error) {
    showSaveError(error, priorStatus);
  } finally {
    setSaveBusy(false);
  }
});
