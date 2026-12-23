# Field app device test results — 2026-12-18

## Environment

- Flutter 3.47.7 stable, Dart 3.13.5, Windows 11 26H2.
- `flutter devices` detected Windows desktop, Chrome, and Edge only.
- `flutter doctor -v` reports no Android SDK. No Android emulator or phone was attached; this host cannot run the iOS simulator.

## Results

| Check | Result | Device / notes |
|---|---|---|
| `flutter test integration_test` on Android emulator | Not run | No Android SDK or emulator available. |
| `flutter test integration_test` on Android phone | Not run | No Android device detected. |
| iOS simulator integration run | Not run | Requires macOS and Xcode. |
| iPhone integration run | Not run | No iOS device or Mac build host available. |
| Camera scanning | Not run | Requires a supported mobile camera. |
| SQLCipher rekey after sign-out/sign-in or wipe | Not run on device | Windows unit tests skip SQLCipher because this host uses plain SQLite. Linux CI covers SQLCipher unit tests, not on-device rekey behavior. |
| Android `FLAG_SECURE` | Not run | Requires Android device/emulator. |
| iOS app-switcher cover | Not run | Requires iOS simulator/device; native Swift changes are not compiled on Windows. |
| Network loss during a real sync | Not run | Requires a real device and network. |
| Hub mode with three phones | Not run | Hub mode is not implemented yet. |
| App kill during a handover | Not run | Requires a mobile integration target. |

## Work completed on this host

- Flutter unit/widget suite passed on Windows: 473 tests passed, 2 SQLCipher-specific tests skipped.
- Targeted device registration tests passed after adding iOS platform reporting: 4 tests passed.
- iOS permission descriptions, callback scheme, bundle ID, Keychain accessibility, and app-switcher cover are configured in source. The iOS target still needs a macOS build and simulator/device validation.

No device behavior is reported as passed. Repeat the unrun checks on the named platforms before field use.
