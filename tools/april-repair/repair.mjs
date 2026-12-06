import {createHash, randomUUID} from 'node:crypto';
import {lstat, mkdir, readFile, readdir, rename, unlink, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';

const monthName = '2025-04';
const chromeIndex = 'archive-index.json';
const captionFile = 'captions.csv';
const knownInterfaceLine = '5dfa64ff40b5355ff24af244d3f28d8177a899936f0005d3b62ca780a772f97f';
const namePattern = /^2025-04-\d{2}_(?:[01]\d|2[0-3])-[0-5]\d(?:-\d+)?\.(?:jpg|png|webp|gif|avif|heic|mp4|ts)$/i;
const digestPattern = /^[0-9a-f]{64}$/;
const sha = value => createHash('sha256').update(value).digest('hex');

async function inspect(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function readRegular(path) {
  if (!(await inspect(path))?.isFile()) throw new Error('Could not read the expected file ' + basename(path));
  return readFile(path);
}

function parseJson(bytes) {
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
}

function recordsIn(bytes) {
  const index = parseJson(bytes);
  if (index?.version !== 2 || !index.media || typeof index.media !== 'object' || Array.isArray(index.media)) {
    throw new Error('This repair expects a version 2 archive index.');
  }
  for (const [id, entry] of Object.entries(index.media)) {
    if (!digestPattern.test(id) || !namePattern.test(entry?.filename) || typeof entry.caption !== 'string' ||
        !digestPattern.test(entry.digest) || !Number.isSafeInteger(entry.size) || entry.size < 1 ||
        typeof entry.date !== 'string' || typeof entry.time !== 'string' ||
        !entry.filename.startsWith(entry.date + '_' + entry.time.replace(':', '-'))) {
      throw new Error('An archive record is missing expected local metadata.');
    }
  }
  return Object.entries(index.media);
}

function captionCsv(records) {
  const quote = value => {
    let string = value ?? '';
    if (/^\s*[=+@-]|^[\t\r\n]/.test(string)) string = "'" + string;
    return '"' + string.replaceAll('"', '""') + '"';
  };
  const rows = [['filename', 'feed_date', 'feed_time', 'caption']];
  for (const item of records.filter(record => !record.pending).sort((a, b) => a.filename.localeCompare(b.filename))) {
    rows.push([item.filename, item.date, item.time, item.caption]);
  }
  return '\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

async function buildPlan(month, nested, lineHash) {
  const originalIndex = await readRegular(join(month, chromeIndex));
  const originalCsv = await readRegular(join(month, captionFile));
  const outer = recordsIn(originalIndex);
  const inner = [];
  let videoIndex;
  let videoCsv;
  const nestedFolder = await inspect(nested);
  if (nestedFolder) {
    if (!nestedFolder.isDirectory()) throw new Error('The nested month is not a regular folder.');
    videoIndex = await readRegular(join(nested, chromeIndex));
    videoCsv = await readRegular(join(nested, captionFile));
    inner.push(...recordsIn(videoIndex));
    const expectedNames = new Set([chromeIndex, captionFile, ...inner.map(([, record]) => record.filename)]);
    if ((await readdir(nested)).some(name => !expectedNames.has(name))) {
      throw new Error('The nested folder contains files outside its archive index.');
    }
  }
  const combined = new Map();
  const filenames = new Set();
  for (const [id, record] of [...outer, ...inner]) {
    const filename = record.filename.toLowerCase();
    if (combined.has(id) || filenames.has(filename)) throw new Error('The indexes contain overlapping media records.');
    combined.set(id, {...record});
    filenames.add(filename);
  }
  for (const [, record] of outer) {
    if (record.pending) continue;
    const file = await inspect(join(month, record.filename));
    if (!file?.isFile() || file.size !== record.size) throw new Error('A completed file is missing or changed: ' + record.filename);
  }
  const moves = [];
  for (const [, record] of inner) {
    if (record.pending || !/\.(?:ts|mp4)$/i.test(record.filename)) throw new Error('The nested folder contains an unexpected media record.');
    const file = await inspect(join(nested, record.filename));
    if (!file?.isFile() || file.size !== record.size || await inspect(join(month, record.filename))) {
      throw new Error('Cannot move the nested file safely: ' + record.filename);
    }
    moves.push({filename: record.filename, size: record.size});
  }
  let cleaned = 0;
  let blanked = 0;
  for (const record of combined.values()) {
    const lines = record.caption.split(/\r?\n/);
    const retained = lines.filter(line => sha(line) !== lineHash);
    if (retained.length === lines.length) continue;
    record.caption = retained.join('\n');
    cleaned++;
    if (!record.caption) blanked++;
  }
  const entries = [...combined.values()];
  const newIndex = JSON.stringify({version: 2, media: Object.fromEntries(combined)}, null, 2);
  const newCsv = captionCsv(entries);
  return {
    originals: {originalIndex, originalCsv, videoIndex, videoCsv}, newIndex, newCsv,
    journal: {
      moves, cleaned, blanked, completed: entries.filter(entry => !entry.pending).length,
      pending: entries.filter(entry => entry.pending).length, nested: Boolean(nestedFolder),
      original: {[chromeIndex]: sha(originalIndex), [captionFile]: sha(originalCsv)},
      intended: {[chromeIndex]: sha(newIndex), [captionFile]: sha(newCsv)},
    },
  };
}

async function stagePlan(directory, plan) {
  await mkdir(directory);
  await writeFile(join(directory, 'original-main-index.json'), plan.originals.originalIndex);
  await writeFile(join(directory, 'original-main-captions.csv'), plan.originals.originalCsv);
  if (plan.originals.videoIndex) {
    await writeFile(join(directory, 'original-video-index.json'), plan.originals.videoIndex);
    await writeFile(join(directory, 'original-video-captions.csv'), plan.originals.videoCsv);
  }
  await writeFile(join(directory, 'merged-' + chromeIndex), plan.newIndex);
  await writeFile(join(directory, 'merged-' + captionFile), plan.newCsv);
  await writeFile(join(directory, 'journal.json'), JSON.stringify(plan.journal), {flag: 'wx'});
}

async function finishPlan(month, nested, directory, journal) {
  const newSidecars = new Map();
  for (const name of [chromeIndex, captionFile]) {
    const current = sha(await readRegular(join(month, name)));
    const merged = await readRegular(join(directory, 'merged-' + name));
    if (![journal.original[name], journal.intended[name]].includes(current) || sha(merged) !== journal.intended[name]) {
      throw new Error('The sidecars changed during cleanup. Close the archive extension before retrying.');
    }
    newSidecars.set(name, merged);
  }
  for (const {filename, size} of journal.moves) {
    if (!namePattern.test(filename) || !/\.(?:ts|mp4)$/i.test(filename)) throw new Error('Unexpected source path in the repair journal.');
    const source = join(nested, filename);
    const target = join(month, filename);
    const from = await inspect(source);
    const to = await inspect(target);
    if (!from && to?.isFile() && to.size === size) continue;
    if (!from?.isFile() || from.size !== size || to) throw new Error('The video location changed during cleanup: ' + filename);
    await rename(source, target);
  }
  for (const [name, contents] of newSidecars) {
    const temporary = join(directory, 'publishing-' + name);
    await writeFile(temporary, contents);
    await rename(temporary, join(month, name));
  }
  if (journal.nested && await inspect(nested)) {
    const leftovers = await readdir(nested);
    if (leftovers.some(name => ![chromeIndex, captionFile].includes(name))) throw new Error('Unexpected files remain in the nested folder.');
    await rename(nested, join(directory, 'original-nested-month'));
  }
}

async function main() {
  const {values} = parseArgs({options: {month: {type: 'string'}, apply: {type: 'boolean'}, 'line-hash': {type: 'string'}}});
  if (!values.month) throw new Error('Pass --month followed by the outer staging month folder.');
  const month = resolve(values.month);
  if (basename(month) !== monthName || !(await inspect(month))?.isDirectory()) {
    throw new Error('The path must be the existing outer 2025-04 folder.');
  }
  if (await inspect(join(month, 'finalized-index.json'))) throw new Error('Use the Chrome staging folder.');
  const nested = join(month, monthName);
  const lineHash = values['line-hash'] || knownInterfaceLine;
  if (!digestPattern.test(lineHash)) throw new Error('Invalid caption cleanup fingerprint.');
  const parent = dirname(month);
  const directory = join(parent, '.brightwheel-april-repair-in-progress');
  const lock = join(parent, '.brightwheel-april-repair.lock');
  let plan;
  let journal;
  if (await inspect(directory)) {
    journal = parseJson(await readRegular(join(directory, 'journal.json')));
  } else {
    plan = await buildPlan(month, nested, lineHash);
    journal = plan.journal;
  }
  console.log(journal.moves.length + ' video(s) to merge, ' + journal.cleaned + ' caption row(s) to clean, ' +
    journal.blanked + ' becoming blank. ' + journal.completed + ' completed and ' + journal.pending + ' pending in the combined index.');
  if (!values.apply) return console.log('Preview only. The files have not changed.');
  if (plan && !journal.moves.length && !journal.cleaned && !journal.nested) return console.log('The folder is already clean.');
  const locked = await writeFile(lock, String(process.pid), {flag: 'wx'}).then(() => true, error => {
    if (error.code !== 'EEXIST') throw error;
    return false;
  });
  if (!locked) throw new Error('Another repair is active, or a prior run was interrupted. Close the repair and remove the .brightwheel-april-repair.lock file before resuming.');
  try {
    if (plan) await stagePlan(directory, plan);
    await finishPlan(month, nested, directory, journal);
    const backup = join(parent, 'Brightwheel April repair backup ' + randomUUID().slice(0, 8));
    await rename(directory, backup);
    console.log('Cleanup complete. Original caption and index files are backed up in ' + backup);
  } finally {
    await unlink(lock);
  }
}

try {
  await main();
} catch (error) {
  console.error('Repair stopped. ' + error.message);
  process.exitCode = 1;
}
