# Brightwheel Monthly Archive

Save one month of Brightwheel photos, videos, and captions at a time in desktop Chrome. The extension reads your open Brightwheel feed and requests media from the Brightwheel CDN. The files and archive index stay in the folder you choose.

Brightwheel’s [terms](https://mybrightwheel.com/terms/) restrict automated scraping. Check with Brightwheel before using the automated scan on its service.

## Install

In desktop Chrome, open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the repository's extension folder that directly contains `manifest.json`. Disable earlier copies of the extension so you can find **Brightwheel Monthly Archive** v1.3.2 in Chrome’s extensions menu.

The Windows finalizer needs Node.js and [ExifTool](https://exiftool.org/). With Node.js already installed, run this once in Windows Terminal.

```powershell
winget install --exact --id OliverBetz.ExifTool
```

If the staging month contains `.ts` clips, install [FFmpeg](https://ffmpeg.org/download.html) as well. The finalizer copies the streams into MP4 files without re-encoding.

```powershell
winget install --exact --id Gyan.FFmpeg
```

If Windows cannot find a tool after installation, reopen the launcher or pass its full executable path with `--exiftool` or `--ffmpeg`.

## Archive each month

1. Open your child’s **Feed** in regular desktop Chrome and set **Action type** to **Photo**.
2. In the extension, choose the **Archive month**. Use a Brightwheel **Date range** that covers the dates displayed in the extension. For April 2025, the feed can show April 1–30 and the extension will save only April 2–30. Dates with no posts are fine. If the Brightwheel filter covers only part of the month, the extension reports the overlap and saves the posts it finds there.
3. Click **Scan filtered feed**. Check the counts and expand the local preview if any posts need review. Compare the first and last dates with the feed.
4. Click **Choose staging folder and save**. Use the same staging parent folder each month. The extension creates a child folder such as `2025-05` automatically.
5. Keep the month and date range. Switch Brightwheel’s **Action type** to **Video**, then scan and save to the same staging parent folder. If prompted, select **Videos** in the extension as well.
6. Double-click **Finalize Brightwheel Month.cmd** in the extension folder. Select the staging month’s `archive-index.json`. On the first run, choose a separate finished archive parent folder such as `C:\path\to\Brightwheel Archive`. Windows remembers your choice for later runs. The finished `2025-05` folder includes copies of tagged media and its own `captions.csv`.

April 2025 starts on April 2. Other past months use the full calendar month. The current month ends today in Pacific time. To pick up new media or resume a run after closing the side panel, scan again and select the same parent folder.

## Retry during a download run

The extension automatically retries temporary download and file-write failures once when the main save pass finishes. The results show how many recovered and list any remaining failed dates, times, and reasons. Keep the side panel open and click **Retry failed downloads** to try just those items using the same staging folder. If an item has an expired or denied link, open or refresh the listed day in Brightwheel first, then retry to pick up its fresh link. Downloads that already succeeded stay out of the retry queue. The extension also removes the known repeated Brightwheel image-link line when saving captions.

## Inside each month folder

- Photos and videos such as `2025-05-06_15-09.jpg` and `2025-05-06_15-09.mp4` or `2025-05-06_15-09.ts`. The date and time come from the feed. Same-minute files of the same format get suffixes such as `-02`.
- `captions.csv`. One row per saved file, with its filename, feed date, time, and caption. A post without a caption has a blank caption field. Adding videos to an existing corrected photo archive keeps the photo rows.
- `archive-index.json`. Keep this alongside the media for duplicate checks and recovery after interrupted downloads. It holds the exact extracted captions and file fingerprints. Signed links are used during the run and kept out of the archive files.

Videos save as one local file per clip. Chrome can save a direct MP4 or a compatible fragmented MP4 stream as `.mp4`. A compatible MPEG transport stream saves as `.ts`, which you can open in VLC. The extension reports streams it cannot assemble, including encrypted streams, layouts with separate audio and video, or expired download links.

The extension flags posts with unreadable dates, times, or photo links, and shows when a scan stops before detecting the end of the results. Compare what it found with the feed before treating a month as complete.

## Finalized media

The finalizer checks the staging fingerprints and reads the exact captions from `archive-index.json`. It writes Brightwheel’s posted date and Pacific offset to EXIF/XMP for photos or QuickTime/XMP for MP4. GIFs use XMP. It writes embedded captions when they exist, verifies the metadata, and preserves the staging downloads. Keep `finalized-index.json` beside the finished files so you can rerun a month after adding more media. The tool protects finished files that you edited separately.

To preview or change the archive path, open Windows Terminal in this folder. Replace the example paths with your month and parent folder.

```powershell
node .\finalize\finalize.mjs --source 'C:\path\to\staging\2025-05' --archive 'C:\path\to\Brightwheel Archive' --preview
node .\finalize\finalize.mjs --change-destination
```

## Google Drive and Google Photos

1. In Google Drive for desktop, open **Settings → Preferences → Folders from your computer → Add folder**. Select the **finished archive parent**, then **Sync with Google Drive**. The folder stays on disk and appears under **Computers** on Drive. You can use **Stream files** for My Drive. Folder sync mirrors edits and deletions. If you prefer independent copies, manually copy finished months into My Drive.
2. At [Google Photos](https://photos.google.com), try a tagged photo and clip first. Check the dates and the Info panel. The Photos Description field may need manual entry even when the caption is embedded. Add the finished photos and videos to your family album after verifying the sample. Drive and Photos copies each use account storage.

## Correct an earlier May 2025 export

Load this version from the extracted folder and disable the earlier monthly extension to make it easy to find the correct one. Scan May again and look for dates such as May 29 and May 31 in **Photos ready by date**. Save into a fresh parent folder to keep the corrected May export separate from the earlier files.

## Repair an older nested April export

From the repository root in PowerShell, preview the repair against the outer `2025-04` staging folder. Add `--apply` to move nested videos into that month, merge the index and caption CSV, and remove the known repeated image-link line. The original index and captions are retained in a sibling backup directory.

```powershell
node .\tools\april-repair\repair.mjs --month 'C:\path\to\staging\2025-04'
```

## Optional Windows Explorer dates

Explorer may show the download time in its **Date** column. If you want to sort by Brightwheel's post time in Explorer, open PowerShell in the extension folder and run the included script against a verified month folder. It reads `captions.csv` and previews how many files can be updated.

```powershell
.\Set-ArchiveDates.ps1 -MonthFolder 'C:\path\to\archive\2025-05'
```

Run the same command with `-Apply` to set the files’ **Date modified** to the feed timestamp. Then use Explorer’s **Date modified** column. This updates Windows file metadata without changing the image bytes or their embedded camera dates.

## Development tests

Run `npm test` from the repository root on Windows with Node.js 24 or later and Chrome installed. If Chrome is installed elsewhere, set `BRIGHTWHEEL_CHROME` to the full path of `chrome.exe`. The tests use synthetic feed and archive data and do not sign in to Brightwheel. Real metadata finalization still requires ExifTool and, for TS video, FFmpeg.
