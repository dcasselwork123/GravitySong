$ErrorActionPreference = "Stop"

function Assert-LastExit([string]$Step) {
  if ($LASTEXITCODE -ne 0) {
    throw "[singer setup] $Step failed (exit code $LASTEXITCODE). Fix the error and rerun this script."
  }
}
$SingerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BinDir = Join-Path $SingerDir "bin"
$PyDir = Join-Path $SingerDir "python"
$VenvDir = Join-Path $SingerDir ".venv"
$CacheDir = Join-Path $SingerDir ".cache"
$ModelsDir = Join-Path $SingerDir "models"
$VoicesDir = Join-Path $SingerDir "voices"
$RepoDir = Join-Path $SingerDir "SoulX-Singer"
$NltkDir = Join-Path $SingerDir "nltk_data"

New-Item -ItemType Directory -Force -Path $BinDir, $PyDir, $CacheDir, $ModelsDir, $VoicesDir, $NltkDir | Out-Null

$env:UV_PYTHON_INSTALL_DIR = $PyDir
$env:UV_CACHE_DIR = Join-Path $CacheDir "uv"
$env:HF_HOME = Join-Path $CacheDir "hf"
$env:TORCH_HOME = Join-Path $CacheDir "torch"
$env:NLTK_DATA = $NltkDir
$env:PIP_CACHE_DIR = Join-Path $CacheDir "pip"
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"

$UvExe = Join-Path $BinDir "uv.exe"
if (-not (Test-Path $UvExe)) {
  Write-Host "[singer setup] Downloading portable uv..."
  $uvZip = Join-Path $CacheDir "uv.zip"
  & curl.exe -fsSL -o $uvZip "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip"
  Assert-LastExit 'Download'
  Expand-Archive -Path $uvZip -DestinationPath $BinDir -Force
  Remove-Item $uvZip -Force
}

$PyExe = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $PyExe)) {
  Write-Host "[singer setup] Creating self-contained Python 3.10 venv inside tools/singer..."
  & $UvExe venv --python-preference only-managed -p 3.10 $VenvDir
  Assert-LastExit 'Creating Python environment'
}

Write-Host "[singer setup] Installing SoulX-Singer runtime dependencies + PyTorch 2.2.0 CUDA 11.8 (sm_61+)..."
& $UvExe pip install -p $PyExe --index-strategy unsafe-best-match --extra-index-url "https://download.pytorch.org/whl/cu118" `
  "torch==2.2.0+cu118" "torchaudio==2.2.0+cu118" `
  "numpy<2" "librosa==0.11.0" "soundfile" "omegaconf" "einops" `
  "rotary_embedding_torch" "transformers==4.41.2" "tqdm" "scipy" `
  "pyloudnorm" "ml_collections" "accelerate" "loralib" "g2p_en" "nltk" "huggingface_hub"
Assert-LastExit 'Installing Python dependencies'

if (-not (Test-Path (Join-Path $RepoDir "soulxsinger"))) {
  Write-Host "[singer setup] Cloning SoulX-Singer..."
  git clone --depth 1 "https://github.com/Soul-AILab/SoulX-Singer.git" $RepoDir
  Assert-LastExit 'Cloning SoulX-Singer'
}

$ModelPath = Join-Path $ModelsDir "model.pt"
if (-not (Test-Path $ModelPath) -or (Get-Item $ModelPath).Length -lt 2000000000) {
  Write-Host "[singer setup] Downloading SoulX-Singer model.pt (~2.8 GB)..."
  & curl.exe -fsSL -C - -o $ModelPath "https://huggingface.co/Soul-AILab/SoulX-Singer/resolve/main/model.pt"
  Assert-LastExit 'Download'
}

Write-Host "[singer setup] Downloading NLTK data for g2p_en..."
$CorporaDir = Join-Path $NltkDir "corpora"
$TaggersDir = Join-Path $NltkDir "taggers"
New-Item -ItemType Directory -Force -Path $CorporaDir, $TaggersDir | Out-Null
if (-not (Test-Path (Join-Path $CorporaDir "cmudict"))) {
  $z = Join-Path $CacheDir "cmudict.zip"
  & curl.exe -fsSL -o $z "https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/cmudict.zip"
  Assert-LastExit 'Download'
  Expand-Archive -Path $z -DestinationPath $CorporaDir -Force
  Remove-Item $z -Force
}
foreach ($tagger in @("averaged_perceptron_tagger", "averaged_perceptron_tagger_eng")) {
  if (-not (Test-Path (Join-Path $TaggersDir $tagger))) {
    $z = Join-Path $CacheDir "$tagger.zip"
    & curl.exe -fsSL -o $z "https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/taggers/$tagger.zip"
    Assert-LastExit 'Download'
    Expand-Archive -Path $z -DestinationPath $TaggersDir -Force
    Remove-Item $z -Force
  }
}

Write-Host "[singer setup] Preparing default English reference voices (female + male)..."
Copy-Item -Force (Join-Path $RepoDir "example\audio\en_prompt.mp3") (Join-Path $VoicesDir "female.mp3")
Copy-Item -Force (Join-Path $RepoDir "example\audio\en_prompt.json") (Join-Path $VoicesDir "female.json")
$PrepareVoicesPy = Join-Path $SingerDir "prepare_voices.py"
& $PyExe $PrepareVoicesPy --voices-dir $VoicesDir --cache-dir (Join-Path $CacheDir "voices") --soulx-dir $RepoDir --force --verify
Assert-LastExit 'Preparing English male reference voice'

Write-Host "[singer setup] Verifying PyTorch + CUDA + Whisper base cache..."
& $PyExe -c "import torch, torchaudio; print('torch:', torch.__version__, 'cuda:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'cpu'); x = torch.randn(4,4, device='cuda' if torch.cuda.is_available() else 'cpu'); print('matmul ok:', (x @ x).shape); from transformers import WhisperFeatureExtractor, WhisperModel; WhisperFeatureExtractor.from_pretrained('openai/whisper-base'); WhisperModel.from_pretrained('openai/whisper-base'); print('whisper-base cached ok')"
Assert-LastExit 'Verifying PyTorch and Whisper'

Write-Host "[singer setup] Done!"
