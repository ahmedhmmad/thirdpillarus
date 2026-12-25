# Field app release runbook

This is an operator checklist. No submission or deployment has been made. The Android debug APK is for controlled evaluation only.

Only staging evaluation is authorized. The first planned distribution is an internal Android APK. This app needs the server of the same revision: migrations 0099 to 0113 and their API. Check which migrations staging has, and deploy the merged revision to staging before testing connected workflows. Keep signing on hold until the owner names a backup custodian and authorizes signing. An unused key already exists. Do not generate a replacement. Preserve any debug installation with unsent work.

## Version 1.1.0: registering families

- **Order:** the migration (`0113_field_intake.sql`) and the API first, then the web, then the app. An app without its server only says that the form cannot be loaded; a server without the app changes nothing for phones in use.
- **Minimum version:** `/bms/field-app-min-version` does not need to rise. Version 1.0.0 goes on working for distributions.
- **Upgrade:** the phone database goes from version 9 to 10. Test the upgrade on a phone with unsent handovers and check that they are still there. An older build does not know the new database, so a rollback is a newer build, never the old APK.
- **Later changes to the form:** a phone may send a registration up to 14 days after it was filled in. A change of the registration payload may only add to it.
- **By hand, before the pilot:** the row "Family registration" of the [device matrix](../plans/2026-12-20-field-device-test-results.md). It has not been run.

## Before signing

1. Confirm an approved revision that includes the country, queue and sign-in fixes, and check API, migrations and mobile package compatibility. Require green CI and the completed [device matrix](../plans/2026-12-20-field-device-test-results.md). Test upgrades with a populated offline queue. Preserve pending work across the upgrade.
2. Confirm the app identity `us.thirdpillar.field`, localized display names, icons, support address and privacy URL. Review the [listing drafts](../store/field-listing.md). Confirm current store SDK, screenshot and disclosure requirements in the chosen channel.
3. The staging candidate uses `1.1.0+6` in `apps/field/pubspec.yaml`. Confirm the staging API accepts `tokenHash` before testing online scans. See the [demo procedure](field-staging-demo.md). Confirm the next build number against the actual distribution history before signing. Match `Env.appVersion` to the part before the plus. Increment N for every upload and bump the public version for each rollout.
4. Use Flutter 3.47 and the project lockfile. From `apps/field` run `flutter pub get`, `dart run build_runner build`, `flutter gen-l10n`, `flutter analyze` and `flutter test`. Review both language goldens. Supply an operator-controlled file with the API origin, sign-in domain, public client ID and package verification public key. Exclude credentials and private keys from all client builds.

5. From `apps/field`, run `dart tool/check_release.dart /secure/field-client.json` before either platform build. Stop on failure. Include exactly `API_BASE_URL` (HTTPS origin without trailing slash), `COGNITO_DOMAIN` (hostname or HTTPS origin), `COGNITO_CLIENT_ID` and `FIELD_SIGNING_PUBLIC_KEY` (base64 of 32 raw bytes). This offline check verifies structure only. Independently compare all four values with the approved production settings.

## Android

After explicit approval, confirm the signing identity with the owner. Have the designated custodian verify recovery from an encrypted backup before the first internal distribution. Keep the keystore outside the checkout.

Place the absolute keystore path and matching values under `storeFile`, `storePassword`, `keyAlias` and `keyPassword` in the ignored `android/key.properties`. On Windows use forward slashes for paths. Restrict access to the signing user. Do not print this file or include it in a build archive.

```sh
flutter build apk --release --dart-define-from-file=/secure/field-client.json
apksigner verify --print-certs build/app/outputs/flutter-apk/app-release.apk
```

Check signing identity against the approved signing certificate, compute SHA-256 and archive the checksum and shrinker mapping with the exact revision. Install the optimized APK on a dedicated internal test device. Exercise authentication redirects, SQLite, scanner, Wi-Fi hub, PINs, pending uploads and wipe. Investigate any shrinker errors before rollout.

## iOS

On macOS open the Runner workspace, select the approved team and provisioning profile, verify the bundle identifier and iOS 15 minimum, and run RunnerTests. Check that the SQLCipher native library is linked and that an encrypted database cannot be reopened without its key. Verify localized permissions and app-switcher protection. Run the simulator and iPhone matrix. Build with `flutter build ipa --release --dart-define-from-file=/secure/field-client.json`. Validate the archive in Organizer and record its checksum. Review the app and SDK privacy manifests and encryption declarations. Include SQLCipher, TLS, package signatures and PIN hashing in the export review. Obtain the operator's compliance determination before answering store questions.

## Distribution and recovery

Recommend managed private distribution for organization-owned devices. Managed Google Play and Apple Business Manager custom apps can limit availability to approved organizations. A public listing offers broad discovery and still needs staff authentication. Closed Play testing and TestFlight suit a pilot with invited staff. Confirm enrollment, device management, expiry and support arrangements with the owner first.

After owner approval the operator uploads the verified artifact to the selected channel, completes disclosures and attaches reviewed synthetic screenshots. Start with a small staff group. Check sign-in, stale-package handling, duplicate decisions, receipt completion and pending queue counts before expanding by country. Stop expansion on any unreconciled handover.

Only after staff can install the update and pending queues have a recovery path should an authorized operator raise `/bms/field-app-min-version`. Follow [first deployment](first-deploy.md) to refresh the API environment and verify behavior with an older test client. Record the previous value. To recover, halt rollout, restore the previous minimum and refresh the API environment. Ship the last compatible code with a higher build number after testing any schema changes. Do not uninstall, clear storage or discard unsent work to roll back.
