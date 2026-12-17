import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/data/key_store.dart';
import 'package:bms_field/env.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'support/queue_support.dart' show queueHandover, syncResponse;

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
  Future<http.Response?> Function(http.Request)? respondFirst;
  late DateTime now;
  late Directory files;
  final requests = <http.Request>[];

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    files = Directory.systemTemp.createTempSync('bms_app_');
    requests.clear();
    respondFirst = null;
    db = AppDatabase(NativeDatabase.memory());
    auth = _Auth();
    lock = AppLock(auth);
    now = DateTime.utc(2026, 12, 20, 9);
    respond = (_) => http.Response('{}', 200);
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    final api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async {
        requests.add(r);
        final held = await respondFirst?.call(r);
        return held ?? respond(r);
      }),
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
      filesDir: () async => files,
    );
  });
  tearDown(() async {
    await db.close();
    if (files.existsSync()) files.deleteSync(recursive: true);
  });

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

  /// Pushes a screen on top of the signed-in home, as Family, Scan and Receipt are.
  Future<void> pushSecret(WidgetTester tester) async {
    final context = tester.element(find.text('Signed in as Sami'));
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('SECRET FAMILY SCREEN')),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('SECRET FAMILY SCREEN'), findsOneWidget);
  }

  testWidgets(
    'locking while a pushed screen is open hides it too: nothing of the app is visible behind the lock, and unlocking starts from the home',
    (tester) async {
      await signedIn();
      await start(tester);
      await pushSecret(tester);

      lock.lock();
      await tester.pumpAndSettle();
      expect(find.text('Locked'), findsOneWidget);
      expect(find.text('SECRET FAMILY SCREEN'), findsNothing);
      expect(find.text('Signed in as Sami'), findsNothing);
      expect(find.byType(SessionRoot), findsNothing);

      await tester.tap(find.text('Unlock'));
      await tester.pumpAndSettle();
      expect(find.text('SECRET FAMILY SCREEN'), findsNothing);
      expect(find.text('Signed in as Sami'), findsOneWidget);
    },
  );

  testWidgets(
    'a 401 while a pushed screen is open closes it: sign-in shows, not the screen on top',
    (tester) async {
      await signedIn();
      await start(tester);
      await pushSecret(tester);
      respond = (_) => http.Response(
        jsonEncode({'error': 'unauthenticated', 'params': {}}),
        401,
      );
      await expectLater(services.api.get('/api/me'), throwsA(anything));
      await tester.pumpAndSettle();
      expect(find.text('SECRET FAMILY SCREEN'), findsNothing);
      expect(find.text('Sign in to the field app'), findsOneWidget);
    },
  );

  testWidgets(
    'signing out while a pushed screen is open lands on sign-in, not under the pushed screen',
    (tester) async {
      await signedIn();
      await start(tester);
      await pushSecret(tester);
      await tester.runAsync(() => services.signOut());
      for (var i = 0; i < 10; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 40)),
        );
        await tester.pump(const Duration(milliseconds: 100));
      }
      await tester.pumpAndSettle();
      expect(find.text('SECRET FAMILY SCREEN'), findsNothing);
      expect(find.text('Sign in to the field app'), findsOneWidget);
    },
  );

  testWidgets(
    'a 426 while a pushed screen is open closes it: Update required shows',
    (tester) async {
      await signedIn();
      await start(tester);
      await pushSecret(tester);
      respond = (_) => http.Response(
        jsonEncode({
          'error': 'app_update_required',
          'params': {'minVersion': '2.0.0'},
        }),
        426,
      );
      await expectLater(services.api.get('/api/me'), throwsA(anything));
      for (var i = 0; i < 10; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 40)),
        );
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(find.text('SECRET FAMILY SCREEN'), findsNothing);
      expect(find.textContaining('2.0.0'), findsWidgets);
    },
  );

  testWidgets(
    'a stale offline flag does not stop the last send before a wipe: the saved handovers go first',
    (tester) async {
      await signedIn();
      await queueHandover(db, n: 1, owner: 'u1');
      var syncs = 0;
      respond = (r) {
        if (r.url.path == '/api/field/sync') {
          syncs++;
          return syncResponse(r, null);
        }
        return http.Response('{"ok":true}', 200);
      };
      services.connection.report(false); // the last answer the app saw was a failure; the line has been back since
      final report = await tester.runAsync(
        () => services.wipeDevice(WipeReason.deviceRevoked),
      );
      expect(syncs, 1);
      expect(report!.lost, 0);
      expect(await db.select(db.queueItems).get(), isEmpty);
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
              activatedAt: Value(now),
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
            activatedAt: Value(now),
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
      // The settings the app reads at its start are what first meets the 426.
      await start(tester);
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

  group('the update gate (426)', () {
    final update = http.Response(
      jsonEncode({
        'error': 'app_update_required',
        'params': {'minVersion': '2.0.0'},
      }),
      426,
    );

    Future<void> pumpReal(WidgetTester tester, [int rounds = 6]) async {
      for (var i = 0; i < rounds; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 40)),
        );
        await tester.pump(const Duration(milliseconds: 40));
      }
    }

    testWidgets(
      'the queue is sent before Update required is shown; meanwhile the screen says it is sending',
      (tester) async {
        final release = Completer<void>();
        var syncs = 0;
        await signedIn();
        await queueHandover(db, n: 1, owner: 'u1');
        respond = (_) => update;
        respondFirst = (r) async {
          if (r.url.path != '/api/field/sync') return null;
          syncs++;
          await release.future;
          return syncResponse(r, null);
        };
        await tester.pumpWidget(
          BmsFieldApp(locale: const Locale('en'), services: services),
        );
        await pumpReal(tester);
        expect(syncs, 1);
        expect(find.byKey(const Key('update-sending')), findsOneWidget);
        expect(find.text('Update required'), findsNothing);

        release.complete();
        await pumpReal(tester);
        await tester.pumpAndSettle();
        expect(find.text('Update required'), findsOneWidget);
        expect(find.byKey(const Key('update-sending')), findsNothing);
        expect((await db.queueFor('u1')).single.status, QueueStatus.sent);
      },
    );

    testWidgets(
      'a server that answers 426 to the sync too does not make a loop: one send, then the screen',
      (tester) async {
        var syncs = 0;
        await signedIn();
        await queueHandover(db, n: 1, owner: 'u1');
        respond = (r) {
          if (r.url.path == '/api/field/sync') syncs++;
          return update;
        };
        await tester.pumpWidget(
          BmsFieldApp(locale: const Locale('en'), services: services),
        );
        await pumpReal(tester, 10);
        await tester.pumpAndSettle();
        expect(find.text('Update required'), findsOneWidget);
        // Start-up sends once (the open-gate's own flush) and the gate once; never an unbounded series.
        expect(syncs, lessThanOrEqualTo(2));
        final seen = syncs;
        await pumpReal(tester, 10);
        expect(syncs, seen, reason: 'nothing keeps sending on its own');
        expect((await db.queueFor('u1')).single.status, QueueStatus.waiting);
      },
    );
  });

  group('a revoked phone or a wipe order (plan calls 11 and 17)', () {
    var syncStatus = 200;
    var wipedAnswers = true;
    late List<String> order;
    String? error;

    setUp(() {
      syncStatus = 200;
      wipedAnswers = true;
      order = [];
      error = null;
      respond = (r) {
        order.add(r.url.path);
        if (r.url.path == '/api/field/sync') {
          return syncStatus == 200
              ? syncResponse(
                  r,
                  (id) => {
                    'id': id,
                    'status': 'accepted',
                    'flags': ['needs_review'],
                  },
                )
              : http.Response('bad gateway', syncStatus);
        }
        if (r.url.path == '/api/field/devices/wiped') {
          if (!wipedAnswers) throw const SocketException('no signal');
          return http.Response('{"ok":true}', 200);
        }
        final code = error;
        if (code != null) {
          return http.Response(
            jsonEncode({'error': code, 'params': {}}),
            code == 'device_wipe' ? 410 : 403,
          );
        }
        return http.Response('{}', 200);
      };
    });

    Future<void> hitBlocked(WidgetTester tester, String code) async {
      await signedIn();
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok-u1',
        lastOnlineContact: now,
      );
      await queueHandover(db, n: 1, owner: 'u1');
      await queueHandover(db, n: 2, owner: 'u1');
      error = null;
      await start(tester);
      error = code;
      await expectLater(
        services.api.get('/api/field/config'),
        throwsA(anything),
      );
      // File and database work run in real time; the progress bar animates until it is done.
      for (var i = 0; i < 40; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump(const Duration(milliseconds: 50));
        if (find.byKey(const Key('blocked-wiping')).evaluate().isEmpty) break;
      }
      await tester.pumpAndSettle();
    }

    testWidgets(
      'device_revoked: what waits is sent first, then everything is deleted, the key is gone and the server is told; the screen says why and who to ask',
      (tester) async {
        final before = await KeyStore().databaseKey();
        await hitBlocked(tester, 'device_revoked');

        final sync = order.indexOf('/api/field/sync');
        final wiped = order.indexOf('/api/field/devices/wiped');
        expect(sync, isNonNegative);
        expect(wiped, greaterThan(sync));
        expect(
          requests.last.headers['Authorization'],
          'Bearer tok-u1',
          reason: 'the session token, read before the session was deleted',
        );
        for (final t in ['queue', 'session', 'files', 'distributions']) {
          expect(
            (await db.customSelect('SELECT count(*) AS n FROM $t').getSingle())
                .read<int>('n'),
            0,
            reason: t,
          );
        }
        expect(await KeyStore().databaseKey(), isNot(before));
        expect(find.textContaining('removed from field work'), findsOneWidget);
        expect(
          find.textContaining('Country Manager or System Admin'),
          findsWidgets,
        );
        expect(
          find.text('The saved data on this phone has been deleted.'),
          findsOneWidget,
        );
        expect(find.textContaining('could not be sent before'), findsNothing);
      },
    );

    testWidgets(
      'after the wipe, Start again goes back to sign-in with nothing of the last person',
      (tester) async {
        await hitBlocked(tester, 'device_revoked');
        expect(find.byKey(const Key('blocked-start-again')), findsOneWidget);
        error = null;
        await tester.tap(find.byKey(const Key('blocked-start-again')));
        for (var i = 0; i < 6; i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 40)),
          );
          await tester.pump(const Duration(milliseconds: 100));
        }
        expect(find.text('Sign in to the field app'), findsOneWidget);
        expect(find.byKey(const Key('blocked-wiped')), findsNothing);
      },
    );

    testWidgets('device_wipe: the same, with the order\'s own text', (
      tester,
    ) async {
      await hitBlocked(tester, 'device_wipe');
      expect(order, contains('/api/field/devices/wiped'));
      expect(find.textContaining('ordered wiped'), findsOneWidget);
      expect((await db.currentSession()), isNull);
    });

    testWidgets(
      'what could not be sent is counted on the screen, never silent',
      (tester) async {
        syncStatus = 502;
        await hitBlocked(tester, 'device_revoked');
        expect(
          find.textContaining('2 saved handovers could not be sent'),
          findsOneWidget,
        );
        expect(await db.select(db.queueItems).get(), isEmpty);
      },
    );

    testWidgets(
      'no answer for the wiped call: the wipe stands and the screen says the server will be told at the next sign-in',
      (tester) async {
        wipedAnswers = false;
        await hitBlocked(tester, 'device_wipe');
        expect(await db.currentSession(), isNull);
        expect(find.textContaining('has not been told yet'), findsOneWidget);
      },
    );
  });

  group(
    'the open-gate (plan call 13) is judged again when the app comes back',
    () {
      Future<void> background(WidgetTester tester) async {
        for (final s in [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(s);
        }
        await tester.pump();
      }

      Future<void> foreground(WidgetTester tester) async {
        for (final s in [
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
          AppLifecycleState.resumed,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(s);
        }
        await tester.pumpAndSettle();
      }

      testWidgets(
        'resuming after the server session has run out goes to sign-in, without a first build to do it',
        (tester) async {
          await signedIn(age: const Duration(hours: 11));
          await start(tester);
          expect(find.text('Signed in as Sami'), findsOneWidget);

          now = now.add(
            const Duration(hours: 2),
          ); // the app was away; 13 hours since the last contact
          await background(tester);
          await foreground(tester);
          expect(find.text('Sign in to the field app'), findsOneWidget);
          expect(find.textContaining('Signed in as'), findsNothing);
        },
      );

      testWidgets(
        'resuming after the downloaded distribution has ended goes to sign-in',
        (tester) async {
          await signedIn(age: const Duration(hours: 1));
          await db
              .into(db.distributions)
              .insert(
                DistributionsCompanion.insert(
                  packageId: 'p1',
                  headerJson: '{"date":"2026-12-20"}',
                  manifestJson: '{}',
                  activatedAt: Value(now),
                ),
              );
          await start(tester);
          expect(find.text('Signed in as Sami'), findsOneWidget);

          now = DateTime.utc(
            2026,
            12,
            21,
            0,
            30,
          ); // past the end of 20 December
          await background(tester);
          await foreground(tester);
          expect(find.text('Sign in to the field app'), findsOneWidget);
        },
      );

      testWidgets(
        'resuming within the limits keeps the app open, and the lock closing then opening judges it again',
        (tester) async {
          await signedIn(age: const Duration(hours: 1));
          await start(tester);
          await background(tester);
          await foreground(tester);
          expect(find.text('Signed in as Sami'), findsOneWidget);

          // Locked, none of the app is built; the person unlocks and the gate is judged on the clock of that moment.
          now = now.add(const Duration(hours: 12));
          lock.lock();
          await tester.pump();
          expect(find.text('Locked'), findsOneWidget);
          await tester.tap(find.text('Unlock'));
          await tester.pumpAndSettle();
          expect(find.text('Sign in to the field app'), findsOneWidget);
        },
      );
    },
  );

  testWidgets(
    'an activated package the server was never told about (app killed before complete) is told at start',
    (tester) async {
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok',
        lastOnlineContact: now.subtract(const Duration(hours: 1)),
        countryId: 'c1',
      );
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: 'p1',
              headerJson:
                  '{"id":"d1","date":"2026-12-20","status":"scheduled"}',
              manifestJson: jsonEncode({
                'packageId': 'pkg-1',
                'distributionId': 'd1',
                'generatedAt': '2026-12-20T08:00:00.000Z',
                'chunkCount': 0,
                'chunkSha256': <String>[],
                'publicKeyId': 'k',
                'signature': 'AAAA',
              }),
              activatedAt: Value(now),
            ),
          );
      final asked = <String>[];
      respond = (r) {
        asked.add('${r.method} ${r.url.path} ${r.headers["x-country-id"]}');
        return http.Response('{}', 200);
      };
      await start(tester);
      expect(asked, contains('POST /api/field/packages/pkg-1/complete c1'));
      expect(
        (await db.select(db.distributions).getSingle()).completedAt,
        isNotNull,
      );
    },
  );

  group('the server settings are read again at every start', () {
    String config(int timeout) => jsonEncode({
      'onlineTimeoutMs': timeout,
      'minAppVersion': '0.0.0',
      'packageMaxAgeHours': 24,
      'changesIntervalSeconds': 45,
    });

    testWidgets(
      'online, the timeout and the pull interval come from GET /api/field/config at start',
      (tester) async {
        await signedIn();
        final asked = <String>[];
        respond = (r) {
          asked.add('${r.method} ${r.url.path}');
          if (r.url.path == '/api/field/config') {
            expect(r.headers['Authorization'], 'Bearer tok');
            return http.Response(config(7500), 200);
          }
          return http.Response('{}', 200);
        };
        expect(services.api.timeout, const Duration(milliseconds: 3000));
        await start(tester);
        expect(asked, contains('GET /api/field/config'));
        expect(services.api.timeout, const Duration(milliseconds: 7500));
        expect(services.config.changesIntervalSeconds, 45);
      },
    );

    testWidgets('offline, the app opens as before and keeps what it had', (
      tester,
    ) async {
      await signedIn();
      respond = (_) => throw const SocketException('no signal');
      await start(tester);
      expect(find.text('Signed in as Sami'), findsOneWidget);
      expect(services.api.timeout, const Duration(milliseconds: 3000));
    });

    testWidgets(
      'a minimum version above this app shows Update required at start',
      (tester) async {
        await signedIn();
        respond = (_) => http.Response(
          jsonEncode({
            'error': 'app_update_required',
            'params': {'minVersion': '9.0.0'},
          }),
          426,
        );
        await start(tester);
        expect(find.text('Update required'), findsOneWidget);
      },
    );

    testWidgets('nothing is asked while signed out', (tester) async {
      final asked = <String>[];
      respond = (r) {
        asked.add(r.url.path);
        return http.Response('{}', 200);
      };
      await start(tester);
      expect(asked, isEmpty);
    });
  });

  test('the app version constant matches pubspec.yaml', () {
    final line = RegExp(
      r'^version:\s*([0-9.]+)',
      multiLine: true,
    ).firstMatch(File('pubspec.yaml').readAsStringSync())!;
    expect(Env.appVersion, line.group(1));
  });

  testWidgets(
    'after signing in, what was saved offline is sent (the queue survives sign-in)',
    (tester) async {
      var syncs = 0;
      await queueHandover(db, n: 1, owner: 'u1');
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
                'countries': [
                  {
                    'countryId': 'c1',
                    'code': 'GZ',
                    'roles': ['country_manager'],
                    'permissions': ['distributions', 'approve_overrides'],
                  },
                ],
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
          case 'POST /api/field/sync':
            syncs++;
            return syncResponse(r, null);
        }
        return http.Response('{}', 201);
      };
      await start(tester);
      expect(syncs, 0, reason: 'nobody was signed in');
      await tester.tap(find.byType(FilledButton));
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 200)),
      );
      await tester.pumpAndSettle();
      expect(syncs, 1);
      expect((await db.queueFor('u1')).single.status, QueueStatus.sent);
      final s = (await db.currentSession())!;
      expect(s.countryCode, 'GZ');
      expect(s.leadCountryIds, 'c1');
    },
  );

  testWidgets(
    'an update is required: the queue is still sent first (the sync stays open for an old app)',
    (tester) async {
      var syncs = 0;
      await signedIn();
      await queueHandover(db, n: 1, owner: 'u1');
      respond = (r) {
        if (r.url.path == '/api/field/sync') {
          syncs++;
          return syncResponse(r, null);
        }
        return http.Response(
          jsonEncode({
            'error': 'app_update_required',
            'params': {'minVersion': '2.0.0'},
          }),
          426,
        );
      };
      await start(tester);
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 200)),
      );
      await tester.pumpAndSettle();
      expect(find.text('Update required'), findsOneWidget);
      expect(syncs, 1);
      expect((await db.queueFor('u1')).single.status, QueueStatus.sent);
    },
  );
}
