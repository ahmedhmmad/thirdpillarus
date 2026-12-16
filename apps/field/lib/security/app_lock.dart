import 'package:flutter/foundation.dart';
import 'package:local_auth/local_auth.dart';

/// Asks the phone to prove the person holding it is its owner.
abstract class Authenticator {
  Future<bool> authenticate(String reason);
}

/// The phone has no screen lock (PIN, pattern, password or biometrics) to unlock with.
class LockUnavailable implements Exception {
  const LockUnavailable();
}

/// The phone's own screen lock: biometrics or the device PIN, pattern or password.
class LocalAuthAuthenticator implements Authenticator {
  LocalAuthAuthenticator([LocalAuthentication? auth])
    : _auth = auth ?? LocalAuthentication();
  final LocalAuthentication _auth;

  /// Throws [LockUnavailable] when the phone has no screen lock set up; false when the person did not pass.
  @override
  Future<bool> authenticate(String reason) async {
    if (!await _auth.isDeviceSupported()) throw const LockUnavailable();
    try {
      return await _auth.authenticate(
        localizedReason: reason,
        biometricOnly: false,
      );
    } on LocalAuthException catch (e) {
      if (e.code == LocalAuthExceptionCode.noCredentialsSet) {
        throw const LockUnavailable();
      }
      rethrow;
    }
  }
}

/// The app lock: closed at start, opened by [unlock], closed again after [timeout] in the background.
class AppLock extends ChangeNotifier {
  AppLock(
    this._authenticator, {
    DateTime Function()? clock,
    this.timeout = const Duration(minutes: 2),
  }) : _clock = clock ?? DateTime.now;

  final Authenticator _authenticator;
  final DateTime Function() _clock;
  final Duration timeout;

  bool _locked = true;
  bool _unavailable = false;
  DateTime? _backgroundedAt;

  bool get locked => _locked;

  /// True when the last try found the phone has no screen lock at all (so trying again will not help).
  bool get unavailable => _unavailable;

  /// True when the phone said yes. A refusal or an error (for instance no screen lock set up) keeps the app locked.
  Future<bool> unlock({String reason = ''}) async {
    bool ok;
    var noLock = false;
    try {
      ok = await _authenticator.authenticate(reason);
    } on LockUnavailable {
      ok = false;
      noLock = true;
    } catch (_) {
      ok = false;
    }
    _unavailable = noLock;
    if (ok && _locked) {
      _locked = false;
      notifyListeners();
    }
    return ok;
  }

  void lock() {
    if (_locked) return;
    _locked = true;
    notifyListeners();
  }

  void didEnterBackground() => _backgroundedAt ??= _clock();

  void didReturnToForeground() {
    final since = _backgroundedAt;
    _backgroundedAt = null;
    if (since == null) return;
    final away = _clock().difference(since);
    // A clock set backwards while away is treated as too long: lock.
    if (away.isNegative || away >= timeout) lock();
  }
}
