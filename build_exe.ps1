<#
.SYNOPSIS
  Build dist\ImmuneZero3D.exe: the whole game (built frontend) + FastAPI backend + all 5 swarm
  engines (PyTorch CPU, OpenVINO FP32 / INT8 / FP16 iGPU / NPU-or-AUTO) in one offline executable.

.DESCRIPTION
  1. builds frontend\dist (no VITE_API_BASE: the page talks to the server that serves it)
  2. creates .venv-pkg with pinned packages + CPU-only PyTorch (no CUDA DLLs bundled)
  3. runs PyInstaller --onefile, bundling frontend\dist, the trained policy and the 3 OpenVINO IRs

  Needs: Python 3.11 (py launcher), Node/npm, and trained models in ml\models
  (ml.train_rl + ml.export_openvino). Usage:  powershell -ExecutionPolicy Bypass -File build_exe.ps1
#>
param(
    [string]$PythonVersion = "3.11",
    [string]$TorchVersion = "2.14.1",
    [switch]$SkipFrontend
)
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
Set-Location $Root

function Step($msg) { Write-Host "`n=== $msg" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" } }

# --- 0. inputs
$models = Join-Path $Root "ml\models"
$need = @("swarm_policy.pt", "ov_fp32\model.xml", "ov_fp32\model.bin", "ov_fp16\model.xml", "ov_fp16\model.bin", "ov_int8\model.xml", "ov_int8\model.bin")
foreach ($f in $need) {
    if (-not (Test-Path (Join-Path $models $f))) { throw "missing ml\models\$f - run ml.train_rl and ml.export_openvino first" }
}

# --- 1. frontend
if (-not $SkipFrontend) {
    Step "Building frontend (frontend\dist)"
    Remove-Item Env:VITE_API_BASE -ErrorAction SilentlyContinue
    Remove-Item Env:VITE_WS_URL -ErrorAction SilentlyContinue
    if (-not (Test-Path "frontend\node_modules")) { npm --prefix frontend ci; Check "npm ci" }
    npm --prefix frontend run build; Check "npm run build"
}
if (-not (Test-Path "frontend\dist\index.html")) { throw "frontend\dist\index.html missing" }

# --- 2. packaging venv (CPU-only torch)
$venv = Join-Path $Root ".venv-pkg"
$py = Join-Path $venv "Scripts\python.exe"
if (-not (Test-Path $py)) {
    Step "Creating .venv-pkg (Python $PythonVersion)"
    py -$PythonVersion -m venv $venv; Check "venv"
}
Step "Installing pinned packages + CPU-only torch==$TorchVersion"
& $py -m pip install --upgrade pip --quiet; Check "pip upgrade"
& $py -m pip install "torch==$TorchVersion" --index-url https://download.pytorch.org/whl/cpu --quiet; Check "torch (cpu) install"
& $py -m pip install -r (Join-Path $Root "requirements-exe.txt") --quiet; Check "requirements-exe install"
& $py -c "import torch, sys; assert torch.version.cuda is None, 'CUDA torch in .venv-pkg'; print('torch', torch.__version__, '(CPU-only)')"; Check "CPU-only torch check"

# --- 3. PyInstaller
Step "PyInstaller --onefile"
$sep = ";"
$data = @(
    "$Root\frontend\dist${sep}frontend\dist",
    "$models\swarm_policy.pt${sep}ml\models",
    "$models\ov_fp32${sep}ml\models\ov_fp32",
    "$models\ov_fp16${sep}ml\models\ov_fp16",
    "$models\ov_int8${sep}ml\models\ov_int8"
)
if (Test-Path "$Root\docs\benchmarks.csv") { $data += "$Root\docs\benchmarks.csv${sep}docs" }
$pyiArgs = @(
    "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile", "--console",
    "--name", "ImmuneZero3D",
    "--distpath", "$Root\dist", "--workpath", "$Root\build\pyinstaller", "--specpath", "$Root\build",
    "--paths", $Root,
    "--collect-all", "openvino",
    "--collect-submodules", "uvicorn",
    "--collect-submodules", "websockets",
    "--hidden-import", "backend.intel_swarm",
    "--hidden-import", "ml.grid_encoder",
    "--hidden-import", "ml.model",
    "--exclude-module", "tkinter",
    "--exclude-module", "matplotlib",
    "--exclude-module", "nncf",
    "--exclude-module", "onnx",
    "--exclude-module", "gymnasium",
    "--exclude-module", "pytest",
    "--exclude-module", "IPython"
)
foreach ($d in $data) { $pyiArgs += @("--add-data", $d) }
$pyiArgs += "$Root\launcher.py"
& $py @pyiArgs; Check "PyInstaller"

$exe = Join-Path $Root "dist\ImmuneZero3D.exe"
if (-not (Test-Path $exe)) { throw "dist\ImmuneZero3D.exe was not produced" }
$size = (Get-Item $exe).Length
Step ("Built {0}  -  {1:N0} bytes ({2:N1} MB)" -f $exe, $size, ($size / 1MB))
