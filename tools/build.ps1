# Builds dist\Unfold (Unfold.exe + web\ + lib\libmpv-2.dll). Requires Rust (rustup) and lib\libmpv-2.dll (tools\fetch_libmpv.ps1)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot)
if (-not (Test-Path lib\libmpv-2.dll)) { throw "lib\libmpv-2.dll missing: .\tools\fetch_libmpv.ps1" }
# libmpv is GPL: the downloads carry the licence and name the source of exactly this build
$tag = [regex]::Match((Get-Content tools\fetch_libmpv.ps1 -Raw), '\$tag = "(\d+)"').Groups[1].Value
if (-not $tag -or (Get-Content licenses\libmpv.txt -Raw) -notmatch $tag) { throw "licenses\libmpv.txt does not describe libmpv release $tag" }
$cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
if (-not $cargo) { $cargo = "$env:USERPROFILE\.cargo\bin\cargo.exe" }
& $cargo build --release
if ($LASTEXITCODE) { throw "cargo build failed" }
if (Test-Path dist\Unfold) { Remove-Item -Recurse -Force dist\Unfold }
New-Item -ItemType Directory dist\Unfold\lib | Out-Null
Copy-Item target\release\Unfold.exe dist\Unfold\
Copy-Item lib\libmpv-2.dll dist\Unfold\lib\
Copy-Item licenses\GPL-3.0.txt dist\Unfold\lib\
Copy-Item licenses\libmpv.txt dist\Unfold\lib\
Copy-Item web dist\Unfold\web -Recurse
Copy-Item LICENSE dist\Unfold\LICENSE.txt
Write-Host "Done: dist\Unfold\Unfold.exe"
