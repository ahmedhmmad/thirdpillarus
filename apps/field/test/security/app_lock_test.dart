import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/security/app_lock_gate.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:local_auth/local_auth.dart';

class _Auth implements Authenticator {
  _Auth(this.result);
  bool result;
  int calls = 0;
  @override
  Future<bool> authenticate(String reason) async {
    calls++;
    return result;
  }
}

void main() {
  unavailableTests();
  test('starts locked; a failing authenticator keeps it locked, a passing one opens it', () async {
    final auth = _Auth(false);
    final lock = AppLock(auth);
    expect(lock.locked, isTrue);
    expect(await lock.unlock(), isFalse);
    expect(lock.locked, isTrue);
    auth.result = true;
    expect(await lock.unlock(), isTrue);
    expect(lock.locked, isFalse);
  });

  test('an authenticator that throws counts as a failure', () async {
    final lock = AppLock(_Throws());
    expect(await lock.unlock(), isFalse);
    expect(lock.locked, isTrue);
  });

  test('locks again after 2 minutes in the background, not before', () async {
    var now = DateTime.utc(2026, 12, 1, 9);
    final lock = AppLock(_Auth(true), clock: () => now);
    await lock.unlock();

    lock.didEnterBackground();
    now = now.add(const Duration(minutes: 1, seconds: 59));
    lock.didReturnToForeground();
    expect(lock.locked, isFalse);

    lock.didEnterBackground();
    now = now.add(const Duration(minutes: 2));
    lock.didReturnToForeground();
    expect(lock.locked, isTrue);
  });

  testWidgets(
    'the gate shows nothing of the app while locked and the app once unlocked',
    (tester) async {
      final auth = _Auth(false);
      final lock = AppLock(auth);
      await tester.pumpWidget(
        MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: AppLockGate(
            lock: lock,
            child: const Text('SECRET FAMILY LIST'),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('SECRET FAMILY LIST'), findsNothing);
      expect(find.text('Locked'), findsOneWidget);
      expect(
        find.text(
          'Could not unlock. Use the phone screen lock (PIN, pattern, fingerprint or face) and try again.',
        ),
        findsOneWidget,
      );

      auth.result = true;
      await tester.tap(find.text('Unlock'));
      await tester.pumpAndSettle();
      expect(find.text('SECRET FAMILY LIST'), findsOneWidget);
    },
  );
}

class _Throws implements Authenticator {
  @override
  Future<bool> authenticate(String reason) => throw Exception('no screen lock');
}

class _NoLock implements Authenticator {
  @override
  Future<bool> authenticate(String reason) => throw const LockUnavailable();
}

class _FakeLocalAuth extends LocalAuthentication {
  _FakeLocalAuth({this.supported = true, this.throwCode});
  final bool supported;
  final LocalAuthExceptionCode? throwCode;

  @override
  Future<bool> isDeviceSupported() async => supported;

  @override
  Future<bool> authenticate({
    required String localizedReason,
    Iterable<Object> authMessages = const <Object>[],
    bool biometricOnly = false,
    bool sensitiveTransaction = true,
    bool persistAcrossBackgrounding = false,
  }) async {
    if (throwCode != null) throw LocalAuthException(code: throwCode!);
    return true;
  }
}

void unavailableTests() {
  test(
    'a phone with no screen lock: the lock says unavailable, not just failed',
    () async {
      final lock = AppLock(_NoLock());
      expect(lock.unavailable, isFalse);
      expect(await lock.unlock(), isFalse);
      expect(lock.unavailable, isTrue);
      expect(lock.locked, isTrue);
    },
  );

  test('another failure does not claim the screen lock is missing', () async {
    final lock = AppLock(_Throws());
    await lock.unlock();
    expect(lock.unavailable, isFalse);
  });

  test(
    'LocalAuthAuthenticator: device not supported -> LockUnavailable',
    () async {
      final a = LocalAuthAuthenticator(_FakeLocalAuth(supported: false));
      await expectLater(a.authenticate('x'), throwsA(isA<LockUnavailable>()));
    },
  );

  test('LocalAuthAuthenticator: noCredentialsSet -> LockUnavailable, other codes stay a failure', () async {
    await expectLater(
      LocalAuthAuthenticator(
        _FakeLocalAuth(throwCode: LocalAuthExceptionCode.noCredentialsSet),
      ).authenticate('x'),
      throwsA(isA<LockUnavailable>()),
    );
    expect(
      await AppLock(
        LocalAuthAuthenticator(
          _FakeLocalAuth(throwCode: LocalAuthExceptionCode.userCanceled),
        ),
      ).unlock(),
      isFalse,
    );
    expect(
      await LocalAuthAuthenticator(_FakeLocalAuth()).authenticate('x'),
      isTrue,
    );
  });

  testWidgets(
    'the gate shows field_lock_unavailable instead of the generic failure',
    (tester) async {
      final lock = AppLock(_NoLock());
      await tester.pumpWidget(
        MaterialApp(
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: AppLockGate(lock: lock, child: const Text('SECRET')),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('no screen lock set up'), findsOneWidget);
      expect(find.textContaining('Could not unlock'), findsNothing);
      expect(find.text('SECRET'), findsNothing);
    },
  );
}
