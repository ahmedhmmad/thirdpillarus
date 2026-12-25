# Shared by field-upload-key.ps1 and field-release-apk.ps1. Passwords are typed by the owner, stay in this process, and reach keytool
# and Gradle only through the environment of the one program that needs them: never a command line, a file or the screen.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

function Read-Password([string]$Prompt) {
    $secure = Read-Host -Prompt $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

function Read-NewPassword([string]$Name) {
    while ($true) {
        $first = Read-Password "Choose the $Name (at least 14 characters; it is not shown)"
        if ($first.Length -lt 14) { Write-Host "Too short: at least 14 characters."; continue }
        # Other characters are stored differently by different tools, and the key could then not be opened elsewhere.
        if ($first -cnotmatch '^[\x21-\x7E]+$') { Write-Host 'Use only English letters, digits and signs, without spaces.'; continue }
        if ($first -cne (Read-Password "Type the $Name again")) { Write-Host 'The two did not match. Try again.'; continue }
        return $first
    }
}

# Runs a program and returns its exit code and output. $Secrets go into that program's environment only.
function Invoke-Tool([string]$Program, [string[]]$Arguments, [hashtable]$Secrets = @{}, [string]$WorkingDirectory = '', [switch]$Show) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Program
    $info.Arguments = (($Arguments | ForEach-Object { if ($_ -match '[\s"]' -or $_ -eq '') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' ')
    $info.UseShellExecute = $false
    if ($WorkingDirectory) { $info.WorkingDirectory = $WorkingDirectory }
    foreach ($name in $Secrets.Keys) { $info.EnvironmentVariables[$name] = $Secrets[$name] }
    $info.RedirectStandardOutput = -not $Show
    $info.RedirectStandardError = -not $Show
    $process = [Diagnostics.Process]::Start($info)
    $output = ''
    if (-not $Show) {
        $errors = $process.StandardError.ReadToEndAsync()
        $output = $process.StandardOutput.ReadToEnd() + $errors.Result
    }
    $process.WaitForExit()
    return [pscustomobject]@{ Code = $process.ExitCode; Output = $output }
}

function Find-Keytool {
    $places = @()
    if ($env:JAVA_HOME) { $places += Join-Path $env:JAVA_HOME 'bin\keytool.exe' }
    $onPath = Get-Command keytool.exe -ErrorAction SilentlyContinue
    if ($onPath) { $places += $onPath.Source }
    $places += Join-Path $env:ProgramFiles 'Android\Android Studio\jbr\bin\keytool.exe'
    foreach ($place in $places) { if (Test-Path -LiteralPath $place) { return $place } }
    throw 'keytool was not found. Install Android Studio or a Java JDK (17 or newer), then run this again.'
}

# The SHA-256 fingerprint of the certificate, or $null when the file does not open with this password.
function Get-KeyFingerprint([string]$Keytool, [string]$File, [string]$Alias, [string]$Password) {
    $result = Invoke-Tool $Keytool @('-J-Duser.language=en', '-list', '-v', '-keystore', $File, '-alias', $Alias, '-storepass:env', 'BMS_STORE') @{ BMS_STORE = $Password }
    if ($result.Code -ne 0 -or $result.Output -notmatch 'SHA256:\s*([0-9A-F:]{95})') { return $null }
    return $Matches[1]
}

function Assert-OutsideRepository([string]$Folder) {
    $current = [IO.Path]::GetFullPath($Folder)
    while ($current) {
        if (Test-Path -LiteralPath (Join-Path $current '.git')) { throw "$Folder is inside a Git checkout ($current). Choose a folder outside every repository. Nothing was created." }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}
