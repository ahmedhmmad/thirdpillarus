# Third Pillar Field app

Flutter app for field staff: sign in, download a distribution, scan family cards and tokens,
confirm handovers online or fully offline, and register families online or offline (`lib/intake/`,
`lib/screens/intake/`; plan: `docs/plans/2026-12-25-bms-field-intake.md`). Android remains supported (`minSdk 26`); iOS integration targets iOS 15+
and needs a macOS build and simulator/device validation before field use. The generated `ios/` folder
is not built or tested yet.

Flutter 3.47 (stable). Two Android apps: debug builds are the test app
`us.thirdpillar.field.test` ("Third Pillar TEST", staging), release builds are the production app `us.thirdpillar.field`. Always set `PUB_CACHE` and `GRADLE_USER_HOME`
to a drive with space before running flutter (the maintainers use `D:/flutter-cache/pub` and
`D:/flutter-cache/gradle`).

## Languages

English and Arabic (RTL). The ARB files in `lib/l10n/` are written from `packages/shared/src/i18n` by
`pnpm field:arb` (run it from the repository root after changing a shared string, and commit the result).
`flutter pub get` then generates `lib/l10n/app_localizations*.dart` (not committed). Numbers always use Latin digits.

## Settings

Passed with `--dart-define` (see `lib/env.dart`): `API_BASE_URL`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID`,
`FIELD_SIGNING_PUBLIC_KEY`. `COGNITO_DOMAIN` is the bare host of the hosted UI (staging: `auth.thirdpillar.us`, the custom
domain), without `https://`. The sign-in redirect is `<application id>://auth` (the `FieldClient` app client of that environment).
`Env.appVersion` (sent as `X-App-Version`) must equal `version:` in `pubspec.yaml`; a test checks it.

## Create an Android emulator (once, not committed)

With the Android SDK command-line tools on your path:

```
sdkmanager "system-images;android-35;google_apis;x86_64"
avdmanager create avd -n bms_pixel -k "system-images;android-35;google_apis;x86_64" -d pixel_6
emulator -avd bms_pixel
```

## Run against staging

```
cd apps/field
flutter pub get
flutter run -d emulator-5554 \
  --dart-define=API_BASE_URL=<staging API URL> \
  --dart-define=COGNITO_DOMAIN=auth.thirdpillar.us \
  --dart-define=COGNITO_CLIENT_ID=<staging FieldClient id> \
  --dart-define=FIELD_SIGNING_PUBLIC_KEY=<staging public key>
```

## Build an APK

```
flutter build apk --debug \
  --dart-define=API_BASE_URL=... --dart-define=COGNITO_DOMAIN=... \
  --dart-define=COGNITO_CLIENT_ID=... --dart-define=FIELD_SIGNING_PUBLIC_KEY=...
```

The APK is at `build/app/outputs/flutter-apk/app-debug.apk`; use it for local testing. A release build stops without
the upload key: its holder builds it with `scripts/field-release-apk.ps1`, see `docs/runbooks/field-app-release.md`.

## Tests

```
flutter analyze
flutter test
```

The journeys in `test/journey/` hold the app and the API to one contract. For registering a family:

- `recorded_intake_answers.json`: what the real API answered. The app's test replays it.
- `recorded_intake_sent.json`: what the app sent. The API's test (`apps/api/src/modules/field/intake-journey.e2e.test.ts`)
  sends it to the real API.

After a change of what the phone sends or reads, set `RECORD_INTAKE_JOURNEY=1` and run the API test, `flutter test
test/journey/intake_journey_test.dart`, and the API test again, then commit both files.

The checks and the payload of the form are a Dart copy of the shared rules, kept equal by
`packages/shared/src/intake-vectors.json`: change a rule there first.

Golden tests (`test/goldens/`) are made on Windows and checked on Linux CI; `test/flutter_test_config.dart`
loads the real fonts and accepts up to 0.5% differing pixels (`goldenTolerance`). Update them with
`flutter test --update-goldens` and look at the PNGs before committing.
