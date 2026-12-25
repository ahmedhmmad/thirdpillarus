<#
.SYNOPSIS
Creates the key that signs the production field app, and an encrypted backup of it for the custodian. The owner runs it, once.
.DESCRIPTION
Android accepts an update only when it is signed with the same key. If this key and its backup are both lost, the app can never be
updated again: every phone would need a new app. See docs/runbooks/field-app-release.md.

  powershell -ExecutionPolicy Bypass -File scripts\field-upload-key.ps1 -KeyFolder D:\Keys\field -BackupFolder E:\field-key-backup

For a key that already exists, make and check only the backup by adding -ExistingKey <path of the key file>.
Shows the fingerprint of the certificate (public). Never shows, logs or stores a password.
.PARAMETER KeyFolder
Where the key is created: a folder on the owner's computer, outside every repository.
.PARAMETER BackupFolder
Where the encrypted backup goes: best a USB drive that is handed to the custodian.
#>
param(
    [string]$KeyFolder,
    [Parameter(Mandatory = $true)][string]$BackupFolder,
    [string]$ExistingKey,
    [string]$Alias = 'upload'
)
. (Join-Path $PSScriptRoot 'field-signing-common.ps1')

if ([bool]$KeyFolder -eq [bool]$ExistingKey) { throw 'Give either -KeyFolder (create a key) or -ExistingKey (back up a key you have).' }
$keytool = Find-Keytool
$backup = Join-Path $BackupFolder 'field-upload-key-backup.p12'
Assert-OutsideRepository $BackupFolder
if (Test-Path -LiteralPath $backup) { throw "$backup exists already and was not touched. Choose another folder." }

if ($ExistingKey) {
    $key = (Resolve-Path -LiteralPath $ExistingKey).Path
    $password = Read-Password 'Password of the existing key'
} else {
    Assert-OutsideRepository $KeyFolder
    $key = Join-Path $KeyFolder 'field-upload-key.p12'
    if (Test-Path -LiteralPath $key) { throw "A key exists already at $key and was not touched. A second key cannot update apps signed with the first one. To back it up use -ExistingKey." }
    $password = Read-NewPassword 'password of the key'
}
if ([IO.Path]::GetPathRoot([IO.Path]::GetFullPath($key)) -eq [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($BackupFolder))) {
    Write-Warning 'The key and its backup are on the same drive. Move the backup to another drive before you rely on it.'
}

if (-not $ExistingKey) {
    if (Test-Path -LiteralPath $KeyFolder) {
        Write-Warning "$KeyFolder existed before, so who can open it was not changed. Check that only you can."
    } else {
        New-Item -ItemType Directory -Path $KeyFolder | Out-Null
        # Only this Windows user can open the folder. Set before the key is written.
        $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        if ((Invoke-Tool 'icacls.exe' @($KeyFolder, '/inheritance:r', '/grant:r', "${user}:(OI)(CI)F")).Code -ne 0) { Write-Warning "Could not limit access to $KeyFolder to your user." }
    }
    $made = Invoke-Tool $keytool @('-genkeypair', '-keystore', $key, '-storetype', 'PKCS12', '-alias', $Alias, '-keyalg', 'RSA', '-keysize', '4096',
        '-validity', '18250', '-dname', 'CN=Third Pillar Field, O=Third Pillar', '-storepass:env', 'BMS_STORE', '-keypass:env', 'BMS_STORE') @{ BMS_STORE = $password }
    if ($made.Code -ne 0) { throw "The key was not created: $($made.Output)" }
}
$fingerprint = Get-KeyFingerprint $keytool $key $Alias $password
if (-not $fingerprint) { throw "The key at $key does not open with this password and the alias '$Alias'. No backup was made." }

$backupPassword = Read-NewPassword 'password of the backup, for the custodian'
while ($backupPassword -ceq $password) {
    Write-Host 'The backup needs a password of its own.'
    $backupPassword = Read-NewPassword 'password of the backup'
}
New-Item -ItemType Directory -Force -Path $BackupFolder | Out-Null
$copied = Invoke-Tool $keytool @('-importkeystore', '-noprompt', '-srckeystore', $key, '-srcalias', $Alias, '-srcstorepass:env', 'BMS_STORE', '-destkeystore', $backup,
    '-deststoretype', 'PKCS12', '-destalias', $Alias, '-deststorepass:env', 'BMS_BACKUP', '-destkeypass:env', 'BMS_BACKUP') @{ BMS_STORE = $password; BMS_BACKUP = $backupPassword }
# Open the backup as the custodian would: the same certificate, and the private key works (a signing request needs it).
$same = $copied.Code -eq 0 -and (Get-KeyFingerprint $keytool $backup $Alias $backupPassword) -ceq $fingerprint
$usable = $same -and (Invoke-Tool $keytool @('-certreq', '-keystore', $backup, '-alias', $Alias, '-storepass:env', 'BMS_BACKUP') @{ BMS_BACKUP = $backupPassword }).Code -eq 0
$password = $backupPassword = $null
if (-not $usable) {
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup }
    throw "The backup could not be verified and was removed. The key at $key is unchanged; run this again with -ExistingKey $key. $(if ($copied.Code -ne 0) { $copied.Output })"
}

Write-Host ''
Write-Host "Key:         $key"
Write-Host "Backup:      $backup (opened and checked)"
Write-Host "Fingerprint: $fingerprint"
Write-Host 'Next: write the fingerprint in the release record, give the backup to the custodian, and tell them its password by another way.'
