<#
.SYNOPSIS
Builds the production field app, signs it with the upload key and checks the result. The holder of the key runs it.
.DESCRIPTION
  powershell -ExecutionPolicy Bypass -File scripts\field-release-apk.ps1 -Key D:\Keys\field\field-upload-key.p12 `
    -Settings D:\Keys\field\production.json -OutputFolder D:\Releases

It refuses to build anything that is not the approved code on main. Asks for the password of the key and never writes it down.
.PARAMETER Settings
JSON file with the four public settings of production (docs/runbooks/field-app-release.md).
.PARAMETER Fingerprint
Optional: the fingerprint in the release record. The build stops when the key is another one.
.PARAMETER Rehearsal
Also builds changed or unmerged code. The file name says it is not for distribution.
#>
param(
    [Parameter(Mandatory = $true)][string]$Key,
    [Parameter(Mandatory = $true)][string]$Settings,
    [Parameter(Mandatory = $true)][string]$OutputFolder,
    [string]$Fingerprint,
    [string]$Alias = 'upload',
    [string]$Platforms = 'android-arm,android-arm64',
    [switch]$Rehearsal
)
. (Join-Path $PSScriptRoot 'field-signing-common.ps1')

$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'apps\field'
$packageId = 'us.thirdpillar.field.prod' # apps/field/android/app/build.gradle.kts, release
$Key = (Resolve-Path -LiteralPath $Key).Path
$Settings = (Resolve-Path -LiteralPath $Settings).Path
Assert-OutsideRepository $OutputFolder
$keytool = Find-Keytool

function Get-Program([string]$Name, [string]$Why) {
    $found = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $found) { throw "$Name was not found. $Why" }
    return $found.Source
}
$git = Get-Program 'git.exe' 'Install Git for Windows.'
$flutter = Get-Program 'flutter.bat' 'Install Flutter 3.47 and add its bin folder to PATH.'
$dart = Get-Program 'dart.bat' 'It comes with Flutter 3.47.'

# The approved code only.
$commit = (Invoke-Tool $git @('-C', $root, 'rev-parse', '--short=12', 'HEAD')).Output.Trim()
$changed = (Invoke-Tool $git @('-C', $root, 'status', '--porcelain')).Output.Trim()
$approved = (Invoke-Tool $git @('-C', $root, 'merge-base', '--is-ancestor', 'HEAD', 'origin/main')).Code -eq 0
if (-not $Rehearsal) {
    if ($changed) { throw 'This checkout has changed files, so the app would not be the approved code. Use a clean checkout of main. Nothing was built.' }
    if (-not $approved) { throw 'This commit is not on main. The owner merges it first; then fetch and check out main. Nothing was built.' }
}

# Tools that check the result, found before the long build.
$sdk = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, (Join-Path $env:LOCALAPPDATA 'Android\Sdk')) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'build-tools')) } | Select-Object -First 1
if (-not $sdk) { throw 'The Android SDK build-tools were not found. Install them with Android Studio, or set ANDROID_HOME.' }
$tools = Get-ChildItem -LiteralPath (Join-Path $sdk 'build-tools') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'apksigner.bat') } | Sort-Object { [version]($_.Name -replace '-.*$', '') } | Select-Object -Last 1
if (-not $tools) { throw "No apksigner in $sdk\build-tools. Install the Android SDK build-tools." }

$password = Read-Password 'Password of the upload key'
$expected = Get-KeyFingerprint $keytool $Key $Alias $password
if (-not $expected) { throw "The key does not open with this password and the alias '$Alias'. Nothing was built." }
if ($Fingerprint -and $Fingerprint.Trim().ToUpperInvariant() -ne $expected) { throw 'This is not the key of the release record: its fingerprint is another one. Phones would refuse the update. Nothing was built.' }

$environment = @{
    BMS_UPLOAD_STORE_FILE = $Key.Replace('\', '/'); BMS_UPLOAD_STORE_PASSWORD = $password
    BMS_UPLOAD_KEY_ALIAS = $Alias; BMS_UPLOAD_KEY_PASSWORD = $password
    # No background process that would keep the password in memory after the build, and no memory dump on disk if it runs out.
    GRADLE_OPTS = '-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2 "-Dorg.gradle.jvmargs=-Xmx3g -XX:MaxMetaspaceSize=1g" -Dorg.gradle.project.kotlin.compiler.execution.strategy=in-process'
}
$apk = Join-Path $app 'build\app\outputs\flutter-apk\app-release.apk'
function Invoke-Step([string]$Name, [string]$Program, [string[]]$Arguments, [hashtable]$With = @{}) {
    Write-Host "== $Name"
    if ((Invoke-Tool $Program $Arguments $With $app -Show).Code -ne 0) { throw "$Name failed (see above). No app was released." }
}
if (Test-Path -LiteralPath $apk) { Remove-Item -LiteralPath $apk } # an old build must never be taken for this one
Invoke-Step 'Packages' $flutter @('pub', 'get')
Invoke-Step 'Check the production settings' $dart @('tool/check_release.dart', $Settings)
Invoke-Step 'Generated code' $dart @('run', 'build_runner', 'build')
Invoke-Step 'Build and sign' $flutter @('build', 'apk', '--release', '--target-platform', $Platforms, "--dart-define-from-file=$Settings") $environment
$environment.Clear(); $password = $null

Write-Host '== Check the app'
$signed = Invoke-Tool (Join-Path $tools.FullName 'apksigner.bat') @('verify', '--print-certs', $apk)
if ($signed.Code -ne 0) { throw "The signature is not valid: $($signed.Output)" }
$found = @([regex]::Matches($signed.Output, 'certificate SHA-256 digest: ([0-9a-f]{64})') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
if ($found.Count -ne 1 -or $found[0] -ne $expected.Replace(':', '').ToLowerInvariant()) { throw 'The app is not signed with the upload key. Do not hand it out.' }
$badging = Invoke-Tool (Join-Path $tools.FullName 'aapt2.exe') @('dump', 'badging', $apk)
if ($badging.Output -notmatch "package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'") { throw 'The app could not be read. Do not hand it out.' }
$id, $code, $version = $Matches[1], $Matches[2], $Matches[3]
if ($id -ne $packageId) { throw "The app is $id, not $packageId. Do not hand it out." }
if ($badging.Output -match 'application-debuggable') { throw 'This is a debug build. Do not hand it out.' }

New-Item -ItemType Directory -Force -Path $OutputFolder | Out-Null
$name = "third-pillar-field-$version-$code-$commit$(if ($Rehearsal) { '-REHEARSAL-not-for-distribution' })"
$target = Join-Path $OutputFolder "$name.apk"
if (Test-Path -LiteralPath $target) { throw "$target exists already and was not replaced. Raise the build number in apps/field/pubspec.yaml for a new release." }
Copy-Item -LiteralPath $apk -Destination $target
$hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText("$target.sha256", "$hash  $name.apk`n")
$mapping = Join-Path $app 'build\app\outputs\mapping\release\mapping.txt'
if (Test-Path -LiteralPath $mapping) { Copy-Item -LiteralPath $mapping -Destination (Join-Path $OutputFolder "$name-mapping.txt") }
Write-Host ''
Write-Host "App:         $target"
Write-Host "Package:     $id, version $version, build $code, commit $commit"
Write-Host "SHA-256:     $hash"
Write-Host "Fingerprint: $expected"
Write-Host 'Next: write these lines in the release record, then follow docs/runbooks/field-app-release.md (install on one phone first).'
