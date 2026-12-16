import 'dart:convert';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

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

  test('signing in again keeps the queue waiting on the phone', () async {
    await db.enqueue(payloadJson: '{}', ownerUserId: 'user-1');
    await build(_OAuth('t')).run();
    expect(await db.queueFor('user-1'), hasLength(1));
  });
}
