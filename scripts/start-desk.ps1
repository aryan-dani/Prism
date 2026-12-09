# Start the Prism Expo desk on this Windows machine.
#
# Docker is not required. Expo retrieval is the local BM25 index at
# expo/index/bm25.pkl. docker-compose.yml is the other Prism stack
# (API on 8000, UI on 8080, Chroma under backend/data). This script does
# not start Docker and does not touch backend\data\chroma.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\start-desk.ps1
#
# If 5173 or 8095 is already answering, the script exits and does not
# stop Vite or warm a model. A cold start may stop 127.0.0.1:5173 (Vite)
# and 127.0.0.1:8095 (Expo API) only. It does not stop Cursor,
# PerformanceMonitor, or anything on 5000, 3011, 5001, or 8091.
# The model is warmed before those listeners are stopped. If SSH or
# Ollama fails, the script exits and leaves an already running desk up.
# A cold start loads only qwen3.5:9b-q4_K_M and does not read or write
# expo/bench/choice.json.

$ErrorActionPreference = "Stop"
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$root = Split-Path -Parent $PSScriptRoot
$uiUrl = "http://127.0.0.1:5173"
$apiUrl = "http://127.0.0.1:8095"
$healthUrl = "$apiUrl/health"
$sshTarget = "dell@100.111.110.89"
$ollamaHost = "http://100.111.110.89:11434"
$model = "qwen3.5:9b-q4_K_M"

function Write-Step([string]$Message, [string]$Color = "Cyan") {
    Write-Host "==> $Message" -ForegroundColor $Color
}

function Fail([string]$Message) {
    Write-Host ""
    Write-Host "ERROR: $Message" -ForegroundColor Red
    exit 1
}

function Get-PortPids([int]$Port) {
    $found = @()
    $lines = & netstat.exe -ano -p tcp
    foreach ($line in @($lines)) {
        if ($line -match ("^\s*TCP\s+\S+:" + $Port + "\s+\S+\s+LISTENING\s+(\d+)\s*$")) {
            $procId = [int]$Matches[1]
            if ($procId -gt 4 -and ($found -notcontains $procId)) {
                $found += $procId
            }
        }
    }
    return ,$found
}

function Get-ListenerInfo([int]$ProcId) {
    $info = @{ Pid = $ProcId; Name = "unknown"; CommandLine = "" }
    $proc = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
    if ($proc) {
        $info.Name = [string]$proc.ProcessName
    }
    try {
        $cim = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $ProcId) -ErrorAction Stop
        if ($cim.Name) { $info.Name = [string]$cim.Name }
        if ($cim.CommandLine) { $info.CommandLine = [string]$cim.CommandLine }
    } catch {
    }
    return $info
}

function Test-ProtectedListener($Info) {
    $name = [string]$Info.Name
    if ($name -match "^(Cursor|PerformanceMonitor)$") {
        return $true
    }
    return $false
}

function Wait-PortFree([int]$Port, [int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    $owners = @()
    do {
        $owners = @(Get-PortPids $Port)
        if ($owners.Count -eq 0) {
            return
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    Fail ("Port " + $Port + " is still in use by PID " + ($owners -join ", ") + ".")
}

function Stop-DeskPorts {
    $plan = @()
    foreach ($port in @(5173, 8095)) {
        foreach ($procId in @(Get-PortPids $port)) {
            $info = Get-ListenerInfo $procId
            if (Test-ProtectedListener $info) {
                Fail ("Port " + $port + " is held by " + $info.Name + " PID " + $procId + ". This script does not stop Cursor or PerformanceMonitor. Close that listener and run it again.")
            }
            $already = $false
            foreach ($item in $plan) {
                if ($item.Pid -eq $procId) { $already = $true }
            }
            if (-not $already) {
                $info.Port = $port
                $plan += $info
            }
        }
    }
    foreach ($info in $plan) {
        Write-Step ("Stopping " + $info.Name + " PID " + $info.Pid + " on port " + $info.Port) "Yellow"
        Stop-Process -Id $info.Pid -Force -ErrorAction SilentlyContinue
    }
    Wait-PortFree 5173 15
    Wait-PortFree 8095 15
}

function Resolve-NodeExe {
    $candidates = @(
        "C:\nvm4w\nodejs\node.exe",
        (Join-Path $env:ProgramFiles "nodejs\node.exe")
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -notmatch "cursor-agent") {
        return $cmd.Source
    }
    return $null
}

function Read-Tail([string]$Path) {
    if (-not (Test-Path $Path)) { return "" }
    return ((Get-Content -Path $Path -Tail 40) -join "`n")
}

function Start-DeskProcesses {
    $python = Join-Path $root "backend\.venv\Scripts\python.exe"
    $frontend = Join-Path $root "frontend"
    $viteJs = Join-Path $frontend "node_modules\vite\bin\vite.js"
    $node = Resolve-NodeExe
    if (-not (Test-Path $python)) {
        Fail "Backend venv python was not found at $python"
    }
    if (-not $node) {
        Fail "node.exe was not found. Install Node and run again."
    }
    if (-not (Test-Path $viteJs)) {
        Fail "Vite was not found at $viteJs. Run npm install in frontend."
    }

    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $apiOut = Join-Path $env:TEMP ("prism-expo-api-" + $stamp + ".out.log")
    $apiErr = Join-Path $env:TEMP ("prism-expo-api-" + $stamp + ".err.log")
    $viteOut = Join-Path $env:TEMP ("prism-expo-vite-" + $stamp + ".out.log")
    $viteErr = Join-Path $env:TEMP ("prism-expo-vite-" + $stamp + ".err.log")

    Write-Step "Starting Expo API on $apiUrl"
    $apiProc = Start-Process -FilePath $python -ArgumentList @("-u", "expo\server.py") -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $apiOut -RedirectStandardError $apiErr -PassThru
    Write-Step "Starting Vite on $uiUrl"
    $viteProc = Start-Process -FilePath $node -ArgumentList @($viteJs, "--host", "127.0.0.1", "--port", "5173", "--strictPort") -WorkingDirectory $frontend -WindowStyle Hidden -RedirectStandardOutput $viteOut -RedirectStandardError $viteErr -PassThru

    return @{
        Api = $apiProc
        Vite = $viteProc
        ApiOut = $apiOut
        ApiErr = $apiErr
        ViteOut = $viteOut
        ViteErr = $viteErr
    }
}

function Wait-HttpOk([string]$Url, [int]$Tries) {
    for ($i = 1; $i -le $Tries; $i++) {
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
                return $response
            }
        } catch {
            if ($i -eq 1 -or $i % 5 -eq 0) {
                Write-Host ("    waiting for " + $Url + " (" + $i + "/" + $Tries + ")") -ForegroundColor DarkGray
            }
        }
        Start-Sleep -Milliseconds 500
    }
    return $null
}

function Invoke-ModelWarm {
    $ssh = Get-Command ssh -ErrorAction SilentlyContinue
    if (-not $ssh) {
        Fail "ssh.exe was not found, so the model was not warmed."
    }

    $remote = @'
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Target = "qwen3.5:9b-q4_K_M"
$Wanted = "http://100.111.110.89:11434"

function Get-Json([string]$Url, [string]$Method, [string]$Body, [int]$Timeout) {
    $params = @{ Uri = $Url; Method = $Method; UseBasicParsing = $true; TimeoutSec = $Timeout }
    if ($Body) {
        $params.ContentType = "application/json"
        $params.Body = $Body
    }
    $resp = Invoke-WebRequest @params
    if (-not $resp.Content) { return $null }
    return ($resp.Content | ConvertFrom-Json)
}

$base = $null
foreach ($candidate in @($Wanted, "http://127.0.0.1:11434")) {
    try {
        $null = Get-Json ($candidate + "/api/tags") "GET" $null 8
        $base = $candidate
        break
    } catch {
    }
}
if (-not $base) {
    Write-Output "ERROR: Ollama did not answer on http://100.111.110.89:11434 or 127.0.0.1:11434"
    exit 1
}
Write-Output ("OLLAMA_BASE " + $base)

$tags = Get-Json ($base + "/api/tags") "GET" $null 15
$found = $false
if ($tags -and $tags.models) {
    foreach ($item in @($tags.models)) {
        if (-not $item) { continue }
        $name = $item.name
        if (-not $name) { $name = $item.model }
        if ([string]$name -eq $Target) { $found = $true }
    }
}
if (-not $found) {
    Write-Output "ERROR: qwen3.5:9b-q4_K_M is not installed. Refusing to pull a model."
    exit 1
}

function Get-LoadedNames([string]$ApiBase) {
    $body = Get-Json ($ApiBase + "/api/ps") "GET" $null 15
    $rows = @()
    if ($body -and $body.models) {
        foreach ($item in @($body.models)) {
            if (-not $item) { continue }
            $name = $item.name
            if (-not $name) { $name = $item.model }
            if ($name) { $rows += [string]$name }
        }
    }
    return ,$rows
}

function Send-Unload([string]$ApiBase, [string]$Name) {
    $payload = '{"model":"' + $Name + '","prompt":"ok","stream":false,"keep_alive":0,"options":{"temperature":0,"num_predict":1,"num_ctx":512}}'
    $null = Get-Json ($ApiBase + "/api/generate") "POST" $payload 40
    Write-Output ("UNLOAD " + $Name)
}

foreach ($name in @(Get-LoadedNames $base)) {
    if ($name -and $name -ne $Target) {
        Send-Unload $base $name
    }
}

$warm = '{"model":"qwen3.5:9b-q4_K_M","messages":[{"role":"user","content":"ok"}],"stream":false,"think":false,"keep_alive":"25m","options":{"temperature":0,"num_predict":1,"num_ctx":4096}}'
try {
    $null = Get-Json ($base + "/api/chat") "POST" $warm 120
} catch {
    $detail = [string]$_.Exception.Message
    if ($detail -notmatch "think") {
        Write-Output ("ERROR: Warm request failed: " + $detail)
        exit 1
    }
    $warm = '{"model":"qwen3.5:9b-q4_K_M","messages":[{"role":"user","content":"ok"}],"stream":false,"keep_alive":"25m","options":{"temperature":0,"num_predict":1,"num_ctx":4096}}'
    try {
        $null = Get-Json ($base + "/api/chat") "POST" $warm 120
    } catch {
        Write-Output ("ERROR: Warm request failed: " + $_.Exception.Message)
        exit 1
    }
}

foreach ($name in @(Get-LoadedNames $base)) {
    if ($name -and $name -ne $Target) {
        Send-Unload $base $name
    }
}

$resident = @(Get-LoadedNames $base)
$others = @()
$hasTarget = $false
foreach ($name in $resident) {
    if ($name -eq $Target) { $hasTarget = $true }
    elseif ($name) { $others += $name }
}
if ($others.Count -gt 0) {
    Write-Output ("ERROR: Another model stayed loaded: " + ($others -join ", "))
    exit 1
}
if (-not $hasTarget) {
    Write-Output "ERROR: qwen3.5:9b-q4_K_M is not resident after the warm request."
    exit 1
}

$smi = $null
$smiCmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smiCmd) { $smi = $smiCmd.Source }
if (-not $smi -and (Test-Path "C:\Windows\System32\nvidia-smi.exe")) {
    $smi = "C:\Windows\System32\nvidia-smi.exe"
}
if (-not $smi -and (Test-Path "C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe")) {
    $smi = "C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"
}
if (-not $smi) {
    Send-Unload $base $Target
    Write-Output "ERROR: nvidia-smi was not found, so free VRAM could not be confirmed. Unloaded the model."
    exit 1
}
$raw = & $smi --query-gpu=memory.free,memory.total --format=csv,noheader,nounits
if ($LASTEXITCODE -ne 0) {
    Send-Unload $base $Target
    Write-Output "ERROR: nvidia-smi failed. Unloaded the model."
    exit 1
}
$free = -1
$total = -1
foreach ($line in @($raw)) {
    $text = ([string]$line).Trim()
    if ($text -match "^(\d+)\s*,\s*(\d+)") {
        $free = [int]$Matches[1]
        $total = [int]$Matches[2]
        break
    }
}
if ($free -lt 0) {
    Send-Unload $base $Target
    Write-Output "ERROR: Could not read VRAM from nvidia-smi. Unloaded the model."
    exit 1
}
Write-Output ("VRAM_FREE_MIB " + $free)
Write-Output ("VRAM_TOTAL_MIB " + $total)
if ($free -lt 3072) {
    Send-Unload $base $Target
    Write-Output ("ERROR: qwen3.5:9b-q4_K_M left " + $free + " MiB free, under the 3 GB reserve. Unloaded it.")
    exit 1
}

$ollama = $null
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) { $ollama = $ollamaCmd.Source }
if (-not $ollama) {
    $fallback = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
    if (Test-Path $fallback) { $ollama = $fallback }
}
Write-Output ("RESIDENT " + ($resident -join ","))
if ($ollama) {
    Write-Output "OLLAMA_PS"
    & $ollama ps
} else {
    Write-Output "OLLAMA_PS_CLI_MISSING"
}
Write-Output "WARM_OK qwen3.5:9b-q4_K_M"
exit 0
'@

    Write-Step "Warming $model on $sshTarget"
    $sshArgs = @(
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=20",
        "-o", "ConnectionAttempts=1",
        "-o", "StrictHostKeyChecking=yes",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=4",
        $sshTarget,
        "powershell.exe -NoProfile -NonInteractive -Command -"
    )
    # Piping the script to ssh makes Windows PowerShell prepend a UTF-8 BOM.
    # Remote PowerShell then treats U+FEFF as part of the first command.
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $stdin = $utf8.GetBytes($remote.TrimStart([char]0xFEFF))
    $quoted = foreach ($arg in $sshArgs) {
        if ($arg -match '[\s"]') { '"' + ($arg -replace '"', '\"') + '"' } else { $arg }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $ssh.Source
    $psi.Arguments = ($quoted -join " ")
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $proc.StandardInput.BaseStream.Write($stdin, 0, $stdin.Length)
    $proc.StandardInput.Close()
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    $outTask.Wait()
    $errTask.Wait()
    $code = $proc.ExitCode
    $text = (($outTask.Result + "`n" + $errTask.Result).Trim())
    if ($code -ne 0 -or $text -notmatch "WARM_OK qwen3\.5:9b-q4_K_M") {
        Fail ("SSH or Ollama warm failed (exit " + $code + "). The model was not loaded. " + $text)
    }
    if ($text) {
        Write-Host $text
    }
}

Write-Host ""
Write-Host "Prism Expo desk" -ForegroundColor Cyan
Write-Host ""

$deskUp = Wait-HttpOk $healthUrl 2
$uiUp = Wait-HttpOk $uiUrl 2
if ($deskUp -or $uiUp) {
    Fail "Expo is already listening on $uiUrl or $healthUrl. This script would stop Vite and warm qwen3.5:9b-q4_K_M, which unloads the resident model. Leave the running desk alone."
}

Invoke-ModelWarm
Stop-DeskPorts
$started = Start-DeskProcesses

$apiProc = $started.Api
$viteProc = $started.Vite
$apiProc.Refresh()
$viteProc.Refresh()
if ($apiProc.HasExited) {
    Fail ("Expo API exited before the health check.`n" + (Read-Tail $started.ApiErr) + "`n" + (Read-Tail $started.ApiOut))
}
if ($viteProc.HasExited) {
    Fail ("Vite exited before it answered. Port 5173 may already be taken.`n" + (Read-Tail $started.ViteErr) + "`n" + (Read-Tail $started.ViteOut))
}

Write-Step "Waiting for Expo health"
$healthResponse = Wait-HttpOk $healthUrl 40
if (-not $healthResponse) {
    Fail ("Expo health did not answer at " + $healthUrl + ".`n" + (Read-Tail $started.ApiErr) + "`n" + (Read-Tail $started.ApiOut))
}
$health = $null
try {
    $health = $healthResponse.Content | ConvertFrom-Json
} catch {
    Fail ("Expo health was not JSON.`n" + $healthResponse.Content)
}
$thresholdProp = $health.PSObject.Properties["confidence_threshold"]
if (-not $thresholdProp -or $null -eq $thresholdProp.Value -or [string]$thresholdProp.Value -eq "") {
    Fail ("Expo health did not include a confidence threshold.`n" + $healthResponse.Content)
}

Write-Step "Waiting for Vite"
$uiResponse = Wait-HttpOk $uiUrl 40
if (-not $uiResponse) {
    Fail ("Vite did not answer at " + $uiUrl + ".`n" + (Read-Tail $started.ViteErr) + "`n" + (Read-Tail $started.ViteOut))
}

$listenApi = @(Get-PortPids 8095)
$listenUi = @(Get-PortPids 5173)
if ($listenApi.Count -eq 0) {
    Fail "Expo API is not listening on port 8095."
}
if ($listenUi.Count -eq 0) {
    Fail "Vite is not listening on port 5173."
}

Start-Process $uiUrl | Out-Null

Write-Host ""
Write-Step "Expo desk is up" "Green"
Write-Host ("  UI:         " + $uiUrl)
Write-Host ("  Health:     " + $healthUrl)
Write-Host ("  Threshold:  " + $thresholdProp.Value)
Write-Host ("  Model:      " + $model)
Write-Host ("  Ollama:     " + $ollamaHost)
exit 0
