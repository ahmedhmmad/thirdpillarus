# Field app release readiness

This document is a preparation checklist. It does not authorize a store submission or production deployment.

## Current build configuration

- Android application ID: `us.thirdpillar.field`.
- Android minimum SDK: 26; Google Play target SDK: 36.
- iOS minimum version: 15.0. iOS builds and signing must be validated on macOS with Xcode.
- Release builds require a maintainer-provisioned signing key in `android/key.properties`. The file is ignored by Git. Never commit the keystore or its passwords.
- App version is currently `0.1.0+1`; increment the build number for each distributed release.
- The app build also needs environment-specific `API_BASE_URL`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID`, and `FIELD_SIGNING_PUBLIC_KEY` Dart defines. Use the environment's public signing key only; never put the private signing key in a mobile build.

## Before distributing an Android build

- [ ] Confirm the intended distribution channel and whether Google Play should be used. The current app is for staff; managed/private distribution may fit better than a public listing.
- [ ] Provision and back up the Android upload key through the maintainer's approved process. Add only local values to `android/key.properties`.
- [ ] Build a signed AAB with production client configuration and verify its application ID, version, target SDK, and signing certificate.
- [ ] Run the offline, encrypted-database, wipe, camera, queue recovery, and network-loss journeys on supported physical Android devices.
- [ ] Complete store data safety declarations based on the final SDK inventory and actual collection flows.
- [ ] Obtain approved English and Arabic store names, descriptions, screenshots, icon artwork, support contact, and privacy policy URL.
- [ ] Complete a maintainer review of release access and key backup before uploading anything to a store.

Google Play policy currently requires new apps and updates to target Android 16/API 36 or higher starting August 31, 2026. Recheck the policy at submission time: <https://support.google.com/googleplay/android-developer/answer/11926878>.

## Before distributing an iOS build

- [ ] Validate the iOS platform changes on a Mac with the supported Xcode version, simulator, and physical device.
- [ ] Confirm the maintainer's Apple Developer Team ID, bundle identifier, signing certificate, and provisioning profile.
- [ ] Review every integrated SDK for current privacy manifest and signature requirements; validate the app's privacy manifest and App Store privacy disclosures against actual data flows.
- [ ] Run the offline, encrypted-database, wipe, camera/photo, queue recovery, and network-loss journeys on supported physical iPhones.
- [ ] Obtain approved Arabic display name, store listing, screenshots, support contact, and privacy policy URL.

Apple's third-party SDK privacy manifest and signature requirements are documented at <https://developer.apple.com/support/third-party-SDK-requirements/>. App Store privacy details are required for submissions: <https://developer.apple.com/app-store/app-privacy-details/>.

## Owner inputs still needed

- Public App Store / Play Store listing versus private managed distribution.
- Approved English and Arabic app names and listing copy.
- Privacy policy URL and support contact for the listings.
- App icon artwork from the approved design source.
- Android signing key custody and backup owner.
- Apple Developer Team ID and distribution profile owner.
- Whether macOS CI should be enabled and its budget owner.
- Final approval after signed candidate builds and physical-device checks are available.

No store account, signing credential, AWS account, production data, release upload, or deployment is used by this checklist.
