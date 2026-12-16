import 'package:flutter/foundation.dart';
import 'package:local_auth/local_auth.dart';

/// Asks the phone to prove the person holding it is its owner.
abstract class Authenticator {
  Future<bool> authenticate(String reason);
}

/// The phone's own screen lock: biometrics or the device PIN, pattern or password.
class LocalAuthAuthenticator implements Authenticator {
  LocalAuthAuthenticator([LocalAuthentication? auth])
    : _auth = auth ?? LocalAuthentication();
  final LocalAuthentication _auth;

  @override
  Future<bool> authenticate(String reason) =>
      _auth.authenticate(localizedReason: reason, biometricOnly: false);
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
  DateTime? _backgroundedAt;

  bool get locked => _locked;

  /// True when the phone said yes. A refusal or an error (for instance no screen lock set up) keeps the app locked.
  Future<bool> unlock({String reason = ''}) async {
    bool ok;
    try {
      ok = await _authenticator.authenticate(reason);
    } catch (_) {
      ok = false;
    }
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
