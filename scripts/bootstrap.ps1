param(
  [string]$Python = "python"
)

$ErrorActionPreference = "Stop"

Write-Host "[1/3] Installing Electron dependencies..."
Push-Location "$PSScriptRoot\..\electron-app"
npm install
Pop-Location

Write-Host "[2/3] Installing Python engine dependencies..."
Push-Location "$PSScriptRoot\..\python-engine"
if (-not (Test-Path .venv)) {
  & $Python -m venv .venv
}
. .\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -e .
Pop-Location

Write-Host "[3/3] Restoring C# dependencies..."
Push-Location "$PSScriptRoot\..\audio-service-csharp\src"
dotnet restore
Pop-Location

Write-Host "Bootstrap complete."
