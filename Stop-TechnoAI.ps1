$p=Join-Path $PSScriptRoot 'runtime\owned-processes.json'
if(!(Test-Path -LiteralPath $p)){return}
$owned=Get-Content -Raw -LiteralPath $p | ConvertFrom-Json
foreach($role in @('web','api')){
    $r=$owned.$role
    if(!$r){continue}
    $process=Get-Process -Id $r.Id -ErrorAction SilentlyContinue
    if($process -and $process.StartTime.ToUniversalTime().ToString('o') -eq $r.Start){
        Stop-Process -Id $process.Id
    }
}
