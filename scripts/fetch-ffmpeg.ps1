# ffmpeg を Tauri の sidecar として使える名前で src-tauri/binaries/ に配置する。
#
# 既定では gyan.dev のバージョン固定 zip をダウンロードし、公開 SHA-256 とサイズを
# 照合してから展開する。取得は最大 3 回まで（5s / 15s / 45s のバックオフ）再試行し、
# それでも失敗したときだけ代替ミラーに切り替える。ミラーも**バージョン固定 URL** と
# 固定 SHA-256 / サイズを持ち、検証は取得元に関係なく毎回行う。
#
#   powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1
#
# 手元の ffmpeg を使う場合（-SourceSha256 を渡すとその exe も検証する）:
#
#   powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1 `
#       -Source C:\path\to\ffmpeg.exe -SourceSha256 <64桁のhex>
#
# バイナリは .gitignore 済み。コミットしないこと。
param(
    [string]$Source = '',
    [string]$SourceSha256 = '',
    [string]$Url = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
    [string]$Sha256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
    [long]$Size = 119467219,
    [string]$MirrorUrl = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-win64-gpl-9.1.zip',
    [string]$MirrorSha256 = '9eed0a1d7afe36f2ecb44c03104a545c62ef87cc017f7d862ea18bffe0204a14',
    [long]$MirrorSize = 204967991,
    # 検証済み zip を置く/再利用するパス。CI は actions/cache の保存先を渡す。
    [string]$ZipCachePath = '',
    [int]$MaxRetries = 3,
    [string]$TargetTriple = 'x86_64-pc-windows-msvc'
)

$ErrorActionPreference = 'Stop'
# 進捗バーは Invoke-WebRequest を数倍遅くするので止める。
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$destDir = Join-Path $root 'src-tauri\binaries'
$dest = Join-Path $destDir "ffmpeg-$TargetTriple.exe"
$retryDelays = @(5, 15, 45)

function Write-Log([string]$Message) {
    # Write-Output だと戻り値と混ざるため、ログはホスト出力にだけ書く。
    Write-Host $Message
}

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-Sha256Format([string]$Value, [string]$Label) {
    $normalized = $Value.Trim().ToLowerInvariant()
    if ($normalized -notmatch '^[0-9a-f]{64}$') {
        throw "$Label の SHA-256 は 64 桁の hex で指定してください: '$Value'"
    }
    return $normalized
}

function New-Source([string]$Name, [string]$SourceUrl, [string]$ExpectedSha, [long]$ExpectedSize) {
    if (-not $SourceUrl) { return $null }
    # 代替ミラーはバージョン固定 URL のみ許可する。`/latest/` は配布元で中身が
    # 差し替わるため、固定 SHA-256 と組み合わせても「別物を受け入れる余地」を作らない。
    if ($Name -ne 'primary' -and $SourceUrl -match '(?i)/latest(/|$)') {
        throw "ミラー URL はバージョン固定のものにしてください（'/latest/' は不可）: $SourceUrl"
    }
    if ($ExpectedSize -le 0) { throw "$Name のサイズが不正です: $ExpectedSize" }
    return [pscustomobject]@{
        Name   = $Name
        Url    = $SourceUrl
        Sha256 = (Assert-Sha256Format $ExpectedSha "$Name")
        Size   = $ExpectedSize
    }
}

# 失敗理由を 1 行にまとめる（Invoke-WebRequest の例外は本文ダンプを含むことがある）。
function Format-FetchFailure([string]$Name, [string]$SourceUrl, [int]$Attempt, [int]$MaxAttempts, $ErrorRecord) {
    $status = 'n/a'
    $response = $null
    try { $response = $ErrorRecord.Exception.Response } catch { }
    if ($response) {
        try { $status = [string][int]$response.StatusCode } catch { }
    }
    $message = 'unknown error'
    if ($ErrorRecord.Exception -and $ErrorRecord.Exception.Message) {
        $message = [string]$ErrorRecord.Exception.Message
    }
    $message = ($message -replace '\s+', ' ').Trim()
    if ($message.Length -gt 180) { $message = $message.Substring(0, 180) + '...' }
    return ("ffmpeg fetch failed: source={0} attempt={1}/{2} status={3} url={4} error={5}" -f $Name, $Attempt, $MaxAttempts, $status, $SourceUrl, $message)
}

function Save-Archive($Info, [string]$OutFile, [int]$MaxRetries) {
    $maxAttempts = $MaxRetries + 1
    for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
        $fetchError = $null
        try {
            Write-Log ("fetching: source={0} attempt={1}/{2} url={3}" -f $Info.Name, $attempt, $maxAttempts, $Info.Url)
            Invoke-WebRequest -Uri $Info.Url -OutFile $OutFile -UseBasicParsing -TimeoutSec 600
        }
        catch {
            $fetchError = $_
        }

        if ($fetchError) {
            Write-Log (Format-FetchFailure $Info.Name $Info.Url $attempt $maxAttempts $fetchError)
            Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
        }
        else {
            $actualSize = (Get-Item -LiteralPath $OutFile).Length
            if ($actualSize -ne $Info.Size) {
                # 途中で切れたダウンロード。中身を信用せず取得失敗としてリトライする。
                Write-Log ("ffmpeg fetch failed: source={0} attempt={1}/{2} status=200 reason=size-mismatch expected={3} actual={4} url={5}" -f $Info.Name, $attempt, $maxAttempts, $Info.Size, $actualSize, $Info.Url)
                Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
            }
            else {
                # サイズが合っていても中身は信用しない。ハッシュ不一致は改ざんの可能性が
                # あるので、ミラーへ逃げずにその場で失敗させる（別物をサイレントに入れない）。
                $actualSha = Get-Sha256 $OutFile
                if ($actualSha -ne $Info.Sha256) {
                    Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
                    throw ("ffmpeg SHA-256 mismatch: source={0} expected={1} actual={2} url={3}" -f $Info.Name, $Info.Sha256, $actualSha, $Info.Url)
                }
                Write-Log ("ffmpeg zip verified: source={0} sha256={1} size={2} B url={3}" -f $Info.Name, $actualSha, $actualSize, $Info.Url)
                return $true
            }
        }

        if ($attempt -lt $maxAttempts) {
            $delay = $retryDelays[[Math]::Min($attempt - 1, $retryDelays.Count - 1)]
            Write-Log ("retrying in {0}s: url={1}" -f $delay, $Info.Url)
            Start-Sleep -Seconds $delay
        }
    }
    Write-Log ("ffmpeg fetch failed: source={0} all {1} attempts failed url={2}" -f $Info.Name, $maxAttempts, $Info.Url)
    return $false
}

# キャッシュ済み zip も毎回ハッシュとサイズを検証する（検証を飛ばす近道は作らない）。
function Test-CachedArchive([string]$Path, $Sources) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $actualSize = (Get-Item -LiteralPath $Path).Length
    $actualSha = Get-Sha256 $Path
    foreach ($info in $Sources) {
        if ($actualSha -eq $info.Sha256 -and $actualSize -eq $info.Size) {
            Write-Log ("ffmpeg cache hit: verified sha256={0} size={1} B source={2}" -f $actualSha, $actualSize, $info.Name)
            return $true
        }
    }
    Write-Log ("ffmpeg cache miss: unverified zip sha256={0} size={1} B path={2} (re-download)" -f $actualSha, $actualSize, $Path)
    Remove-Item -LiteralPath $Path -Force
    return $false
}

$tempRoot = $null
try {
    if ($Source) {
        if (-not (Test-Path -LiteralPath $Source)) {
            throw @"
ffmpeg が見つかりません: $Source

次のどちらかで用意してください。
  1. 既定のダウンロードを使う（URL と SHA-256 を検証）
     powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1
  2. 既存の ffmpeg をコピーする
     powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1 -Source <ffmpeg.exe のパス> -SourceSha256 <64桁のhex>
"@
        }

        $sourceHash = Get-Sha256 $Source
        if ($SourceSha256) {
            Assert-Sha256Format $SourceSha256 'コピー元 ffmpeg.exe' | Out-Null
            if ($sourceHash -ne $SourceSha256.Trim().ToLowerInvariant()) {
                throw "コピー元 ffmpeg.exe の SHA-256 が一致しません: expected=$($SourceSha256.Trim().ToLowerInvariant()) actual=$sourceHash"
            }
            Write-Log "コピー元 ffmpeg.exe SHA-256 OK: $sourceHash"
        }
        else {
            Write-Warning "コピー元 ffmpeg.exe の SHA-256 は未検証です: $sourceHash"
            Write-Warning "-SourceSha256 を渡すと照合できます。"
        }

        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        Copy-Item -LiteralPath $Source -Destination $dest -Force
    }
    else {
        $primary = New-Source 'primary' $Url $Sha256 $Size
        if (-not $primary) { throw 'プライマリの URL が空です（-Url を指定してください）' }
        $sources = @($primary)
        $mirror = New-Source 'mirror' $MirrorUrl $MirrorSha256 $MirrorSize
        if ($mirror) { $sources += $mirror }
        Write-Log ("ffmpeg sources: {0}" -f (($sources | ForEach-Object { "{0}={1}" -f $_.Name, $_.Url }) -join ' '))

        $zip = ''
        if ($ZipCachePath) {
            $cacheDir = Split-Path -Parent $ZipCachePath
            if ($cacheDir) { New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null }
            if (Test-CachedArchive $ZipCachePath $sources) { $zip = $ZipCachePath }
        }

        if (-not $zip) {
            if ($ZipCachePath) {
                $zip = $ZipCachePath
            }
            else {
                $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("fetch-ffmpeg-" + [guid]::NewGuid().ToString('N'))
                New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
                $zip = Join-Path $tempRoot 'ffmpeg.zip'
            }

            $downloaded = $false
            foreach ($info in $sources) {
                if (Save-Archive $info $zip $MaxRetries) { $downloaded = $true; break }
            }
            if (-not $downloaded) {
                throw ("ffmpeg を取得できませんでした（全ての取得元で失敗）: " + (($sources | ForEach-Object { $_.Url }) -join ', '))
            }
        }

        $extractDir = Join-Path ([System.IO.Path]::GetTempPath()) ("fetch-ffmpeg-extract-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
        try {
            Expand-Archive -Path $zip -DestinationPath $extractDir -Force
            $exe = Get-ChildItem $extractDir -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
            if (-not $exe) { throw 'アーカイブ内に ffmpeg.exe が見つかりません' }
            New-Item -ItemType Directory -Force -Path $destDir | Out-Null
            Copy-Item -LiteralPath $exe.FullName -Destination $dest -Force
        }
        finally {
            Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    $item = Get-Item -LiteralPath $dest
    if ($item.Length -lt 1MB) {
        throw "コピーしたファイルが小さすぎます（$($item.Length) bytes）: $dest"
    }

    Write-Log ("placed {0} ({1:N1} MB)" -f $dest, ($item.Length / 1MB))
    & $dest -version | Select-Object -First 1
}
finally {
    if ($tempRoot -and (Test-Path -LiteralPath $tempRoot)) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
