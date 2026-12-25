# Field verification, 20 December 2026

The Windows host now has a local Android SDK. The SDK has no emulator executable. No phone, Mac or live service was used. All automated fixtures were synthetic.

| Revision and scope | Result |
| --- | --- |
| Hub shutdown, country switch and transport | 27 passed |
| eb948c9 plus the PR 34 fixes, Windows Flutter suite | 500 passed, 2 skipped |
| Host authorization, navigation, sign-out and distribution screens | 53 passed, including English and Arabic |
| 73a70f4 plus the PR 34 fixes, Windows Flutter suite | 503 passed, 2 skipped |
| 4666522 plus the PR 34 fixes, Windows Flutter suite | 507 passed, 2 skipped |
| Hub transfer, 985a4b7 | One database test and 42 Flutter checks passed |
| Offline pooled assistance, 48eec42 | 32 sync checks and 76 Flutter checks passed |
| Held trust, 70236af | Three focused API checks and 59 Flutter checks passed |
| Camera attachments, f63160d | 12 API file tests, 98 Flutter checks and a separate cash receipt check passed |
| f63160d plus the PR 34 fixes, Windows Flutter suite | 514 passed, 2 SQLCipher checks skipped |
| e25ccc8 staff decisions, sync, packages, full field journey and flagged events | 84 passed across five suites |
| fe045db dashboard and Tools | Four widget tests passed. Reviewed both screens in English and Arabic at 360 x 780. Navigation also tested with double text. |
| efa1402 camera recovery and cd223f1 platform resources | 32 focused checks passed. The first combined journey tapped Save while camera recovery was pending. d3838a7 waits for the real button to become enabled. |
| 3503919 plus PR 34 fixes | 523 passed, two SQLCipher checks skipped. Android debug version 1.0.0+2 passed signature verification. |
| Additional API, card-holder, distribution and contract checks | 97 passed, one shared schema failure. Repeated file kinds could pass validation. 3d6ff90 rejects repeated kinds on the server and hub. Both schema suites then passed all 23 checks. |
| e83d5e3 dashboard | Six tests passed, including both languages, restoring the language choice, station and address details, late dates, visual baselines and 200% text. |
| e83d5e3 plus PR 34 fixes, Windows Flutter suite | Analysis clean. 525 passed, two SQLCipher checks skipped. |
| Final upload and schema regression | All 35 checks passed across the local upload API and the two shared contract suites. |

The Android evaluation artifact is `ThirdPillar-field-e83d5e3.apk`, version 1.0.0+2, package `us.thirdpillar.field`, minimum API 26 and target 36. Android signature verification passed. It is a debug build. SHA-256 is `1B5D7B6FB0541C44551CDA9DF77C9C152838CD4AF6AEE65CCF9C50F216964F3C`.

The focused suites overlap with the full runs. The full runs include Windows goldens. The new navigation has functional widget tests. Screen reader behavior, wider screen coverage at 200% and full design parity still need review. The Windows database tests do not establish mobile encryption behavior. The isolated Android evaluation copy includes the separate sign-in and country fixes from PR 34 without merging branches. All backend tests used local fixtures. See the [staff quick start](../runbooks/field-staff-quick-start.md) for how to reach the new controls.

## Outstanding device checks

Record OS, model, app revision, locale and observed result for each run. Use synthetic accounts and distributions. Run `flutter test integration_test -d <device-id>` on each supported target before the manual checks.

| Target | Test and pass condition | Result |
| --- | --- | --- |
| Android emulator and phone | Scan head and spouse cards. Both reach the same entitlement and the scanned person is the collector. Verify capture is blocked in screenshots and recents. | Not run |
| iOS 15+ simulator and iPhone | Verify redirect, Face ID, bilingual camera and local network prompts, app switcher cover and gateway tests in RunnerTests. | Not run |
| Both platforms | Kill the process after saving a signature, during transfer and before acknowledgement. Reopen, reconnect and verify one event with one linked receipt, or an actionable queue entry. | Not run |
| Both platforms | Sign out and back in with an empty queue. Verify SQLCipher rekey and that the prior database cannot be opened with the new key. | Not run |
| Three phones | Use one assigned Android hub and two scanners without internet. Race the two cards, verify one acceptance and a duplicate with staff and time. Disconnect the hub, check required mode refuses, reconnect and replay. | Not run |
| Supervisor | Try five incorrect PINs, restart and verify lockout persists. Verify another device or distribution cannot reuse the approval. | Not run |
| Backup takeover | Drain and retire the primary online. Verify the enrolled supervisor can authorize the replacement, a stale host cannot restart and refreshed scanners discover the replacement. | Not run |
| Queue recovery | Confirm another user or revoked phone cannot upload. A deactivated recording user can send only their own pending items, which reach review. Confirm recovery exits after upload. | Not run |
| Assistance | Record offline, reconnect twice and verify one pooled event. Confirm held balances stay unchanged until independent approvals. | Not run |
| Family registration (1.1.0, real Android phone, test data) | Register a family in airplane mode with the camera, a finger signature and a thumbprint photo. Repeat with TalkBack in Arabic and with 200% text. Force stop the app while the camera is open: after the restart the photo is with the right person and type, or it is asked for again, and nothing else is lost. Reconnect: one family waits for review, its photos and signature open on the web, and no answer is left on the phone. | Not run |
| Camera | Check the correct family after process death, absence from gallery, orientation, no EXIF, encrypted app storage, interrupted transfer and verified retry. | Not run |
