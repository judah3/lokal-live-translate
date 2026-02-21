param(
  [switch]$SkipPython,
  [switch]$SkipAudio
)

$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path "$PSScriptRoot\.."
$runtimeRoot = Join-Path $repoRoot "electron-app\build-runtime"
$pythonRuntimeDir = Join-Path $runtimeRoot "python-engine"
$audioRuntimeDir = Join-Path $runtimeRoot "audio-service"
$sourcePythonDir = Join-Path $repoRoot "python-engine"
$sourceAudioProj = Join-Path $repoRoot "audio-service-csharp\src\AudioCaptureService.csproj"

Write-Host "Preparing runtime directory..."
if (Test-Path $runtimeRoot) {
  Remove-Item -Recurse -Force $runtimeRoot
}
New-Item -ItemType Directory -Path $pythonRuntimeDir | Out-Null
New-Item -ItemType Directory -Path $audioRuntimeDir | Out-Null

if (-not $SkipPython) {
  Write-Host "[Python] Copying engine source..."
  Copy-Item -Recurse -Force (Join-Path $sourcePythonDir "app") (Join-Path $pythonRuntimeDir "app")

  $venvPython = Join-Path $pythonRuntimeDir ".venv\Scripts\python.exe"
  Write-Host "[Python] Creating runtime venv..."
  python -m venv (Join-Path $pythonRuntimeDir ".venv")
  & $venvPython -m pip install --upgrade pip
  & $venvPython -m pip install $sourcePythonDir
}

if (-not $SkipAudio) {
  Write-Host "[Audio] Publishing self-contained service..."
  dotnet publish $sourceAudioProj `
    -c Release `
    -r win-x64 `
    --self-contained true `
    /p:PublishSingleFile=true `
    /p:IncludeNativeLibrariesForSelfExtract=true `
    -o $audioRuntimeDir
}

Write-Host "Runtime prepared at: $runtimeRoot"
