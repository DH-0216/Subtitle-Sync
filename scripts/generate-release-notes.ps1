param(
    [string]$Tag = "v2.4.4",
    [string]$Title = "",
    [string]$OutputPath = "dist/RELEASE_NOTES.md",
    [string]$ChecksumPath = "dist/SHA256SUMS.txt",
    [string]$Repo = "DH-0216/Subtitle-Sync"
)

$ErrorActionPreference = "Stop"

function Format-CommitSummary {
    param([string]$Subject)
    $clean = $Subject -replace '^(?:feat|feature|enhancement|fix|bug|perf|refactor|docs|documentation|chore|build|ci)(?:\([^)]*\))?:\s*', ''
    $clean = $clean.Trim()
    if ($clean.Length -gt 1) {
        return $clean.Substring(0, 1).ToUpper() + $clean.Substring(1)
    }
    return $clean
}

$checksumContent = ""
if (Test-Path $ChecksumPath) {
    $checksumContent = (Get-Content $ChecksumPath -Raw).Trim()
}

$heading = if ($Title) { $Title } else { "Subtitle Sync $Tag" }

# Resolve previous tag and collect commits for detailed release notes
$prevTag = ""
try {
    $targetRef = (git rev-parse --verify "refs/tags/$Tag" 2>$null)
    if ($targetRef) {
        $prevTag = (git describe --tags --abbrev=0 "$Tag^" 2>$null)
    } else {
        $prevTag = (git describe --tags --abbrev=0 2>$null)
    }
    if ($prevTag) { $prevTag = $prevTag.Trim() }
} catch {}

$features = [System.Collections.Generic.List[string]]::new()
$fixes = [System.Collections.Generic.List[string]]::new()
$improvements = [System.Collections.Generic.List[string]]::new()
$maintenance = [System.Collections.Generic.List[string]]::new()

try {
    $endRef = if (git rev-parse --verify "refs/tags/$Tag" 2>$null) { $Tag } else { "HEAD" }
    $range = if ($prevTag) { "$prevTag..$endRef" } else { $endRef }
    $rawLog = (git log $range --no-merges --format="%s" 2>$null)
    foreach ($line in $rawLog) {
        $msg = "$line".Trim()
        if (-not $msg -or $msg -match '^Merge ') { continue }

        $summary = Format-CommitSummary -Subject $msg
        if ($summary -match '^Update version to ') { continue }
        if ($msg -match '^(?:feat|feature|enhancement)(?:\([^)]*\))?:') {
            if (-not $features.Contains($summary)) { $features.Add($summary) }
        } elseif ($msg -match '^(?:fix|bug)(?:\([^)]*\))?:') {
            if (-not $fixes.Contains($summary)) { $fixes.Add($summary) }
        } elseif ($msg -match '^(?:perf|refactor)(?:\([^)]*\))?:') {
            if (-not $improvements.Contains($summary)) { $improvements.Add($summary) }
        } elseif ($msg -notmatch '^Update app_preview\.png$') {
            if (-not $maintenance.Contains($summary)) { $maintenance.Add($summary) }
        }
    }
} catch {
    Write-Host "Could not parse git commits for changelog."
}

$sb = [System.Text.StringBuilder]::new()
[void]$sb.AppendLine("## $heading 🎉")
[void]$sb.AppendLine()
[void]$sb.AppendLine("Fast, offline subtitle synchronization tool powered by FFmpeg and Whisper.")
[void]$sb.AppendLine()

if ($features.Count -gt 0 -or $fixes.Count -gt 0 -or $improvements.Count -gt 0 -or $maintenance.Count -gt 0) {
    [void]$sb.AppendLine("### ✨ What's New & Improved")
    if ($features.Count -gt 0) {
        [void]$sb.AppendLine("- **🚀 Features & Enhancements**:")
        foreach ($item in $features) { [void]$sb.AppendLine("  - $item") }
    }
    if ($fixes.Count -gt 0) {
        [void]$sb.AppendLine("- **🐛 Bug Fixes**:")
        foreach ($item in $fixes) { [void]$sb.AppendLine("  - $item") }
    }
    if ($improvements.Count -gt 0) {
        [void]$sb.AppendLine("- **⚡ Improvements & Refactoring**:")
        foreach ($item in $improvements) { [void]$sb.AppendLine("  - $item") }
    }
    if ($maintenance.Count -gt 0) {
        [void]$sb.AppendLine("- **🧰 Maintenance & Build**:")
        foreach ($item in $maintenance) { [void]$sb.AppendLine("  - $item") }
    }
    [void]$sb.AppendLine()
}

[void]$sb.AppendLine("### 📦 Downloads & Assets")

if ($Repo) {
    $baseUrl = "https://github.com/$Repo/releases/download/$Tag"
    [void]$sb.AppendLine("- **Windows Installer**: [SubtitleSync-Setup.exe]($baseUrl/SubtitleSync-Setup.exe) *(Recommended)*")
    [void]$sb.AppendLine("- **Portable Version**: [SubtitleSync-Portable.exe]($baseUrl/SubtitleSync-Portable.exe) *(No installation required)*")
} else {
    [void]$sb.AppendLine('- **Windows Installer**: `SubtitleSync-Setup.exe` *(Recommended)*')
    [void]$sb.AppendLine('- **Portable Version**: `SubtitleSync-Portable.exe` *(No installation required)*')
}
[void]$sb.AppendLine()

if ($checksumContent) {
    [void]$sb.AppendLine("### 🔒 Checksums (SHA256)")
    [void]$sb.AppendLine('```text')
    [void]$sb.AppendLine($checksumContent)
    [void]$sb.AppendLine('```')
    [void]$sb.AppendLine()
}

if ($Repo -and $prevTag) {
    [void]$sb.AppendLine("---")
    [void]$sb.AppendLine()
    [void]$sb.AppendLine("**Full Changelog**: https://github.com/$Repo/compare/$prevTag...$Tag")
}

$outDir = Split-Path $OutputPath -Parent
if ($outDir -and -not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

Set-Content -Path $OutputPath -Value $sb.ToString() -Encoding UTF8
Write-Host "Generated release notes template at: $OutputPath"
