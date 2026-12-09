Set-Location $PSScriptRoot
if (Get-Command python -ErrorAction SilentlyContinue) {
    python server.py @args
} elseif (Get-Command py -ErrorAction SilentlyContinue) {
    py -3 server.py @args
} else {
    Write-Host "Python 3 not found. Install from https://www.python.org/downloads/" -ForegroundColor Red
}
