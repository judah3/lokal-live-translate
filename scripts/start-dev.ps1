$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path "$PSScriptRoot\.."
$pythonEngineDir = Join-Path $repoRoot "python-engine"
$electronDir = Join-Path $repoRoot "electron-app"
$venvPython = Join-Path $pythonEngineDir ".venv\Scripts\python.exe"

if (-not (Test-Path $venvPython)) {
  Write-Host "Python venv not found. Running bootstrap..."
  & (Join-Path $repoRoot "scripts\bootstrap.ps1")
}

Push-Location $pythonEngineDir
$needsPythonDeps = $false
try {
  & $venvPython -c "import numpy, websockets, faster_whisper, transformers, torch, sentencepiece, langdetect" | Out-Null
} catch {
  $needsPythonDeps = $true
}

if ($needsPythonDeps) {
  Write-Host "Python dependencies missing. Installing..."
  & $venvPython -m pip install --upgrade pip
  & $venvPython -m pip install -e .
}
Pop-Location

Push-Location $electronDir
if (-not (Test-Path "node_modules")) {
  Write-Host "Electron dependencies missing. Installing..."
  npm install
}
npm run dev
Pop-Location
