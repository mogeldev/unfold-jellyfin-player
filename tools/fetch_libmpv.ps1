# Downloads libmpv-2.dll (Windows x64) from a pinned shinchiro/mpv-winbuild-cmake release into lib\ and checks its SHA-256.
# shortcut: upstream keeps only ~2 months of releases; when this tag is gone, update $tag and $sha256 (the release API's "digest") and licenses\libmpv.txt.
# Needs 7-Zip (7z.exe on PATH or in Program Files) because the archive uses the BCJ2 filter.
$ErrorActionPreference = "Stop"
$lib = Join-Path (Split-Path $PSScriptRoot) "lib"
$7z = (Get-Command 7z -ErrorAction SilentlyContinue).Source
if (-not $7z) { $7z = @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if (-not $7z) { throw "7-Zip not found (winget install 7zip.7zip)" }
$tag = "20261210"
$sha256 = "9f7cb0c52e4e1297aa5ab2e33fe59273b81646a8d93b9361042d8d4c875d3af5"
$rel = Invoke-RestMethod "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/tags/$tag" -Headers @{ "User-Agent" = "unfold" }
$asset = $rel.assets | Where-Object { $_.name -match '^mpv-dev-x86_64-\d.*\.7z$' } | Select-Object -First 1
Write-Host "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("unfold-mpv-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
    $arc = Join-Path $tmp $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $arc
    if ((Get-FileHash $arc -Algorithm SHA256).Hash -ne $sha256) { throw "SHA-256 mismatch for $($asset.name)" }
    & $7z x -y "-o$tmp" $arc libmpv-2.dll -r | Out-Null
    if ($LASTEXITCODE) { throw "7-Zip failed" }
    $dll = Get-ChildItem $tmp -Recurse -Filter libmpv-2.dll | Select-Object -First 1
    New-Item -ItemType Directory -Force $lib | Out-Null
    Copy-Item $dll.FullName (Join-Path $lib "libmpv-2.dll") -Force
} finally { Remove-Item -Recurse -Force $tmp }
Write-Host "OK -> $lib\libmpv-2.dll"
