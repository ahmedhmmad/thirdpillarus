# Phase 3d status and sequencing

The software of Phase 3d is complete on this branch, apart from iPhone builds and family intake on the phone, which are not part of it. It has not been tested on real phones. See `2026-12-18-bms-phase-3d-field-extended.md` for the implementation plan and `2026-12-22-phase-3d-completion.md` for the completion rules.

## Roadmap dependency

The December 18 completion brief on `feat/3c-followups` permits Phase 3d work in parallel with Phase 4b. Migrations are 0099 to 0106 (first written as 0090 to 0097 and renumbered when `main`, already applied to staging up to 0098, was merged in). The current branch includes the Phase 4b head and spouse contract. The scanned holder identifies the collector and both cards share the household entitlement.

## Present groundwork

- iOS project configuration, platform registration, Keychain options, permission strings, callback scheme, and app-switcher privacy cover are present on this branch.
- A fake-platform registration test and device test results note are included.
- No iOS/Xcode build or physical iOS device test was run; this Windows host has no Xcode environment.
- The package response can carry a separately signed, distribution-scoped staff credential. The phone checks its signature and expiry. A loopback test exercises pinned TLS, local roster checks, transactional queue writes, conflicting retries and duplicate reporting. It uses a temporary test certificate.
- An assigned Android lead can register a per-distribution certificate fingerprint and start or stop hosting. OkHttp TLS generates the certificate on the host. The key stays in platform secure storage. Migration 0099 stores only the public pin and assignment. The shared package schema adds optional hub metadata to the first signed chunk. The relay requires the registered device and a valid scanner credential.
- For a device test, enable the Android hotspot, register the hub online and download fresh scanner packages after registration. Join the hotspot on the scanners. The Android scanner tries the Wi-Fi gateway on port 38443 when the API gives no answer. It retains a copy of an acknowledged handover under the original UUID. A duplicate reports the original staff member and time.
- Test backup takeover, receipt recovery across process death, delayed uploads, iOS discovery and three-phone operation before deployment. A planned transfer requires the primary to send its queue and release online. If the primary is lost or broken, the new host says so with a reason. In both cases a supervisor approves with a PIN, the new host needs internet to register, and scanners then download the distribution again. While it hosts, the phone runs an Android foreground service so that a locked screen should not stop it. The host currently requires the Android hotspot to be enabled manually.
- Supervisor approval uses distribution-specific six-digit PINs and Argon2. Five failures lock the credential. Refresh packages after enrollment so a hub can check a scanner's supervisor. Verify the signed policy for the assigned country.
- Queue recovery authorizes only declared items on the original device for the original staff member. The audited session is short lived and exits after sending. A deactivated user's handovers need review. Aid already given is recorded for review, not refused, when the distribution is pending, closed or cancelled or when the receipt is missing.
- An assigned list can enable a separate offline assistance form for pooled aid. The phone UUID is the event identifier on retry.
- Signed lists with heldReview enable offline trust handovers. Their event is recorded immediately but the balance does not change until an independent manager approves and Finance posts it. Use Needs review, Money. A Country Manager or Finance can reject it, and a Country Manager can move it to sadaqah. A Country Manager's rejection reverses the record at once. A Finance rejection opens a reversal request that a Country Manager decides. A payout or a wakalah revocation is refused while handovers wait.
- Camera attachments are optional JPEGs. They cannot replace a cash receipt. Each is encrypted before queue storage and uploaded only after its collection is accepted. Refresh lists to receive the attachments capability.
- Migrations 0099 through 0106 and their compatible API are prerequisites for all features. An APK by itself cannot enable them. Do not discard queued records when upgrading.

## Remaining verification

See [device test results](2026-12-20-field-device-test-results.md). Verify the device journeys with synthetic accounts, including recovery after loss of connectivity and a three-phone hub. Test the hub with its screen locked, the hotspot connection of the scanners, and the notification permission prompt. Confirm iOS builds and signing on macOS before release. No paid macOS CI has been added.

## Design coverage

The local Figma export supplied the screen inventory. The Flutter app keeps the staff site's typography, colors and logo. The [staff guide](../runbooks/field-staff-quick-start.md) gives the English and Arabic paths.

| Reference flow | Flutter behavior | Verification still needed |
| --- | --- | --- |
| Start, access, country and system states | Native splash, device unlock, organizational sign-in, restricted upload, country picker, update and blocked-device screens | Installed startup on Android and iOS, system prompts, native callbacks and privacy cover |
| Home, distributions and detail | Dashboard, all assigned lists, expandable location, stations and late window, download and resume | Compare nonempty live layouts and tablet spacing with the approved reference |
| Scan, result, lookup and family | Camera and typed entry, local or remote classification, matching card holder, search and identity check | Real cameras, glare, two card holders racing at different stations |
| Handover, signature, photo, PIN and receipt | Receipt screen with signature, thumbprint or paper. The supervisor dialog is conditional. A separate camera action attaches supporting documents. | Restart during capture, Android and iOS rotation, accessible focus and actual upload interruption |
| Queue, local network, assistance and account | Queue tab, distribution-scoped Tools, optional form on the family screen, language and lock controls under the signed-in name | Network transition on physical phones, roles on freshly provisioned packages, screen reader navigation |

The app groups actions by the current assignment and recipient. It does not expose Figma's simulated connection, approval or result controls. The [preview renders](../store/previews/) cover Home and Tools. They do not establish pixel parity for every screen.

This status note does not authorize a merge, deployment, cloud access, or release.
