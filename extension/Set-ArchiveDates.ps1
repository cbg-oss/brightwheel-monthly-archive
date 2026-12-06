[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$MonthFolder,

    [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$folder = Get-Item -LiteralPath $MonthFolder
if (-not $folder.PSIsContainer -or $folder.Name -notmatch '^\d{4}-(?:0[1-9]|1[0-2])$') {
    throw 'Choose the YYYY-MM folder created by the extension.'
}

$csvPath = Join-Path $folder.FullName 'captions.csv'
$pacific = [TimeZoneInfo]::FindSystemTimeZoneById('Pacific Standard Time')
$seenFiles = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$changed = 0
$skipped = 0

foreach ($row in Import-Csv -LiteralPath $csvPath) {
    $fileMatch = [regex]::Match([string]$row.filename, '^(?<date>\d{4}-\d{2}-\d{2})_(?<hour>\d{2})-(?<minute>\d{2})(?:-\d+)?\.(?:jpg|png|webp|gif|avif|heic|mp4|ts)$')
    if (-not $fileMatch.Success -or -not $row.filename.StartsWith($folder.Name + '-') -or
        $fileMatch.Groups['date'].Value -ne $row.feed_date -or
        ($fileMatch.Groups['hour'].Value + ':' + $fileMatch.Groups['minute'].Value) -ne $row.feed_time -or
        -not $seenFiles.Add($row.filename)) {
        $skipped++
        continue
    }

    $stamp = [DateTime]::MinValue
    $valid = [DateTime]::TryParseExact(
        ($row.feed_date + ' ' + $row.feed_time), 'yyyy-MM-dd HH:mm',
        [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$stamp
    )
    $path = Join-Path $folder.FullName $row.filename
    $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
    if (-not $valid -or $pacific.IsInvalidTime($stamp) -or $pacific.IsAmbiguousTime($stamp) -or
        -not $item -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $skipped++
        continue
    }

    if ($Apply) {
        [IO.File]::SetLastWriteTimeUtc($item.FullName, [TimeZoneInfo]::ConvertTimeToUtc($stamp, $pacific))
    }
    $changed++
}

if ($Apply) {
    Write-Output "Updated Date modified on $changed file(s). Skipped $skipped."
} else {
    Write-Output "Preview. Can update Date modified on $changed file(s). Would skip $skipped. Add -Apply to make the changes."
}
