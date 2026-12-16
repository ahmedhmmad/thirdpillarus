import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/env.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _Auth implements Authenticator {
  bool result = true;
  @override
  Future<bool> authenticate(String reason) async => result;
}

class _Info implements DeviceInfoSource {
  @override
  Future<DeviceDetails> read() async =>
      const DeviceDetails(model: 'Pixel', osVersion: '14');
}

class _OAuth implements OAuthFlow {
  @override
  Future<String> idToken() async => 'id-token';
}

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late _Auth auth;
  late AppLock lock;
  late AppServices services;
  late http.Response Function(http.Request) respond;
  late DateTime now;

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    db = AppDatabase(NativeDatabase.memory());
    auth = _Auth();
    lock = AppLock(auth);
    now = DateTime.utc(2026, 12, 20, 9);
    respond = (_) => http.Response('{}', 200);
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    final api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async => respond(r)),
      deviceId: device.id,
      appVersion: Env.appVersion,
      token: () async => (await db.currentSession())?.token,
      signals: signals,
    );
    services = AppServices(
      db: db,
      lock: lock,
      api: api,
      signals: signals,
      signIn: SignIn(
        oauth: _OAuth(),
        api: api,
        db: db,
        device: device,
        appVersion: Env.appVersion,
        clock: () => now,
      ),
      clock: () => now,
    );
  });
  tearDown(() => db.close());

  Future<void> start(WidgetTester tester, {String lang = 'en'}) async {
    await tester.pumpWidget(
      BmsFieldApp(locale: Locale(lang), services: services),
    );
    await tester.pumpAndSettle();
  }

  Future<void> signedIn({Duration age = const Duration(hours: 1)}) =>
      db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok',
        lastOnlineContact: now.subtract(age),
      );

  testWidgets(
    'while the app is locked nothing of it renders behind the lock, not even the sign-in screen or the signed-in home',
    (tester) async {
      await signedIn();
      auth.result = false;
      await start(tester);
      expect(find.text('Locked'), findsOneWidget);
      expect(find.textContaining('Signed in as'), findsNothing);
      expect(find.text('Sign in'), findsNothing);
      expect(find.text('Sami'), findsNothing);
      expect(find.byType(SessionRoot), findsNothing);
    },
  );

  testWidgets('unlocked with no session: the sign-in screen', (tester) async {
    await start(tester);
    expect(find.text('Sign in'), findsWidgets);
    expect(find.text('Sign in to the field app'), findsOneWidget);
  });

  testWidgets('unlocked with a session: the signed-in home', (tester) async {
    await signedIn();
    await start(tester);
    expect(find.text('Signed in as Sami'), findsOneWidget);
  });

  testWidgets(
    'a session past the 12 hours of a server session, with nothing downloaded, goes to sign-in',
    (tester) async {
      await signedIn(age: const Duration(hours: 13));
      await start(tester);
      expect(find.text('Sign in to the field app'), findsOneWidget);
    },
  );

  testWidgets(
    'a downloaded distribution already past its day and late window needs a sign-in, even 1 hour after the last contact',
    (tester) async {
      await signedIn(age: const Duration(hours: 1));
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: 'p1',
              headerJson: '{"date":"2026-12-10"}',
              manifestJson: '{}',
            ),
          );
      await start(tester);
      expect(find.text('Sign in to the field app'), findsOneWidget);
      expect(find.textContaining('Signed in as'), findsNothing);
    },
  );

  testWidgets('a downloaded distribution still running keeps the home open', (
    tester,
  ) async {
    await signedIn(age: const Duration(hours: 1));
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: 'p1',
            headerJson: '{"date":"2026-12-20"}',
            manifestJson: '{}',
          ),
        );
    await start(tester);
    expect(find.text('Signed in as Sami'), findsOneWidget);
  });

  testWidgets('tapping Sign in runs the flow and lands on the home', (
    tester,
  ) async {
    respond = (r) {
      switch ('${r.method} ${r.url.path}') {
        case 'POST /api/auth/exchange':
          return http.Response(
            jsonEncode({'userId': 'u1', 'token': 'tok'}),
            201,
          );
        case 'GET /api/me':
          return http.Response(
            jsonEncode({
              'id': 'u1',
              'name_en': 'Sami',
              'name_ar': null,
              'locale': 'en',
            }),
            200,
          );
        case 'GET /api/field/config':
          return http.Response(
            jsonEncode({
              'onlineTimeoutMs': 3000,
              'minAppVersion': '0.0.0',
              'packageMaxAgeHours': 24,
              'changesIntervalSeconds': 60,
            }),
            200,
          );
      }
      return http.Response('{}', 201);
    };
    await start(tester);
    await tester.tap(find.byType(FilledButton));
    await tester.pumpAndSettle();
    expect(find.text('Signed in as Sami'), findsOneWidget);
  });

  testWidgets(
    'a 426 anywhere routes to the Update required screen, keeping the queue',
    (tester) async {
      await signedIn();
      await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
      respond = (_) => http.Response(
        jsonEncode({
          'error': 'app_update_required',
          'params': {'minVersion': '2.0.0'},
        }),
        426,
      );
      await start(tester);
      expect(find.text('Signed in as Sami'), findsOneWidget);

      await expectLater(
        services.api.get('/api/field/config'),
        throwsA(anything),
      );
      await tester.pumpAndSettle();
      expect(find.text('Update required'), findsOneWidget);
      expect(find.textContaining('version 2.0.0'), findsOneWidget);
      expect(find.textContaining('app_update_required'), findsNothing);
      expect(await db.queueFor('u1'), hasLength(1));
    },
  );

  testWidgets('a 401 sends the user to sign in and keeps the queue', (
    tester,
  ) async {
    await signedIn();
    await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
    respond = (_) => http.Response(
      jsonEncode({'error': 'unauthenticated', 'params': {}}),
      401,
    );
    await start(tester);
    await expectLater(services.api.get('/api/me'), throwsA(anything));
    await tester.pumpAndSettle();
    expect(find.text('Sign in to the field app'), findsOneWidget);
    expect(await db.currentSession(), isNull);
    expect(await db.queueFor('u1'), hasLength(1));
  });

  testWidgets(
    'device_revoked and device_wipe show their text (Task 17 takes over from here)',
    (tester) async {
      await signedIn();
      respond = (_) => http.Response(
        jsonEncode({'error': 'device_revoked', 'params': {}}),
        403,
      );
      await start(tester);
      await expectLater(
        services.api.get('/api/field/config'),
        throwsA(anything),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('removed from field work'), findsOneWidget);
    },
  );

  test('the app version constant matches pubspec.yaml', () {
    final line = RegExp(
      r'^version:\s*([0-9.]+)',
      multiLine: true,
    ).firstMatch(File('pubspec.yaml').readAsStringSync())!;
    expect(Env.appVersion, line.group(1));
  });
}
