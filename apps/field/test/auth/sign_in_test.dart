import 'dart:async';
import 'dart:convert';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _Browser extends FlutterAppAuth {
  final prompts = <List<String>?>[];

  @override
  Future<AuthorizationTokenResponse> authorizeAndExchangeCode(
    AuthorizationTokenRequest request,
  ) async {
    prompts.add(request.promptValues);
    throw const SignInCancelled();
  }
}

class _Info implements DeviceInfoSource {
  @override
  Future<DeviceDetails> read() async =>
      const DeviceDetails(model: 'Pixel 7', osVersion: '14');
}

class _OAuth implements OAuthFlow {
  _OAuth(this.result);
  Object result; // a String id token or an exception to throw
  int calls = 0;
  @override
  Future<String> idToken() async {
    calls++;
    final r = result;
    if (r is Future<String>) return r;
    if (r is String) return r;
    throw r;
  }
}

http.Response json(int status, Object body) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json'},
);

const me = {
  'id': 'user-1',
  'email': 's@example.test',
  'name_ar': 'سامي',
  'name_en': 'Sami',
  'locale': 'en',
  'isSystemAdmin': false,
  'countries': [],
};
const config = {
  'onlineTimeoutMs': 4500,
  'minAppVersion': '0.0.0',
  'packageMaxAgeHours': 24,
  'changesIntervalSeconds': 60,
};

void main() {
  test(
    'each explicit sign-in asks the browser to authenticate again',
    () async {
      final browser = _Browser();
      final flow = AppAuthFlow(
        appAuth: browser,
        domain: 'auth.example.test',
        clientId: 'field',
      );
      for (var attempt = 0; attempt < 2; attempt++) {
        await expectLater(flow.idToken(), throwsA(isA<SignInCancelled>()));
      }
      expect(browser.prompts, [
        ['login'],
        ['login'],
      ]);
    },
  );

  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  late AppDatabase db;
  late List<http.Request> calls;
  late Map<String, http.Response Function(http.Request)> routes;
  late DateTime now;

  SignIn build(_OAuth oauth) {
    final device = DeviceIdentity(info: _Info());
    final api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async {
        calls.add(r);
        final handler = routes['${r.method} ${r.url.path}'];
        return handler == null ? json(404, {'error': 'nope'}) : handler(r);
      }),
      deviceId: device.id,
      appVersion: '0.1.0',
      token: () async => (await db.currentSession())?.token,
    );
    return SignIn(
      oauth: oauth,
      api: api,
      db: db,
      device: device,
      appVersion: '0.1.0',
      clock: () => now,
    );
  }

  setUp(() {
    db = AppDatabase(NativeDatabase.memory());
    calls = [];
    now = DateTime.utc(2026, 12, 20, 9, 30);
    routes = {
      'POST /api/auth/exchange': (_) =>
          json(201, {'userId': 'user-1', 'token': 'session-token'}),
      'POST /api/field/devices': (_) => json(201, {'id': 'x'}),
      'GET /api/me': (_) => json(200, me),
      'GET /api/field/config': (_) => json(200, config),
    };
  });
  tearDown(() => db.close());

  testWidgets(
    'a stalled browser expires and a late callback cannot start an exchange',
    (tester) async {
      final pending = Completer<String>();
      final attempt = build(_OAuth(pending.future)).run();
      final expired = expectLater(attempt, throwsA(isA<TimeoutException>()));
      await tester.pump(const Duration(minutes: 5));
      pending.complete('late');
      await tester.pump();
      expect(calls, isEmpty);
      await expired;
    },
  );

  test('runs the Cognito flow, exchanges the id token as client "field", registers the device, then reads /me and the config, in that order', () async {
    final result = await build(_OAuth('the-id-token')).run();

    expect(calls.map((c) => '${c.method} ${c.url.path}').toList(), [
      'POST /api/auth/exchange',
      'POST /api/field/devices',
      'GET /api/me',
      'GET /api/field/config',
    ]);
    final exchange = jsonDecode(calls[0].body) as Map<String, dynamic>;
    final deviceId = await DeviceIdentity(info: _Info()).id();
    expect(exchange, {
      'idToken': 'the-id-token',
      'client': 'field',
      'deviceId': deviceId,
    });
    // The new token is used straight away, before it is stored.
    expect(calls[0].headers.containsKey('Authorization'), isFalse);
    for (final c in calls.skip(1)) {
      expect(c.headers['Authorization'], 'Bearer session-token');
      expect(c.headers['X-Device-Id'], deviceId);
      expect(c.headers['X-App-Version'], '0.1.0');
    }
    final register = jsonDecode(calls[1].body) as Map<String, dynamic>;
    expect(register['deviceId'], deviceId);
    expect(register['platform'], 'android');
    expect(register['appVersion'], '0.1.0');

    expect(result.config.onlineTimeoutMs, 4500);
  });

  test('stores the session with the token, the name and the time of this online contact', () async {
    await build(_OAuth('t')).run();
    final s = (await db.currentSession())!;
    expect(s.userId, 'user-1');
    expect(s.name, 'Sami');
    expect(s.token, 'session-token');
    expect(s.lastOnlineContact!.toUtc(), now);
  });

  test('the name follows the account language', () async {
    routes['GET /api/me'] = (_) => json(200, {...me, 'locale': 'ar'});
    await build(_OAuth('t')).run();
    expect((await db.currentSession())!.name, 'سامي');
  });

  test('a refused registration (device of another user) stores no session and says why', () async {
    routes['POST /api/field/devices'] = (_) => json(409, {
      'error': 'device_other_user',
      'message': 'x',
      'params': {'ownerName': 'Layla'},
    });
    await expectLater(
      build(_OAuth('t')).run(),
      throwsA(
        isA<ApiError>()
            .having((e) => e.code, 'code', 'device_other_user')
            .having((e) => e.params['ownerName'], 'owner', 'Layla'),
      ),
    );
    expect(await db.currentSession(), isNull);
  });

  test(
    'a phone of another person (409) does not replace the kept token',
    () async {
      await db.keepToken('owner', 'owner-token');
      routes['POST /api/field/devices'] = (_) =>
          json(409, {'error': 'device_other_user', 'params': {}});
      await expectLater(build(_OAuth('t')).run(), throwsA(isA<ApiError>()));
      expect(await db.keptToken(), (userId: 'owner', token: 'owner-token'));
    },
  );

  test('a sign-in refused after the phone was registered keeps its token, so a blocked phone can still send and confirm', () async {
    routes['GET /api/me'] = (_) =>
        json(403, {'error': 'device_revoked', 'params': {}});
    await expectLater(build(_OAuth('t')).run(), throwsA(isA<ApiError>()));
    expect(await db.currentSession(), isNull);
    expect(await db.keptToken(), (userId: 'user-1', token: 'session-token'));
  });

  test('a completed sign-in leaves no kept token', () async {
    await db.keepToken('user-1', 'old-token');
    await build(_OAuth('t')).run();
    expect(await db.keptToken(), isNull);
  });

  test(
    'cancelling the Cognito page changes nothing and calls no API',
    () async {
      await expectLater(
        build(_OAuth(const SignInCancelled())).run(),
        throwsA(isA<SignInCancelled>()),
      );
      expect(calls, isEmpty);
      expect(await db.currentSession(), isNull);
    },
  );

  test('a stale stored token is not sent to the exchange', () async {
    await db.saveSession(userId: 'old', name: 'Old', token: 'stale-token');
    await build(_OAuth('t')).run();
    expect(calls[0].url.path, '/api/auth/exchange');
    expect(calls[0].headers.containsKey('Authorization'), isFalse);
  });

  group("another person's downloaded lists", () {
    Future<void> downloaded() async {
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: 'pkg-1',
              headerJson: '{"date":"2026-12-20"}',
              manifestJson: jsonEncode({
                'packageId': 'pkg-1',
                'distributionId': 'dist-1',
                'generatedAt': '2026-12-20T08:00:00.000Z',
                'chunkCount': 0,
                'chunkSha256': [],
                'publicKeyId': 'k',
                'signature': '',
              }),
            ),
          );
      await db
          .into(db.recipients)
          .insert(
            RecipientsCompanion.insert(
              id: 'r1',
              packageId: 'pkg-1',
              stationId: 's1',
              dataJson: '{}',
            ),
          );
    }

    test('are deleted before anything is shown when a different person signs in; their unsent queue stays', () async {
      await build(_OAuth('t')).run(); // user-1
      await downloaded();
      await db.enqueue(payloadJson: '{}', ownerUserId: 'user-1');
      routes['POST /api/auth/exchange'] = (_) =>
          json(201, {'userId': 'user-2', 'token': 'tok-2'});
      await build(_OAuth('t')).run();
      expect(await db.select(db.distributions).get(), isEmpty);
      expect(await db.select(db.recipients).get(), isEmpty);
      expect(await db.queueFor('user-1'), hasLength(1));
      expect(await db.lastUserId(), 'user-2');
    });

    test(
      'stay when the same person signs in again (a 401, a new day)',
      () async {
        await build(_OAuth('t')).run();
        await downloaded();
        await build(_OAuth('t')).run();
        expect(await db.select(db.distributions).get(), hasLength(1));
        expect(await db.select(db.recipients).get(), hasLength(1));
      },
    );

    test("another person's sign-in keeps drafts and deletes the kit", () async {
      Future<void> registering() async {
        await db
            .into(db.intakeKits)
            .insertOnConflictUpdate(
              IntakeKitsCompanion.insert(
                countryId: 'c-gz',
                ownerUserId: 'user-1',
                kitJson: '{}',
                issuedAt: now,
                fetchedAt: now,
              ),
            );
        await db
            .into(db.intakeDrafts)
            .insertOnConflictUpdate(
              IntakeDraftsCompanion.insert(
                id: 'draft-1',
                ownerUserId: 'user-1',
                ownerName: 'Sami',
                countryId: 'c-gz',
                countryCode: 'GZ',
                formJson: '{}',
                answersJson: '{}',
                step: 'familyType',
                label: '',
                createdAt: now,
                updatedAt: now,
              ),
            );
      }

      await build(_OAuth('t')).run(); // user-1
      await registering();
      await build(_OAuth('t')).run(); // the same person again
      expect(await db.select(db.intakeKits).get(), hasLength(1));

      routes['POST /api/auth/exchange'] = (_) =>
          json(201, {'userId': 'user-2', 'token': 'tok-2'});
      await build(_OAuth('t')).run();
      expect(await db.select(db.intakeKits).get(), isEmpty);
      expect(
        (await db.select(db.intakeDrafts).get()).single.ownerUserId,
        'user-1',
      );
    });

    test('data of unknown origin (nobody was recorded as signed in) is not handed to the first person either', () async {
      await downloaded();
      await build(_OAuth('t')).run();
      expect(await db.select(db.distributions).get(), isEmpty);
    });
  });

  group('more than one country with distributions', () {
    final two = <String, Object?>{
      ...me,
      'countries': [
        {
          'countryId': 'c-eg',
          'code': 'EG',
          'roles': ['case_worker'],
          'permissions': ['distributions'],
        },
        {
          'countryId': 'c-gz',
          'code': 'GZ',
          'roles': ['case_worker'],
          'permissions': ['distributions'],
        },
        {
          'countryId': 'c-wb',
          'code': 'WB',
          'roles': ['view_only'],
          'permissions': <String>[],
        },
      ],
    };

    test('the person is asked which; only countries with the distributions permission are offered; the choice is stored with the list', () async {
      routes['GET /api/me'] = (_) => json(200, two);
      List<CountryOption>? offered;
      final result = await build(_OAuth('t')).run(
        chooseCountry: (options) async {
          offered = options;
          return options.last;
        },
      );
      expect(offered!.map((o) => o.code), ['EG', 'GZ']);
      expect(result.session.countryId, 'c-gz');
      expect(result.session.countryCode, 'GZ');
      final s = Session.fromRow((await db.currentSession())!);
      expect(s.countryId, 'c-gz');
      expect(s.countries.map((o) => o.code), ['EG', 'GZ']);
    });

    Map<String, Object?> country(String id, List<String> permissions) => {
      'countryId': 'c-${id.toLowerCase()}',
      'code': id,
      'roles': ['case_worker'],
      'permissions': permissions,
    };

    test('an intake-only person gets their country', () async {
      routes['GET /api/me'] = (_) => json(200, {
        ...me,
        'countries': [
          country('GZ', ['intake']),
        ],
      });
      final result = await build(_OAuth('t')).run();
      expect(result.session.countryId, 'c-gz');
      expect(result.session.countryCode, 'GZ');
      final s = Session.fromRow((await db.currentSession())!);
      for (final session in [result.session, s]) {
        expect(session.mayRegister('c-gz'), isTrue);
        expect(session.mayDistribute('c-gz'), isFalse);
      }
    });

    test('a person with both sees each country once', () async {
      routes['GET /api/me'] = (_) => json(200, {
        ...me,
        'countries': [
          country('EG', ['intake', 'distributions']),
          country('GZ', ['distributions']),
          country('WB', ['intake']),
          country('JO', ['records']),
        ],
      });
      List<CountryOption>? offered;
      final result = await build(_OAuth('t')).run(
        chooseCountry: (options) async {
          offered = options;
          return options.first;
        },
      );
      expect(offered!.map((o) => o.code), ['EG', 'GZ', 'WB']);
      expect(result.session.intakeCountryIds, ['c-eg', 'c-wb']);
      expect(result.session.distributionCountryIds, ['c-eg', 'c-gz']);
    });

    test(
      'giving up the choice cancels the sign-in and stores no session',
      () async {
        routes['GET /api/me'] = (_) => json(200, two);
        await expectLater(
          build(_OAuth('t')).run(chooseCountry: (_) async => null),
          throwsA(isA<SignInCancelled>()),
        );
        expect(await db.currentSession(), isNull);
      },
    );

    test(
      'with a single country nothing is asked, and no list is kept',
      () async {
        routes['GET /api/me'] = (_) => json(200, {
          ...me,
          'countries': [(two['countries']! as List)[1]],
        });
        var asked = false;
        final result = await build(_OAuth('t')).run(
          chooseCountry: (_) async {
            asked = true;
            return null;
          },
        );
        expect(asked, isFalse);
        expect(result.session.countryId, 'c-gz');
        expect(result.session.countries, isEmpty);
      },
    );

    test(
      'switching the country keeps the user, the token and the queue',
      () async {
        routes['GET /api/me'] = (_) => json(200, two);
        await build(_OAuth('t')).run(chooseCountry: (o) async => o.first);
        await db.enqueue(payloadJson: '{}', ownerUserId: 'user-1');
        await db.setSessionCountry('c-gz', 'GZ');
        final s = Session.fromRow((await db.currentSession())!);
        expect(
          [s.userId, s.token, s.countryId, s.countryCode],
          ['user-1', 'session-token', 'c-gz', 'GZ'],
        );
        expect(s.countries, hasLength(2));
        expect(await db.queueFor('user-1'), hasLength(1));
      },
    );
  });

  test('signing in again keeps the queue waiting on the phone', () async {
    await db.enqueue(payloadJson: '{}', ownerUserId: 'user-1');
    await build(_OAuth('t')).run();
    expect(await db.queueFor('user-1'), hasLength(1));
  });
}
