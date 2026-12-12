param([switch]$Install,[switch]$SkipBrowser)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot; $web=Join-Path $root 'web'; $runtime=Join-Path $root 'runtime'
[IO.Directory]::CreateDirectory($runtime)|Out-Null
$env:NEXT_TELEMETRY_DISABLED='1'
$pythonExe=(Get-Command python -ErrorAction Stop).Source
$nodeExe=(Get-Command node -ErrorAction Stop).Source
$npmExe=(Get-Command npm.cmd -ErrorAction Stop).Source
$privatePy=Join-Path $root '.venv\Scripts\python.exe'
if($Install) {
    if(!(Test-Path -LiteralPath $privatePy)) { & $pythonExe -m venv (Join-Path $root '.venv'); if($LASTEXITCODE){throw 'venv failed'} }
    & $privatePy -m pip install -r (Join-Path $root 'backend\requirements.txt')
    if($LASTEXITCODE){throw 'pip install failed'}
    Push-Location $web
    try { & $npmExe ci --ignore-scripts --no-audit --no-fund; if($LASTEXITCODE){throw 'npm ci failed'} } finally { Pop-Location }
}
if(Test-Path -LiteralPath $privatePy){$pythonExe=$privatePy}
& $pythonExe -c 'import fastapi, uvicorn, pypdf, multipart'
if($LASTEXITCODE){throw 'Python dependencies missing. Run with -Install first.'}
$next=Join-Path $web 'node_modules\next\dist\bin\next'
if(!(Test-Path -LiteralPath $next)){throw 'Next.js dependency missing. Run with -Install first.'}
$apiUrl='http://127.0.0.1:8010/api/health'
$webUrl='http://127.0.0.1:3000'
function Probe($url){try{(Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2).StatusCode -eq 200}catch{$false}}
function CheckPort($port){
    $socket=[Net.Sockets.TcpClient]::new()
    $busy=$false
    try { $attempt=$socket.ConnectAsync('127.0.0.1',[int]$port); $busy=$attempt.Wait(650) -and $socket.Connected } catch {} finally { $socket.Dispose() }
    if($busy){throw "Port $port is already in use."}
}
$pidFile=Join-Path $runtime 'owned-processes.json'
$owned=@{}
if(Test-Path -LiteralPath $pidFile){
    try { $previous=Get-Content -Raw -LiteralPath $pidFile | ConvertFrom-Json; foreach($p in $previous.PSObject.Properties){$owned[$p.Name]=$p.Value} } catch {}
}
function Record($k,$p){
  $owned[$k]=@{Id=$p.Id;Start=$p.StartTime.ToUniversalTime().ToString('o')}
  $owned|ConvertTo-Json|Set-Content -LiteralPath $pidFile -Encoding utf8
}
if(!(Probe $apiUrl)){
    CheckPort 8010
    $p=Start-Process -FilePath $pythonExe -ArgumentList '-m backend.serve' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'api.out.log') -RedirectStandardError (Join-Path $runtime 'api.err.log')
    Record 'api' $p
}
if(!(Probe "$webUrl/backend/health")){
    CheckPort 3000
    $mode=if(Test-Path -LiteralPath (Join-Path $web '.next\BUILD_ID')){'start'}else{'dev'}
    $p=Start-Process -FilePath $nodeExe -ArgumentList ('"'+$next+'" '+$mode+' --hostname 127.0.0.1 --port 3000') -WorkingDirectory $web -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime 'web.out.log') -RedirectStandardError (Join-Path $runtime 'web.err.log')
    Record 'web' $p
}
$ready=$false
for($i=0;$i -lt 30;$i++){if((Probe "$webUrl/backend/health") -and (Probe $webUrl)){$ready=$true;break}; Start-Sleep -Seconds 1}
if(!$ready){throw "TechnoAI not responding. Check logs in $runtime"}
Write-Host "TechnoAI: $webUrl"
if(!$SkipBrowser){Start-Process $webUrl}
