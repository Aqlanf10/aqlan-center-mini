$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$dir = Join-Path ([IO.Path]::GetTempPath()) ('ceph-synthetic-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $dir
$pins = Join-Path $dir 'Pins.cs'
[IO.File]::WriteAllText($pins, 'static class Pins { public const string Batch="", Anchors="", Snapshot=""; }')
$exe = Join-Path $dir 'Check.exe'
$ui = Join-Path $PSScriptRoot 'Teach.cs'
$fit = Join-Path $PSScriptRoot 'Personal.cs'
& $compiler /nologo /target:exe /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll /out:$exe $ui $fit $pins
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed' }
& $exe --test
if ($LASTEXITCODE -ne 0) { throw 'Synthetic test failed' }
Write-Output 'Synthetic checks passed'
