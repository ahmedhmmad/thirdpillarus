# Field app: signing and release

For the owner (holds the key and decides) and the operator (tests). Nothing here has been run with the real key, and no production app
has been built or handed out.

## Two apps, on purpose

| | Test app | Production app |
|---|---|---|
| Android package | `us.thirdpillar.field.test` | `us.thirdpillar.field` |
| Name on the phone | Third Pillar TEST, تجربة الركيزة الثالثة | Third Pillar Field, الركيزة الثالثة |
| Server | `staging.thirdpillar.us` | `app.thirdpillar.us` |
| Build | debug, by a developer | release, only by the holder of the key |
| Data | test families only | real families |

**Why two packages.** They are signed with different keys, and Android never lets an app with another key replace one that is installed.
With two packages both sit side by side, each with its own encrypted data and sign-in. The real app has the plain name because its
name can never change (owner, 2026-12-25).

**Old test apps (up to build 9) have the production name.** Android refuses to install the production app beside them. On every test
phone: send the queue until it is empty, uninstall the old test app, then install the new one. Uninstalling deletes what was not sent.
The new test app can sign in only after `cdk deploy` of the staging identity stack, which registers its new address.

- **The production package name is permanent once the first phone has it.** Changing it later means a new app on every phone.
- Only one of the two can be the hub of a local network at a time on the same phone. Close the other.
- Remove the test app from phones that go to an office, after its queue is empty: one icon, no confusion.

## Version 1.1.0: registering families

- **Order:** the migration (`0113_field_intake.sql`) and the API first, then the web, then the app. An app without its server only says that the form cannot be loaded; a server without the app changes nothing for phones in use.
- **Minimum version:** `/bms/field-app-min-version` does not need to rise. Version 1.0.0 goes on working for distributions.
- **Upgrade:** the phone database goes from version 9 to 10. Test the upgrade on a phone with unsent handovers and check that they are still there. An older build does not know the new database, so a rollback is a newer build, never the old APK.
- **Later changes to the form:** a phone may send a registration up to 14 days after it was filled in. A change of the registration payload may only add to it.
- **By hand, before the pilot:** the row "Family registration" of the [device matrix](../plans/2026-12-20-field-device-test-results.md). It has not been run.

## 1. The key (owner, once) `[secret]`

Android accepts an update only when it is signed with the same key. Whoever has the key and its password can publish an app that phones
accept as ours. Whoever loses both the key and its backup can never update the app again.

Needed: Windows, Android Studio (or a JDK 17+), two USB drives or one USB drive and a safe folder, a named custodian who is not the owner.

**An unused key already exists: keep it and make its checked backup.** The script asks for its password, then for a second, different
password for the backup:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\field-upload-key.ps1 -ExistingKey <path of the key> -BackupFolder E:\field-key-backup
```

Add `-Alias <name>` if the key was made with another name than `upload`. Only if there is no key, or nobody knows its password, create one:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\field-upload-key.ps1 -KeyFolder D:\Keys\field -BackupFolder E:\field-key-backup
```

The script refuses a folder inside a repository, never replaces a file, opens the backup and uses the key in it before it says
"checked", and shows only the fingerprint, which is public. Passwords are typed, not shown and not stored: at least 14 characters.

Then:
1. Write the fingerprint in the release record (a private document, not this repository).
2. Hand the USB drive to the custodian, and tell them the backup's password another way (a call). They store the two apart.
3. The custodian opens it once on their own computer: `keytool -list -keystore field-upload-key-backup.p12`. It must show the same SHA-256.

**If the key leaks or is lost:** before any phone has the app, make a new one. After that, a lost key is replaced by the backup. A leaked
key cannot be called back: stop releases, tell the offices to install nothing, and plan a new app (new package, queues sent first).

## 2. The settings file (operator)

Four public values of **production**, in a file such as `D:\Keys\field\production.json`:

```json
{
  "API_BASE_URL": "https://app.thirdpillar.us",
  "COGNITO_DOMAIN": "<VITE_COGNITO_DOMAIN of bms-prod-identity>",
  "COGNITO_CLIENT_ID": "<FieldClientId of bms-prod-identity>",
  "FIELD_SIGNING_PUBLIC_KEY": "<public key printed in production-launch.md, step 4.2>"
}
```

The build refuses missing or extra values and every address with "staging" in it. It cannot know whether the ids are production's: compare
them with the stack outputs, the two of you.

## 3. Build and check (holder of the key)

Before: production runs the same commit (`production-launch.md`, 5.1), CI is green, and `version:` in `apps/field/pubspec.yaml` has a higher
number after the `+` than every app handed out before. Drive C: needs little if the caches are elsewhere:

```powershell
git fetch; git checkout --detach origin/main
$env:PUB_CACHE = 'D:\flutter-cache\pub'; $env:GRADLE_USER_HOME = 'D:\flutter-cache\gradle'
powershell -ExecutionPolicy Bypass -File scripts\field-release-apk.ps1 -Key D:\Keys\field\field-upload-key.p12 `
  -Settings D:\Keys\field\production.json -OutputFolder D:\Releases -Fingerprint <from the release record>
```

It stops, with the reason, when the code is not the approved `main`, the settings are wrong, the password or the key is not the right one, or the
finished app has another signature, another package or is a debug build. It leaves the app, its SHA-256 and (when made) `mapping.txt`, which
is needed to read crash reports. Copy its last lines to the release record. `-Rehearsal` builds unmerged code for a try-out and names the file so.

`flutter build apk --release` without a key stops with "This release has no signing key". Debug builds need no key.

## 4. Before handing it out (operator, one spare phone)

The release app is optimized, so test this file, not the debug app: sign in, download a test list, scan with the camera, hand over with the
network off, switch it on and see the queue empty, signature and photo, supervisor PIN, local network with a second phone, restart the phone, wipe
from the Devices page. Then install the previous version, fill its queue, install the new one **over** it: the queue must still be there. Check the
[device matrix](../plans/2026-12-20-field-device-test-results.md).

Test lists on production must not use real families: use one test location and family, and cancel and archive them before the go or no-go.

## 5. Hand it out

- Send the file and its SHA-256 by a channel only staff can read. On the phone: allow installing from that app once, install, take the permission away.
  Google Play Protect may warn about an app it does not know; that is expected for an app outside the store.
- Start with one office (`production-launch.md`, part 8), and [the quick start](field-staff-quick-start.md).
- **Update:** build with a higher number, install over the old one. Never uninstall, never clear storage: both delete what was not sent.
- **Force an update:** only when every phone can get the new one and all queues are empty: write down the old value of `/bms/field-app-min-version`, set the
  new version, release the API. Older apps are then refused with the reason. **Undo:** the old value and a release.
- **Bad release:** Android refuses an older number. Build the last good code with a higher number and hand that out.
- A store (managed Google Play) is a later choice. It needs an account, the [listing](../store/field-listing.md) and privacy texts, and it signs with this key as the upload key.

## The test app (developer)

```sh
cd apps/field && flutter build apk --debug --dart-define-from-file=<staging settings file>
```

It is signed with the debug key of the computer that builds it (`%USERPROFILE%\.android\debug.keystore`). Another computer has another key and cannot
update test apps already installed: **copy that file to a safe place.** It protects nothing secret, but losing it means uninstalling every test app.

**When staging moves to `staging.thirdpillar.us`** (`production-launch.md`, 2.4): old test apps have the old address built in. Send every queue first, then
install the new test app over the old one. A phone that misses this keeps its data; it only cannot send or sign in until it gets the new test app.

## iOS

On macOS open the Runner workspace, select the approved team and provisioning profile, verify the bundle identifier and iOS 15 minimum, and run RunnerTests. Check that the SQLCipher native library is linked and that an encrypted database cannot be reopened without its key. Verify localized permissions and app-switcher protection. Run the simulator and iPhone matrix. Build with `flutter build ipa --release --dart-define-from-file=/secure/field-client.json`. Validate the archive in Organizer and record its checksum. Review the app and SDK privacy manifests and encryption declarations. Include SQLCipher, TLS, package signatures and PIN hashing in the export review. Obtain the operator's compliance determination before answering store questions.
