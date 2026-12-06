import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, unlink, writeFile} from 'node:fs/promises';
import {basename, dirname, extname, isAbsolute, join, relative, resolve} from 'node:path';
import {captionsCsv} from '../archive.mjs';
import {applyMetadata, nativeRun, pacificTimestamp} from './metadata.mjs';

const stateFile = 'finalized-index.json';
const mediaName = /^(\d{4}-\d{2}-\d{2})_((?:[01]\d|2[0-3])-[0-5]\d)(?:-\d+)?\.(?:jpg|png|webp|gif|avif|heic|mp4|ts)$/i;
const digestPattern = /^[\da-f]{64}$/;
const monthName = /^\d{4}-(?:0[1-9]|1[0-2])$/;

async function info(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function fingerprint(path) {
  const file = await info(path);
  if (!file) return null;
  if (!file.isFile() || file.isSymbolicLink()) throw new Error('Expected a regular file: ' + basename(path));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function json(path) {
  const file = await info(path);
  if (!file?.isFile() || file.isSymbolicLink()) throw new Error('Expected a regular file: ' + basename(path));
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\ufeff/, ''));
}

function isWithin(parent, child) {
  const path = relative(parent, child);
  return !path || !(path === '..' || path.startsWith('..\\') || path.startsWith('../') || isAbsolute(path));
}

async function atomicText(directory, filename, contents) {
  const temporary = join(directory, '.brightwheel-' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, contents, {encoding: 'utf8', flag: 'wx'});
    await rename(temporary, join(directory, filename));
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export async function inspectMonth(source) {
  const directory = await realpath(source);
  const name = basename(directory);
  const month = name === 'Brightwheel-2025-04-pilot' ? '2025-04' : name;
  if (!monthName.test(month)) throw new Error('Choose a staging month folder named YYYY-MM.');
  const index = await json(join(directory, 'archive-index.json'));
  const records = index?.version === 2 ? index.media : index?.version === 1 ? index.photos : null;
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Unsupported Chrome archive index.');
  const items = [];
  const used = new Set();
  for (const record of Object.values(records)) {
    const result = mediaName.exec(record?.filename);
    if (!result || !result[1].startsWith(month + '-') || result[1] !== record.date ||
        result[2].replace('-', ':') !== record.time || typeof record.caption !== 'string' ||
        !digestPattern.test(record.digest) || used.has(record.filename.toLowerCase()) || record.pending) {
      throw new Error('The staging index contains incomplete or inconsistent media. Finish saving the month in Chrome and retry.');
    }
    used.add(record.filename.toLowerCase());
    try {
      pacificTimestamp(record.date, record.time);
    } catch (error) {
      throw new Error(record.filename + ' · ' + error.message);
    }
    if (await fingerprint(join(directory, record.filename)) !== record.digest) {
      throw new Error(record.filename + ' does not match the download index. Rescan the staging month before finalizing.');
    }
    items.push({sourceName: record.filename, sourceDigest: record.digest, date: record.date, time: record.time, caption: record.caption});
  }
  if (!items.length) throw new Error('No completed files in this staging month.');
  return {directory, month, items: items.sort((a, b) => a.sourceName.localeCompare(b.sourceName))};
}

async function openState(target) {
  const folder = await info(target);
  if (!folder) return {exists: false, files: new Map()};
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw new Error('The month destination must be a regular folder.');
  const path = join(target, stateFile);
  if (!(await info(path))) {
    if ((await readdir(target)).length) throw new Error('The destination month already contains files from another export. Choose a separate finished archive folder.');
    return {exists: true, files: new Map()};
  }
  const state = await json(path);
  if (state?.version !== 1 || !Array.isArray(state.files)) throw new Error('Invalid finalized archive index.');
  const files = new Map();
  const names = new Set();
  for (const item of state.files) {
    if (!mediaName.test(item?.sourceName) || !mediaName.test(item.filename) ||
        !digestPattern.test(item.sourceDigest) || !digestPattern.test(item.outputDigest) ||
        (item.priorDigest != null && !digestPattern.test(item.priorDigest)) ||
        typeof item.caption !== 'string' || names.has(item.filename.toLowerCase()) || files.has(item.sourceName)) {
      throw new Error('Invalid finalized archive entry.');
    }
    names.add(item.filename.toLowerCase());
    files.set(item.sourceName, item);
  }
  return {exists: true, files};
}

async function outputName(target, reserved, sourceName) {
  const extension = extname(sourceName);
  const stem = basename(sourceName, extension);
  const timestamp = stem.slice(0, 16);
  const format = extension === '.ts' ? '.mp4' : extension;
  for (let suffix = 1; ; suffix++) {
    const name = (suffix === 1 ? stem : timestamp + '-' + String(suffix).padStart(2, '0')) + format;
    if (!reserved.has(name.toLowerCase()) && !(await info(join(target, name)))) return name;
  }
}

async function planFiles(month, target, previous) {
  const reserved = new Set([...previous.values()].map(item => item.filename.toLowerCase()));
  const plan = [];
  for (const item of month.items) {
    const prior = previous.get(item.sourceName);
    const filename = prior?.filename || await outputName(target, reserved, item.sourceName);
    reserved.add(filename.toLowerCase());
    const currentDigest = prior ? await fingerprint(join(target, filename)) : null;
    if (currentDigest && currentDigest !== prior.outputDigest && currentDigest !== prior.priorDigest) {
      throw new Error(filename + ' was edited in the finished archive. Finalizing would replace those edits.');
    }
    const unchanged = Boolean(prior && currentDigest === prior.outputDigest &&
      item.sourceDigest === prior.sourceDigest && item.date === prior.date && item.time === prior.time &&
      item.caption === prior.caption);
    plan.push({...item, filename, currentDigest, unchanged});
  }
  return plan;
}

async function prepareMedia(month, work, changed, tools) {
  for (const item of changed) {
    const source = join(month.directory, item.sourceName);
    const output = join(work, item.filename);
    if (extname(item.sourceName) === '.ts') {
      const transport = join(work, item.sourceName);
      await copyFile(source, transport);
      if (await fingerprint(transport) !== item.sourceDigest) throw new Error(item.sourceName + ' changed during finalization.');
      try {
        tools.run(tools.ffmpeg, ['-nostdin', '-v', 'error', '-n', '-i', transport, '-map', '0:v:0', '-map', '0:a?',
          '-c', 'copy', '-movflags', '+faststart', output], work);
      } catch {
        throw new Error('FFmpeg could not remux ' + item.sourceName + ' to MP4.');
      }
      await unlink(transport);
    } else {
      await copyFile(source, output);
      if (await fingerprint(output) !== item.sourceDigest) throw new Error(item.sourceName + ' changed during finalization.');
    }
  }
  await applyMetadata(work, changed, tools.exiftool, tools.run);
  await unlink(join(work, 'brightwheel-tags.json'));
  await unlink(join(work, 'brightwheel-files.args'));
}

async function monthLock(archive, month) {
  const path = join(archive, '.brightwheel-' + month + '.lock');
  let handle;
  try {
    handle = await open(path, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const contents = await readFile(path, 'utf8');
    const pid = Number(contents);
    if (!(pid > 0 && Number.isSafeInteger(pid))) throw new Error('This month has a finalization lock. Close other runs and retry.');
    try {
      process.kill(pid, 0);
    } catch (probe) {
      if (probe.code !== 'ESRCH') throw probe;
      await unlink(path);
      handle = await open(path, 'wx');
    }
    if (!handle) throw new Error('This month is already being finalized.');
  }
  try {
    await handle.writeFile(String(process.pid), 'utf8');
  } finally {
    await handle.close();
  }
  return () => unlink(path);
}

export async function finalizeMonth({month, destination, exiftool = 'exiftool', ffmpeg = 'ffmpeg',
  preview = false, run = nativeRun, progress = () => {}}) {
  const requestedArchive = resolve(destination);
  if (isWithin(month.directory, requestedArchive) || isWithin(requestedArchive, month.directory)) {
    throw new Error('Choose a finished archive folder separate from the Chrome staging folder.');
  }
  if (!preview) await mkdir(requestedArchive, {recursive: true});
  const archive = await info(requestedArchive) ? await realpath(requestedArchive) : requestedArchive;
  if (isWithin(month.directory, archive) || isWithin(archive, month.directory)) {
    throw new Error('The staging and finished folders resolve to the same location tree.');
  }
  const target = join(archive, month.month);
  const release = preview ? null : await monthLock(archive, month.month);
  let work;
  try {
    const previous = await openState(target);
    const plan = await planFiles(month, target, previous.files);
    const changed = plan.filter(item => !item.unchanged);
    const remux = changed.filter(item => extname(item.sourceName) === '.ts').length;
    const result = {target, updated: changed.length, existing: plan.length - changed.length, remux};
    if (preview) return result;
    const records = new Map(previous.files);
    if (changed.length) {
      const checkTool = (executable, flag, install) => {
        try { run(executable, [flag], archive); } catch { throw new Error(install); }
      };
      checkTool(exiftool, '-ver', 'ExifTool is required. Run: winget install --exact --id OliverBetz.ExifTool');
      if (remux) checkTool(ffmpeg, '-version', 'This month contains .ts videos. Run: winget install --exact --id Gyan.FFmpeg');
      const parent = dirname(archive);
      if (parent === archive) throw new Error('Choose a dedicated archive folder instead of the drive root.');
      work = await mkdtemp(join(parent, '.brightwheel-finalize-'));
      progress('Preparing and verifying ' + changed.length + ' file(s)…');
      await prepareMedia(month, work, changed, {exiftool, ffmpeg, run});
      for (const item of changed) {
        const {currentDigest, unchanged, ...record} = item;
        record.outputDigest = await fingerprint(join(work, record.filename));
        if (!record.outputDigest) throw new Error('Missing verified output: ' + record.filename);
        records.set(item.sourceName, {...record, priorDigest: currentDigest});
      }
    }
    const ordered = [...records.values()].sort((a, b) => a.filename.localeCompare(b.filename));
    const state = files => JSON.stringify({version: 1, files}, null, 2);
    const completed = ordered.map(({priorDigest, ...record}) => record);
    if (!previous.exists) {
      await writeFile(join(work, stateFile), state(completed), 'utf8');
      await writeFile(join(work, 'captions.csv'), captionsCsv(completed), 'utf8');
      await rename(work, target);
      work = null;
    } else {
      if (changed.length) await atomicText(target, stateFile, state(ordered));
      for (const item of changed) {
        const output = join(target, item.filename);
        if (await fingerprint(output) !== item.currentDigest) throw new Error('The finished file changed during finalization: ' + item.filename);
        await rename(join(work, item.filename), output);
      }
      await atomicText(target, 'captions.csv', captionsCsv(completed));
      await atomicText(target, stateFile, state(completed));
    }
    return result;
  } finally {
    try {
      if (work && dirname(work) === dirname(archive) && basename(work).startsWith('.brightwheel-finalize-')) {
        await rm(work, {recursive: true, force: true});
      }
    } finally {
      await release?.();
    }
  }
}
