import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {finalizeMonth, inspectMonth} from './month.mjs';

const sourceDialog = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = 'Select archive-index.json in the Brightwheel staging month'
$dialog.Filter = 'Brightwheel staging index|archive-index.json'
$dialog.CheckFileExists = $true
$dialog.InitialDirectory = $env:BRIGHTWHEEL_PICKER_PATH
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.FileName }
`;
const destinationDialog = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Select or create the parent folder for finished Brightwheel months'
$dialog.SelectedPath = $env:BRIGHTWHEEL_PICKER_PATH
$dialog.ShowNewFolderButton = $true
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath }
`;

function pick(script, initialPath) {
  if (process.platform !== 'win32') throw new Error('Pass --source and --archive when running outside Windows.');
  return execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-STA', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true,
    env: {...process.env, BRIGHTWHEEL_PICKER_PATH: initialPath},
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function main() {
  const {values: options} = parseArgs({options: {
    source: {type: 'string'}, archive: {type: 'string'}, exiftool: {type: 'string'}, ffmpeg: {type: 'string'},
    preview: {type: 'boolean'}, 'change-destination': {type: 'boolean'}, help: {type: 'boolean'},
  }});
  if (options.help) {
    console.log('Finalize Brightwheel Month [--source YYYY-MM-folder] [--archive finished-parent] [--preview]\n' +
      'Optional: --change-destination, --exiftool PATH, --ffmpeg PATH.');
    return;
  }
  const interactive = !options.source;
  const settingsPath = join(process.env.LOCALAPPDATA || homedir(), 'Brightwheel Monthly Archive', 'finalizer.json');
  let settings = {};
  if (interactive) {
    try { settings = JSON.parse(await readFile(settingsPath, 'utf8')); } catch { /* First run or unavailable settings. */ }
  }
  const indexFile = interactive ? pick(sourceDialog, settings.stagingParent || homedir()) : null;
  if (interactive && !indexFile) return;
  const month = await inspectMonth(options.source || dirname(indexFile));
  const destination = options.archive ||
    (!options['change-destination'] && settings.archive) || pick(destinationDialog, homedir());
  if (!destination) return;
  const result = await finalizeMonth({
    month, destination, preview: options.preview, exiftool: options.exiftool, ffmpeg: options.ffmpeg,
    progress: message => console.log(message),
  });
  if (interactive && !options.preview) {
    try {
      await mkdir(dirname(settingsPath), {recursive: true});
      await writeFile(settingsPath, JSON.stringify({archive: resolve(destination), stagingParent: dirname(month.directory)}), 'utf8');
    } catch {
      console.error('The month was saved. The folder preference could not be saved for next time.');
    }
  }
  console.log((options.preview ? 'Preview' : 'Finished') + ' · ' + result.updated +
    (options.preview ? ' to finalize, ' : ' finalized, ') + result.existing + ' already verified.');
  if (result.remux) console.log(result.remux + ' TS clip(s) ' + (options.preview ? 'would be remuxed' : 'remuxed') + ' to MP4.');
  console.log(result.target);
}

try {
  await main();
} catch (error) {
  console.error('Finalizer stopped. ' + error.message);
  process.exitCode = 1;
}
