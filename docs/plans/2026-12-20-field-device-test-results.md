# Field verification, 20 December 2026

The Windows host now has a local Android SDK. The SDK has no emulator executable. No phone, Mac or live service was used. All automated fixtures were synthetic.

| Revision and scope | Result |
| --- | --- |
| Hub shutdown, country switch and transport | 27 passed |
| eb948c9 plus the PR 34 fixes, Windows Flutter suite | 500 passed, 2 skipped |
| Host authorization, navigation, sign-out and distribution screens | 53 passed, including English and Arabic |
| 73a70f4 plus the PR 34 fixes, Windows Flutter suite | 503 passed, 2 skipped |

The focused suites overlap with the full runs. The full runs include existing Windows goldens. The new navigation has functional widget tests. Its visual parity, screen reader behavior and 200% text scaling still need review. The Windows database tests do not establish mobile encryption behavior.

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

Backup takeover, restricted queue sessions, offline assistance, held journals and family document uploads need implementation and dedicated tests before field acceptance.
