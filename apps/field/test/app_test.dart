import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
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

import 'support/queue_support.dart'
    show queueHandover, queueLostStub, syncResponse, uuid;
import 'support/scan_harness.dart' show dId;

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
  int calls = 0;
  @override
  Future<String> idToken() async {
    calls++;
    return 'id-token';
  }
}

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late _Auth auth;
  late AppLock lock;
  late _OAuth oauth;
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
    oauth = _OAuth();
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
        oauth: oauth,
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

  testWidgets(
    'with the registration form on the phone, and nothing else, the home opens for 72 hours',
    (tester) async {
      await db
          .into(db.intakeKits)
          .insert(
            IntakeKitsCompanion.insert(
              countryId: 'c1',
              ownerUserId: 'u1',
              kitJson: '{}',
              issuedAt: now,
              fetchedAt: now,
            ),
          );
      respond = (_) => throw const SocketException('no signal');
      await signedIn(age: const Duration(hours: 71));
      await start(tester);
      expect(find.text('Signed in as Sami'), findsOneWidget);

      now = now.add(const Duration(hours: 2));
      services.sessionChanged.value++;
      await tester.pumpAndSettle();
      expect(find.text('Sign in to the field app'), findsOneWidget);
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

  testWidgets('a 401 keeps the token for a later order', (tester) async {
    await signedIn();
    await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
    respond = (_) => http.Response(
      jsonEncode({'error': 'unauthenticated', 'params': {}}),
      401,
    );
    await start(tester);
    expect(find.text('Sign in to the field app'), findsOneWidget);
    expect(await db.currentSession(), isNull);
    expect(await db.keptToken(), (userId: 'u1', token: 'tok'));
    expect(await db.queueFor('u1'), hasLength(1));
  });

  for (final (what, answer) in <(String, http.Response Function())>[
    (
      '401',
      () => http.Response(
        jsonEncode({'error': 'unauthenticated', 'params': {}}),
        401,
      ),
    ),
    ('200', () => http.Response('{}', 200)),
    ('nothing', () => throw const SocketException('no signal')),
  ]) {
    testWidgets(
      'signed out, the check for an order answering $what changes nothing',
      (tester) async {
        await db.keepToken('u1', 'tok-old');
        await queueHandover(db, n: 1, owner: 'u1');
        respond = (_) => answer();
        await start(tester);
        expect(requests.map((r) => r.url.path), ['/api/field/config']);
        expect(requests.single.headers['Authorization'], 'Bearer tok-old');
        expect(find.text('Sign in to the field app'), findsOneWidget);
        expect(await db.currentSession(), isNull);
        expect(await db.keptToken(), (userId: 'u1', token: 'tok-old'));
        expect((await db.queueFor('u1')).single.status, QueueStatus.waiting);
      },
    );
  }

  group('a country lock reaches a phone without a working sign-in', () {
    const gone = 401;
    var syncStatus = 201;
    late List<String> order;

    http.Response refused(int status, String code) => http.Response(
      jsonEncode({
        'error': code,
        'params': {'countryName': 'Gaza'},
      }),
      status,
    );

    setUp(() {
      syncStatus = 201;
      order = [];
    });

    /// The server while c1 is locked, for the token `tok-old`, whose sign-in is over.
    http.Response locked(http.Request r) {
      if (r.headers['Authorization'] != 'Bearer tok-old') {
        return http.Response('{}', 200);
      }
      order.add(r.url.path.split('/').last);
      return switch (order.last) {
        'config' => refused(423, 'country_locked'),
        'changes' when r.headers['x-country-id'] == 'c1' => http.Response(
          jsonEncode({
            'cursor': 'c',
            'revokedHashes': <String>[],
            'removedRecipientIds': <String>[],
            'reversedRecipientIds': <String>[],
            'collectedRecipientIds': <Object>[],
            'hub': null,
            'wipe': 'distribution',
            'wipeReason': 'lockdown',
          }),
          200,
        ),
        'sync' =>
          syncStatus == 201
              ? syncResponse(
                  r,
                  (id) => {
                    'id': id,
                    'status': 'accepted',
                    'flags': ['needs_review'],
                  },
                )
              : http.Response('bad gateway', syncStatus),
        _ => refused(gone, 'unauthenticated'),
      };
    }

    Future<void> list(String id, String country) => db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: 'pkg-$id',
            countryId: Value(country),
            headerJson: jsonEncode({
              'id': id,
              'title': 'Parcels',
              'date': '2026-12-20',
              'status': 'scheduled',
            }),
            manifestJson: jsonEncode({
              'packageId': 'pkg-$id',
              'distributionId': id,
              'generatedAt': '2026-12-20T08:00:00.000Z',
              'chunkCount': 1,
              'chunkSha256': ['a' * 64],
              'publicKeyId': 'k',
              'signature': 'AAAA',
            }),
            activatedAt: Value(now),
          ),
        );
    Future<List<String>> lists() async => [
      for (final r in await db.select(db.distributions).get())
        r.packageId.substring(4),
    ];

    /// The wipe works on files in real time.
    Future<void> settle(WidgetTester tester) async {
      for (var i = 0; i < 12; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump(const Duration(milliseconds: 20));
      }
      await tester.pumpAndSettle();
    }

    testWidgets(
      'signed out: what waits is sent, then the locked country\'s list goes, and nobody is signed in',
      (tester) async {
        await db.keepToken('u1', 'tok-old');
        await list(dId, 'c1');
        await list('open', 'c2');
        await queueHandover(db, n: 1);
        respond = locked;
        await start(tester);
        await settle(tester);
        expect(order, ['config', 'changes', 'sync', 'changes']);
        expect(await lists(), ['open']);
        expect(await db.select(db.queueItems).get(), isEmpty);
        expect(await db.currentSession(), isNull);
        expect(await db.keptToken(), (userId: 'u1', token: 'tok-old'));
        expect(find.text('Sign in to the field app'), findsOneWidget);
        expect(find.byKey(const Key('sign-in-lost')), findsNothing);
      },
    );

    for (final (lang, one, two) in [
      ('en', '1 saved handover', '2 saved handovers'),
      ('ar', 'تعذّر إرسال تسليم واحد', 'تعذّر إرسال 2'),
    ]) {
      testWidgets(
        'what could not be sent is deleted and counted on the sign-in screen, $lang',
        (tester) async {
          syncStatus = 502;
          await db.keepToken('u1', 'tok-old');
          await list(dId, 'c1');
          await queueHandover(db, n: 1);
          respond = locked;
          await start(tester, lang: lang);
          await settle(tester);
          expect(await lists(), isEmpty);
          expect(
            (await db.select(db.queueItems).get()).single.status,
            QueueStatus.lost,
          );
          expect(find.textContaining(one), findsOneWidget);
          await queueLostStub(db, n: 2);
          services.queue.revision.value++;
          await tester.pumpAndSettle();
          expect(find.textContaining(two), findsOneWidget);
          services.queue.cancelRetry();
        },
      );
    }

    testWidgets('a 401 in the middle of the work asks once, then deletes', (
      tester,
    ) async {
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok-old',
        lastOnlineContact: now,
      );
      await list(dId, 'c1');
      await queueHandover(db, n: 1);
      respond = (r) => r.url.path == '/api/field/sync'
          ? http.Response('bad gateway', 502)
          : http.Response('{}', 200);
      await start(tester);
      services.queue.cancelRetry();
      respond = locked;
      await expectLater(services.api.get('/api/me'), throwsA(anything));
      await settle(tester);
      expect(order, ['me', 'config', 'changes', 'sync']);
      expect(await lists(), isEmpty);
      expect(await db.select(db.queueItems).get(), isEmpty);
      expect(await db.currentSession(), isNull);
      expect(find.text('Sign in to the field app'), findsOneWidget);
    });

    testWidgets('someone who signs in meanwhile stays signed in', (
      tester,
    ) async {
      await db.keepToken('u1', 'tok-old');
      await list(dId, 'c1');
      await queueHandover(db, n: 1);
      final release = Completer<void>();
      respondFirst = (r) async {
        if (r.url.path == '/api/field/sync') await release.future;
        return null;
      };
      respond = locked;
      await start(tester);
      await settle(tester);
      expect(order, ['config', 'changes']);
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok-new',
        lastOnlineContact: now,
      );
      release.complete();
      await settle(tester);
      expect(await lists(), isEmpty);
      expect((await db.currentSession())!.token, 'tok-new');
    });

    testWidgets(
      'a 401 for the last send does not take the sign-in away from under it',
      (tester) async {
        await db.keepToken('u1', 'tok-old');
        await list(dId, 'c1');
        await queueHandover(db, n: 1);
        final release = Completer<void>();
        respondFirst = (r) async {
          if (r.url.path.endsWith('/changes')) await release.future;
          return null;
        };
        respond = locked;
        await start(tester);
        await settle(tester);
        services.signals.report(
          const ApiError(code: 'unauthenticated', status: 401),
        );
        await settle(tester);
        release.complete();
        await settle(tester);
        expect(order.where((p) => p == 'sync'), hasLength(1));
        expect(await lists(), isEmpty);
        expect(await db.select(db.queueItems).get(), isEmpty);
        expect(await db.currentSession(), isNull);
      },
    );

    Future<void> working(WidgetTester tester) async {
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok-old',
        lastOnlineContact: now,
      );
      await list('open', 'c2');
      await list(dId, 'c1');
      services.puller.beforePull = null;
      await start(tester);
    }

    testWidgets(
      'a pull that hears it just after a 401 ended the session still sends first',
      (tester) async {
        await working(tester);
        await queueHandover(db, n: 1);
        final release = Completer<void>();
        respondFirst = (r) async {
          if (r.headers['x-country-id'] == 'c1') await release.future;
          return r.url.path.endsWith('/config')
              ? http.Response('bad gateway', 502)
              : null;
        };
        respond = (r) => r.headers['x-country-id'] == 'c2'
            ? http.Response('{"error":"unavailable"}', 403)
            : locked(r);
        unawaited(services.puller.pullAll('c2'));
        await settle(tester);
        services.signals.report(
          const ApiError(code: 'unauthenticated', status: 401),
        );
        await settle(tester);
        expect(await db.currentSession(), isNull);
        release.complete();
        await settle(tester);
        expect(order, contains('sync'));
        expect(await lists(), ['open']);
        expect(await db.select(db.queueItems).get(), isEmpty);
        expect(await db.currentSession(), isNull);
        expect(await db.keptToken(), (userId: 'u1', token: 'tok-old'));
      },
    );

    testWidgets(
      'a send already failing when the lock is heard is not the last try',
      (tester) async {
        await working(tester);
        await queueHandover(db, n: 1);
        final release = Completer<void>();
        var syncs = 0;
        respondFirst = (r) async {
          if (r.url.path != '/api/field/sync' || syncs++ > 0) return null;
          await release.future;
          return http.Response('bad gateway', 502);
        };
        respond = (r) => r.headers['x-country-id'] == 'c2'
            ? http.Response('{"error":"unavailable"}', 403)
            : locked(r);
        unawaited(services.flushQueue());
        await settle(tester);
        unawaited(services.puller.pullAll('c2'));
        await settle(tester);
        release.complete();
        await settle(tester);
        expect(syncs, greaterThan(1));
        expect(await lists(), ['open']);
        expect(await db.select(db.queueItems).get(), isEmpty);
        services.queue.cancelRetry();
      },
    );

    testWidgets(
      'a 401 in the middle of the last send of a pull waits until all of it is sent',
      (tester) async {
        await working(tester);
        for (var n = 1; n <= 101; n++) {
          await queueHandover(db, n: n);
        }
        final release = Completer<void>();
        respondFirst = (r) async {
          if (r.url.path == '/api/field/sync') await release.future;
          if (r.url.path.endsWith('/config')) {
            return http.Response('bad gateway', 502);
          }
          return r.headers['x-country-id'] == 'c2'
              ? http.Response('{"error":"unavailable"}', 403)
              : null;
        };
        respond = locked;
        unawaited(services.puller.pullAll('c2'));
        await settle(tester);
        services.signals.report(
          const ApiError(code: 'unauthenticated', status: 401),
        );
        await settle(tester);
        release.complete();
        for (var i = 0; i < 20 && (await lists()).length > 1; i++) {
          await settle(tester);
        }
        await settle(tester);
        expect(order.where((p) => p == 'sync'), hasLength(2));
        expect(await lists(), ['open']);
        expect(await db.select(db.queueItems).get(), isEmpty);
        expect(await db.currentSession(), isNull);
      },
    );

    testWidgets('a sign-in more than 72 hours old hears it too', (
      tester,
    ) async {
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok-old',
        countryId: 'c1',
        lastOnlineContact: now.subtract(const Duration(hours: 80)),
      );
      await list(dId, 'c1');
      respond = locked;
      await start(tester);
      await settle(tester);
      expect(await lists(), isEmpty);
      expect(find.text('Sign in to the field app'), findsOneWidget);
    });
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

    // File and database work run in real time; the progress bar animates until it is done.
    Future<void> settleWipe(WidgetTester tester) async {
      for (var i = 0; i < 40; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump(const Duration(milliseconds: 50));
        if (find.byKey(const Key('blocked-wiped')).evaluate().isNotEmpty) break;
      }
      await tester.pumpAndSettle();
    }

    Iterable<http.Request> to(String path) =>
        requests.where((r) => r.url.path == path);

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
      await settleWipe(tester);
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
          find.textContaining('Not even a System Admin can restore it'),
          findsOneWidget,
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

    testWidgets(
      'signed out by expiry, an order is heard at the next start with nobody signing in',
      (tester) async {
        await db.saveSession(userId: 'u1', name: 'Sami', token: 'tok-old');
        await db.endSession();
        await queueHandover(db, n: 1, owner: 'u1');
        error = 'device_wipe';
        await tester.pumpWidget(
          BmsFieldApp(locale: const Locale('en'), services: services),
        );
        await settleWipe(tester);

        expect(order, [
          '/api/field/config',
          '/api/field/sync',
          '/api/field/devices/wiped',
        ]);
        expect(requests.map((r) => r.headers['Authorization']).toSet(), {
          'Bearer tok-old',
        });
        expect(oauth.calls, 0);
        expect(find.textContaining('ordered wiped'), findsOneWidget);
        expect(find.byKey(const Key('blocked-lost')), findsNothing);
        expect(find.byKey(const Key('blocked-unconfirmed')), findsNothing);
        expect(await db.select(db.queueItems).get(), isEmpty);
        expect(await db.currentSession(), isNull);
        expect(await db.keptToken(), isNull);
      },
    );

    testWidgets('handovers taken as a hub are sent too from a kept token', (
      tester,
    ) async {
      await queueHandover(db, n: 1, owner: 'u1');
      await queueHandover(db, n: 2, owner: 'u2');
      final other = (await db.queueFor('u2')).single;
      await (db.update(
        db.queueItems,
      )..where((t) => t.id.equals(other.id))).write(
        QueueItemsCompanion(
          payloadJson: Value(
            jsonEncode({
              ...jsonDecode(other.payloadJson) as Map<String, dynamic>,
              'relay': {'staffId': 'u2', 'packageId': 'pkg', 'token': 'signed'},
            }),
          ),
        ),
      );
      await db.keepToken('u1', 'tok-old');
      error = 'device_revoked';
      await tester.pumpWidget(
        BmsFieldApp(locale: const Locale('en'), services: services),
      );
      await settleWipe(tester);

      final items =
          (jsonDecode(to('/api/field/sync').single.body) as Map)['items']
              as List;
      expect(
        [
          for (final i in items)
            ((i as Map)['type'], (i['collection'] as Map)['id']),
        ],
        [('collection', uuid(1)), ('hub_collection', uuid(2))],
      );
      expect(find.byKey(const Key('blocked-lost')), findsNothing);
    });

    testWidgets('signing in on a blocked phone sends before deleting', (
      tester,
    ) async {
      await queueHandover(db, n: 1, owner: 'u1');
      final blocked = respond;
      respond = (r) {
        if (r.url.path == '/api/auth/exchange') {
          return http.Response(
            jsonEncode({'userId': 'u1', 'token': 'tok-new'}),
            201,
          );
        }
        if (r.url.path == '/api/field/devices') return http.Response('{}', 201);
        return blocked(r);
      };
      await start(tester);
      error = 'device_revoked';
      await tester.tap(find.byType(FilledButton));
      await settleWipe(tester);

      expect(order, ['/api/me', '/api/field/sync', '/api/field/devices/wiped']);
      for (final path in ['/api/field/sync', '/api/field/devices/wiped']) {
        expect(
          to(path).single.headers['Authorization'],
          'Bearer tok-new',
          reason: path,
        );
      }
      expect(find.byKey(const Key('blocked-lost')), findsNothing);
      expect(await db.select(db.queueItems).get(), isEmpty);
    });

    testWidgets(
      'what was lost stays on the screen when it is built again after the wipe (the app lock, or the other answer)',
      (tester) async {
        syncStatus = 502;
        await hitBlocked(tester, 'device_wipe');
        expect(find.textContaining('2 saved handovers'), findsOneWidget);

        lock.lock();
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('blocked-wiped')), findsNothing);
        await tester.tap(find.text('Unlock'));
        await tester.pump();
        await settleWipe(tester);
        expect(find.textContaining('2 saved handovers'), findsOneWidget);
        expect(find.byKey(const Key('blocked-unconfirmed')), findsNothing);

        services.signals.report(
          const ApiError(code: 'device_revoked', status: 403),
        );
        await tester.pump();
        await settleWipe(tester);
        expect(find.textContaining('2 saved handovers'), findsOneWidget);

        // Start again begins a new count.
        await tester.tap(find.byKey(const Key('blocked-start-again')));
        await tester.pumpAndSettle();
        final next = await tester.runAsync(
          () => services.wipeDevice(WipeReason.deviceWipe),
        );
        expect((next!.lost, next.confirmed), (0, false));
      },
    );

    testWidgets('revoked and wipe heard together wipe once', (tester) async {
      syncStatus = 502;
      final release = Completer<void>();
      respondFirst = (r) async {
        if (r.url.path == '/api/field/sync') await release.future;
        return null;
      };
      await db.keepToken('u1', 'tok-old');
      await queueHandover(db, n: 1, owner: 'u1');
      error = 'device_revoked';
      await tester.pumpWidget(
        BmsFieldApp(locale: const Locale('en'), services: services),
      );
      for (var i = 0; i < 40 && to('/api/field/sync').isEmpty; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(to('/api/field/sync'), hasLength(1));

      // The other answer comes while the first wipe is still sending.
      services.signals.report(const ApiError(code: 'device_wipe', status: 410));
      await tester.pump();
      release.complete();
      await settleWipe(tester);

      expect(to('/api/field/devices/wiped'), hasLength(1));
      expect(find.byKey(const Key('blocked-lost')), findsOneWidget);
      expect(find.byKey(const Key('blocked-unconfirmed')), findsNothing);
    });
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
