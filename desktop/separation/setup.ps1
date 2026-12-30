# Bootstrap only when explicitly run by the user. Runtime itself has no network calls.
param([string]$Destination = "$env:LOCALAPPDATA\TUNO\vocal-runtime")
$ErrorActionPreference = 'Stop'
$model = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'model.json') | ConvertFrom-Json
if ([IO.Path]::GetFullPath($Destination) -split '[\\/]' -contains '.benchmark-cache') { throw 'Choose a production runtime directory outside the development cache.' }
python -I -c "import sys, struct; sys.exit(0 if sys.version_info >= (3,11) and struct.calcsize('P') == 8 else 1)"
if ($LASTEXITCODE) { throw 'Use 64-bit Python 3.11 or newer (3.13 recommended).' }
Get-Command ffmpeg -ErrorAction Stop | Out-Null
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$Destination = (Resolve-Path -LiteralPath $Destination).Path
$venv = Join-Path $Destination 'env'
python -m venv $venv
if ($LASTEXITCODE) { throw 'Python venv failed' }
& (Join-Path $venv 'Scripts/python.exe') -m pip install 'numpy==2.4.4' 'onnxruntime==1.23.2'
if ($LASTEXITCODE) { throw 'Runtime setup failed' }
$out = Join-Path $Destination $model.filename
if (!(Test-Path -LiteralPath $out) -or (Get-FileHash -LiteralPath $out).Hash -ne $model.sha256) {
    $partial = Join-Path $Destination ([guid]::NewGuid().ToString() + '.part')
    try {
        Invoke-WebRequest -Uri $model.url -OutFile $partial
        if ((Get-FileHash -LiteralPath $partial).Hash -ne $model.sha256) {throw 'Model SHA-256 mismatch'}
        Move-Item -LiteralPath $partial -Destination $out -Force
    } finally { if (Test-Path -LiteralPath $partial) {Remove-Item -LiteralPath $partial} }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'NOTICE.txt') -Destination (Join-Path $Destination 'UVR-NOTICE.txt') -Force
[Environment]::SetEnvironmentVariable('TUNO_SEPARATION_HOME',$Destination,'User')
$env:TUNO_SEPARATION_HOME = $Destination
Write-Host 'Ready. Restart TUNO to load the local vocal runtime.'
