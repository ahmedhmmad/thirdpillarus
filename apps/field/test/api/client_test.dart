import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

ApiClient clientFor(
  MockClient mock, {
  ApiSignals? signals,
  String? token = 'tok-1',
}) => ApiClient(
  baseUrl: 'https://api.example.test',
  httpClient: mock,
  deviceId: () async => 'dev-1',
  appVersion: '1.2.3',
  token: () async => token,
  signals: signals,
);

http.Response json(int status, Object body) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

void main() {
  group('the server date (the Date header of a genuine API answer)', () {
    const jsonType = 'application/json; charset=utf-8';
    var headers = <String, String>{};
    var status = 200;
    var body = '{}';
    late ApiClient c;

    setUp(() {
      headers = {};
      status = 200;
      body = '{}';
      c = clientFor(
        MockClient((r) async => http.Response(body, status, headers: headers)),
      );
    });

    Future<void> hit([String path = '/api/me']) async {
      try {
        await c.get(path);
      } on ApiError {
        // refusals are fine here
      }
    }

    test(
      'kept from a 2xx JSON answer and from an API error, not before one',
      () async {
        expect(c.serverDate, isNull);
        headers = {
          'date': 'Sun, 20 Dec 2026 09:30:15 GMT',
          'content-type': jsonType,
        };
        await hit();
        expect(c.serverDate, DateTime.utc(2026, 12, 20, 9, 30, 15));

        headers = {
          'date': 'Mon, 21 Dec 2026 10:00:00 GMT',
          'content-type': jsonType,
        };
        status = 403;
        body = '{"error":"device_revoked","params":{}}';
        await hit();
        expect(c.serverDate, DateTime.utc(2026, 12, 21, 10));
      },
    );

    test('a non-API answer never moves it: a captive portal page, a proxy error, a path outside /api', () async {
      headers = {
        'date': 'Sun, 20 Dec 2026 09:30:15 GMT',
        'content-type': jsonType,
      };
      await hit();
      final good = DateTime.utc(2026, 12, 20, 9, 30, 15);

      final future = 'Fri, 01 Jan 2100 00:00:00 GMT';
      // An HTML page with 200 (captive portal).
      headers = {'date': future, 'content-type': 'text/html'};
      body = '<html>log in</html>';
      await hit();
      expect(c.serverDate, good);
      // A JSON proxy error that is not the API's error shape.
      headers = {'date': future, 'content-type': jsonType};
      status = 502;
      body = '{"message":"bad gateway"}';
      await hit();
      expect(c.serverDate, good);
      // An HTML 502 page.
      headers = {'date': future, 'content-type': 'text/html'};
      body = 'bad gateway';
      await hit();
      expect(c.serverDate, good);
      // JSON 200 but not an /api path.
      status = 200;
      headers = {'date': future, 'content-type': jsonType};
      body = '{}';
      await hit('/portal/login');
      expect(c.serverDate, good);
    });

    test('a header that is not a date, or none, leaves the last one', () async {
      headers = {
        'date': 'Sun, 20 Dec 2026 09:30:15 GMT',
        'content-type': jsonType,
      };
      await hit();
      headers = {'date': 'not a date', 'content-type': jsonType};
      await hit();
      headers = {'content-type': jsonType};
      await hit();
      expect(c.serverDate, DateTime.utc(2026, 12, 20, 9, 30, 15));
    });
  });

  test('every request carries Authorization, X-Device-Id and X-App-Version; a POST also an Idempotency-Key', () async {
    final seen = <http.Request>[];
    final c = clientFor(
      MockClient((r) async {
        seen.add(r);
        return json(200, {'ok': true});
      }),
    );
    await c.get('/api/me');
    await c.post('/api/field/devices', body: {'a': 1});

    for (final r in seen) {
      expect(r.headers['Authorization'], 'Bearer tok-1');
      expect(r.headers['X-Device-Id'], 'dev-1');
      expect(r.headers['X-App-Version'], '1.2.3');
    }
    expect(seen[0].method, 'GET');
    expect(seen[0].headers.containsKey('Idempotency-Key'), isFalse);
    expect(seen[1].method, 'POST');
    expect(seen[1].headers['Idempotency-Key'], isNotEmpty);
    expect(seen[1].headers['Content-Type'], startsWith('application/json'));
    expect(jsonDecode(seen[1].body), {'a': 1});
    expect(
      seen[1].url.toString(),
      'https://api.example.test/api/field/devices',
    );
  });

  test(
    'each POST gets its own key unless the caller passes one to retry with',
    () async {
      final keys = <String>[];
      final c = clientFor(
        MockClient((r) async {
          keys.add(r.headers['Idempotency-Key']!);
          return json(200, {});
        }),
      );
      await c.post('/x');
      await c.post('/x');
      await c.post('/x', idempotencyKey: 'retry-1');
      expect(keys[0], isNot(keys[1]));
      expect(keys[2], 'retry-1');
    },
  );

  test('a bearer given for one call replaces the stored token (sign-in, before it is stored)', () async {
    String? auth;
    final c = clientFor(
      MockClient((r) async {
        auth = r.headers['Authorization'];
        return json(200, {});
      }),
      token: null,
    );
    await c.get('/api/me', bearer: 'fresh');
    expect(auth, 'Bearer fresh');
  });

  test('a connection that cannot be trusted (a login page on the Wi-Fi, a wrong clock) is no answer', () async {
    final reached = <bool>[];
    final c = clientFor(
      MockClient((r) async => throw const HandshakeException('not our server')),
    )..onReachable = reached.add;
    await expectLater(c.post('/x'), throwsA(isA<ApiUnreachable>()));
    await expectLater(c.getBytes('/x'), throwsA(isA<ApiUnreachable>()));
    await expectLater(
      c.putBytes(
        'https://files.example.test/x',
        Uint8List(1),
        contentType: 'image/png',
      ),
      throwsA(isA<ApiUnreachable>()),
    );
    expect(reached, [false, false]);
  });

  test('no token, no Authorization header', () async {
    http.Request? seen;
    final c = clientFor(
      MockClient((r) async {
        seen = r;
        return json(200, {});
      }),
      token: null,
    );
    await c.post('/api/auth/exchange', body: {});
    expect(seen!.headers.containsKey('Authorization'), isFalse);
  });

  test('{ error, message, params } becomes ApiError(code, params)', () async {
    final c = clientFor(
      MockClient(
        (r) async => json(409, {
          'error': 'device_other_user',
          'message': 'English for logs',
          'params': {'ownerName': 'Layla'},
        }),
      ),
    );
    await expectLater(
      c.post('/api/field/devices'),
      throwsA(
        isA<ApiError>()
            .having((e) => e.code, 'code', 'device_other_user')
            .having((e) => e.params['ownerName'], 'ownerName', 'Layla')
            .having((e) => e.status, 'status', 409),
      ),
    );
  });

  test('an error body that is not JSON still gives an ApiError, with a code that has no text', () async {
    final c = clientFor(
      MockClient((r) async => http.Response('<html>bad gateway</html>', 502)),
    );
    await expectLater(
      c.get('/x'),
      throwsA(isA<ApiError>().having((e) => e.code, 'code', 'http_502')),
    );
  });

  test(
    'a timeout or a network failure is ApiUnreachable, not an ApiError',
    () async {
      final slow = ApiClient(
        baseUrl: 'https://api.example.test',
        httpClient: MockClient((r) => Completer<http.Response>().future),
        deviceId: () async => 'd',
        appVersion: '1.0.0',
        token: () async => null,
        timeout: const Duration(milliseconds: 20),
      );
      await expectLater(slow.get('/x'), throwsA(isA<ApiUnreachable>()));

      final down = clientFor(
        MockClient((r) async => throw const SocketException('no route')),
      );
      await expectLater(down.get('/x'), throwsA(isA<ApiUnreachable>()));
    },
  );

  test('the timeout can be changed after the config is loaded, and a call can override it', () async {
    final c = clientFor(MockClient((r) => Completer<http.Response>().future));
    expect(c.timeout, const Duration(milliseconds: 3000));
    c.timeout = const Duration(milliseconds: 10);
    await expectLater(c.get('/x'), throwsA(isA<ApiUnreachable>()));
  });

  group('responses every screen must react to are reported on the signals', () {
    Future<ApiSignals> hit(int status, Map<String, Object?> body) async {
      final signals = ApiSignals();
      final c = clientFor(
        MockClient((r) async => json(status, body)),
        signals: signals,
      );
      await expectLater(c.get('/api/field/config'), throwsA(isA<ApiError>()));
      return signals;
    }

    test('426 -> update required, with the version', () async {
      final s = await hit(426, {
        'error': 'app_update_required',
        'params': {'minVersion': '2.0.0'},
      });
      expect(s.status, ApiStatus.updateRequired);
      expect(s.minVersion, '2.0.0');
    });

    test('401 -> unauthorized', () async {
      final s = await hit(401, {'error': 'unauthenticated', 'params': {}});
      expect(s.status, ApiStatus.unauthorized);
    });

    test(
      '403 device_revoked and 410 device_wipe -> handed to the device screens',
      () async {
        expect(
          (await hit(403, {'error': 'device_revoked', 'params': {}})).status,
          ApiStatus.deviceRevoked,
        );
        expect(
          (await hit(410, {'error': 'device_wipe', 'params': {}})).status,
          ApiStatus.deviceWipe,
        );
      },
    );

    test('a quiet call throws its refusal and tells no screen', () async {
      final signals = ApiSignals();
      for (final (status, code) in [
        (401, 'unauthenticated'),
        (403, 'device_revoked'),
        (410, 'device_wipe'),
        (426, 'app_update_required'),
      ]) {
        final c = clientFor(
          MockClient((r) async => json(status, {'error': code, 'params': {}})),
          signals: signals,
        );
        await expectLater(
          c.get('/api/field/config', quiet: true),
          throwsA(isA<ApiError>().having((e) => e.code, 'code', code)),
        );
        expect(signals.status, ApiStatus.ok, reason: code);
      }
    });

    test('any other refusal changes nothing', () async {
      final s = await hit(403, {
        'error': 'permission_denied',
        'params': {'missingPermission': 'x'},
      });
      expect(s.status, ApiStatus.ok);
    });
  });

  group('every HTTP exchange reports whether the server could be reached', () {
    for (final (status, reachable) in [
      (200, true),
      (400, true),
      (403, true),
      (409, true),
      (429, true),
      (499, true),
      (500, false),
      (503, false),
    ]) {
      test('a $status answer reports reachable=$reachable', () async {
        final seen = <bool>[];
        final c = clientFor(
          MockClient((r) async => json(status, {'error': 'x'})),
        )..onReachable = seen.add;
        try {
          await c.get('/api/me');
        } on ApiError {
          // refusals are fine here
        }
        expect(seen, [reachable]);
      });
    }

    test('no answer (a lost connection, a timeout) reports unreachable, and the next answer reports reachable again', () async {
      final seen = <bool>[];
      var fail = true;
      final c = clientFor(
        MockClient((r) async {
          if (fail) throw const SocketException('no signal');
          return json(200, {});
        }),
      )..onReachable = seen.add;
      await expectLater(c.get('/api/me'), throwsA(isA<ApiUnreachable>()));
      fail = false;
      await c.get('/api/me');
      expect(seen, [false, true]);

      final slow =
          clientFor(
              MockClient((r) async {
                await Future<void>.delayed(const Duration(milliseconds: 100));
                return json(200, {});
              }),
            )
            ..timeout = const Duration(milliseconds: 10)
            ..onReachable = seen.add;
      await expectLater(slow.get('/api/me'), throwsA(isA<ApiUnreachable>()));
      expect(seen.last, isFalse);
    });
  });
}
