import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/scan/token.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import '../support/scan_harness.dart' show FakeCamera;
import 'recorded_journey.dart';

/// The journey of Phase 3c as the app sees it: download a distribution, scan a typed token, confirm with a signature,
/// go offline, confirm another family, come back online and see both sent. It is written once here and run twice:
///  - headless, by `test/journey/handover_journey_test.dart` under `flutter test` (a fake API behind a `MockClient`);
///  - on a device, by `integration_test/handover_test.dart` (the same fake API served from a Dart `HttpServer`).
/// The fake API replays what the real API answered in `apps/api/src/modules/field/field-journey.e2e.test.ts`
/// (`recorded_journey.dart`, signed with a test key). The real API has no test sign-in: the session is put into the
/// database directly.

class _Auth implements Authenticator {
  @override
  Future<bool> authenticate(String reason) async => true;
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

/// A fake BMS API that replays the answers recorded from the real one.
class JourneyApi {
  JourneyApi() : rec = jsonDecode(recordedJourneyJson) as Map<String, dynamic>;

  final Map<String, dynamic> rec;

  /// Where the app reaches this API (changes when it is served from a real socket).
  String base = 'https://api.example.test';

  /// No signal: every call fails as if the network were gone.
  bool offline = false;

  int packagePosts = 0;
  int chunkGets = 0;
  int packageCompletes = 0;
  final scans = <String>[];
  final collections = <Map<String, dynamic>>[];
  final syncs = <Map<String, dynamic>>[];
  final presigns = <Map<String, dynamic>>[];
  final puts = <String>[];
  final fileCompletes = <Map<String, dynamic>>[];

  String get distributionId => rec['distributionId'] as String;
  String get publicKey => rec['publicKey'] as String;
  String get date => rec['date'] as String;
  List<String> get tokens => (rec['tokens'] as List).cast<String>();

  /// The phone's own clock: midday on the distribution's day.
  DateTime get now {
    final d = DateTime.parse(date);
    return DateTime(d.year, d.month, d.day, 12);
  }

  Map<String, dynamic> _m(String key) => rec[key] as Map<String, dynamic>;

  http.Response _json(Object? body, [int status = 200]) => http.Response(
    jsonEncode(body),
    status,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );

  Future<http.Response> handle(http.Request r) async {
    if (offline) throw const SocketException('no signal');
    final path = r.url.path;
    final isJson = (r.headers['content-type'] ?? '').contains('json');
    final body = r.bodyBytes.isEmpty || !isJson ? null : jsonDecode(r.body);
    switch ('${r.method} ${path.replaceAll(distributionId, ':id')}') {
      case 'GET /api/field/config':
        return _json(rec['config']);
      case 'GET /api/field/distributions':
        return _json({
          'items': [rec['listItem']],
        });
      case 'POST /api/field/distributions/:id/package':
        packagePosts++;
        return _json(rec['manifest'], 201);
      case 'GET /api/field/distributions/:id/changes':
        return _json(rec['changes']);
      case 'POST /api/distributions/:id/scan':
        expect((body as Map).containsKey('token'), isFalse);
        final hash = body['tokenHash'] as String;
        scans.add(hash);
        final i = tokens.indexWhere((token) => hashToken(token) == hash);
        return i < 0
            ? _json({'error': 'not_found', 'message': ''}, 404)
            : _json((rec['scans'] as List)[i]);
      case 'POST /api/distributions/:id/collections':
        collections.add((body as Map).cast<String, dynamic>());
        return _json(rec['collection201'], 201);
      case 'POST /api/field/sync':
        final batch = (body as Map).cast<String, dynamic>();
        syncs.add(batch);
        final template = ((_m('sync')['items'] as List).first as Map)
            .cast<String, dynamic>();
        return _json({
          'items': [
            for (final item in batch['items'] as List)
              {...template, 'id': ((item as Map)['collection'] as Map)['id']},
          ],
        }, 201);
      case 'POST /api/field/files/presign':
        final b = (body as Map).cast<String, dynamic>();
        presigns.add(b);
        return _json({
          ..._m('presign'),
          'url': '$base/put/${b['collectionId']}/${b['kind']}',
        }, 201);
      case 'POST /api/field/files/complete':
        fileCompletes.add((body as Map).cast<String, dynamic>());
        return _json(rec['complete']);
    }
    final chunk = RegExp(r'^/api/field/packages/([^/]+)/chunks/(\d+)$')
        .firstMatch(path);
    if (r.method == 'GET' && chunk != null) {
      chunkGets++;
      final text =
          (rec['chunks'] as List)[int.parse(chunk.group(2)!)] as String;
      return http.Response.bytes(
        utf8.encode(text),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (r.method == 'POST' &&
        RegExp(r'^/api/field/packages/[^/]+/complete$').hasMatch(path)) {
      packageCompletes++;
      return _json(rec['packageComplete']);
    }
    if (r.method == 'PUT' && path.startsWith('/put/')) {
      puts.add(path.substring(5));
      return http.Response('', 200);
    }
    return _json({'error': 'not_found', 'message': path}, 404);
  }

  /// Serves this API on a real socket (the device run). Returns the server; [base] is set to its address.
  Future<HttpServer> serve() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    base = 'http://127.0.0.1:${server.port}';
    server.listen((request) async {
      final bytes = await request.fold<BytesBuilder>(
        BytesBuilder(),
        (b, d) => b..add(d),
      );
      final fake = http.Request(request.method, request.requestedUri)
        ..bodyBytes = bytes.takeBytes();
      request.headers.forEach(
        (name, values) => fake.headers[name] = values.join(','),
      );
      try {
        final r = await handle(fake);
        request.response.statusCode = r.statusCode;
        r.headers.forEach(request.response.headers.set);
        request.response.add(r.bodyBytes);
        await request.response.close();
      } on SocketException {
        // No signal: the connection just dies.
        final socket = await request.response.detachSocket();
        socket.destroy();
      }
    });
    return server;
  }
}

/// What a journey runs on: an in-memory database with a signed-in session, the services wired to the fake API.
class JourneyEnv {
  JourneyEnv._(this.api, this.db, this.services, this.files, this.camera);

  final JourneyApi api;
  final AppDatabase db;
  final AppServices services;
  final Directory files;
  final FakeCamera camera;

  /// [client] null: a `MockClient` on [api] (the headless run). [useMockStorage]: the secure storage is a test double.
  static Future<JourneyEnv> start(
    JourneyApi api, {
    http.Client? client,
    bool useMockStorage = true,
  }) async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    if (useMockStorage) FlutterSecureStorage.setMockInitialValues({});
    final files = Directory.systemTemp.createTempSync('bms_journey_');
    final db = AppDatabase(NativeDatabase.memory());
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    final now = api.now;
    final apiClient = ApiClient(
      baseUrl: api.base,
      httpClient: client ?? MockClient(api.handle),
      deviceId: device.id,
      appVersion: '0.1.0',
      token: () async => (await db.currentSession())?.token,
      signals: signals,
    );
    // The real API has no test sign-in path: the signed-in session is written straight into the database.
    await db.saveSession(
      userId: 'journey-user',
      name: 'Amina R.',
      token: 'tok',
      lastOnlineContact: now,
      countryId: api.rec['countryId'] as String,
      countryCode: api.rec['countryCode'] as String,
      leadCountryIds: const [],
    );
    final camera = FakeCamera();
    final services = AppServices(
      db: db,
      lock: AppLock(_Auth()),
      api: apiClient,
      signals: signals,
      signIn: SignIn(
        oauth: _OAuth(),
        api: apiClient,
        db: db,
        device: device,
        appVersion: '0.1.0',
        clock: () => now,
      ),
      clock: () => now,
      // The package is verified against the test key the recording was signed with.
      downloader: Downloader(
        api: apiClient,
        db: db,
        clock: () => now,
        publicKey: api.publicKey,
      ),
      camera: camera,
      filesDir: () async => files,
    );
    return JourneyEnv._(api, db, services, files, camera);
  }

  Future<void> close() async {
    services.stopSync();
    await db.close();
    if (files.existsSync()) files.deleteSync(recursive: true);
  }
}

/// Pumps (also in real time, for the PNG encoder and the files) until [done] holds, up to about [seconds] seconds.
Future<void> _until(
  WidgetTester tester,
  bool Function() done, {
  int seconds = 15,
  String? what,
}) async {
  for (var i = 0; i < seconds * 10; i++) {
    await tester.pump(const Duration(milliseconds: 50));
    if (done()) return;
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 50)),
    );
  }
  throw TestFailure('Timed out waiting for ${what ?? 'the condition'}');
}

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

Future<void> _sign(WidgetTester tester) async {
  final pad = find.byKey(const Key('signature-pad'));
  final g = await tester.startGesture(tester.getCenter(pad));
  await g.moveBy(const Offset(60, 20));
  await g.moveBy(const Offset(-30, 40));
  await g.moveBy(const Offset(80, -10));
  await g.up();
  await tester.pumpAndSettle();
}

/// Type a token, look it up, open the family, tick the identity check, confirm, sign, save; ends on the saved screen.
Future<void> _handOver(
  WidgetTester tester,
  String token, {
  required String savedNote,
}) async {
  await _until(
    tester,
    () => find.byKey(const Key('token-field')).evaluate().isNotEmpty,
    what: 'the scan screen',
  );
  await tester.enterText(find.byKey(const Key('token-field')), token);
  await _tap(tester, find.byKey(const Key('look-up')));
  await _until(
    tester,
    () => find.byKey(const Key('open-family')).evaluate().isNotEmpty,
    what: 'the scan result',
  );
  await _tap(tester, find.byKey(const Key('open-family')));
  // The recorded package has no photos, so the person is checked against their ID or the record, by an explicit tick.
  await _tap(tester, find.byKey(const Key('identity-check')));
  await _tap(tester, find.byKey(const Key('confirm')));
  await _sign(tester);
  final save = find.byKey(const Key('save-receipt'));
  await tester.ensureVisible(save);
  // The camera may still be recovering an interrupted capture from disk.
  await _until(
    tester,
    () => tester.widget<FilledButton>(save).onPressed != null,
    what: 'receipt ready to save',
  );
  await tester.runAsync(() async {
    await tester.tap(find.byKey(const Key('save-receipt')));
    await Future<void>.delayed(const Duration(milliseconds: 300));
  });
  await _until(
    tester,
    () => find.byKey(const Key('done-title')).evaluate().isNotEmpty,
    what: 'the saved screen',
  );
  expect(find.text(savedNote), findsOneWidget);
  await _tap(tester, find.byKey(const Key('receipt-next')));
}

/// The whole journey. [env] has the app's services and the fake API; the widget tree is built here.
Future<void> runHandoverJourney(WidgetTester tester, JourneyEnv env) async {
  final api = env.api;
  final db = env.db;
  tester.view.physicalSize = const Size(360, 1000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    BmsFieldApp(locale: const Locale('en'), services: env.services),
  );
  await tester.pumpAndSettle();

  // 1. Download: the list comes from the API, the package is verified with the test key and every chunk is hashed.
  await _until(
    tester,
    () => find.text('Download').evaluate().isNotEmpty,
    what: 'the distribution list',
  );
  await _tap(tester, find.text('Download'));
  await _until(
    tester,
    () => find.byKey(Key('scan-${api.distributionId}')).evaluate().isNotEmpty,
    what: 'the package to be ready',
  );
  expect(api.packagePosts, 1);
  expect(api.chunkGets, (api.rec['manifest'] as Map)['chunkCount']);
  expect(api.packageCompletes, greaterThanOrEqualTo(1));

  // 2. Scan a typed token online and confirm with a signature: the server writes it at once.
  await _tap(tester, find.byKey(Key('scan-${api.distributionId}')));
  await _handOver(
    tester,
    api.tokens[0],
    savedNote: 'Saved to the family’s assistance history. The receipt files are uploaded when the phone is online.',
  );
  expect(api.scans, [hashToken(api.tokens[0])]);
  expect(api.collections, hasLength(1));
  expect(api.collections.first['mode'], 'online');
  expect(api.collections.first['receipt'], 'signature');

  // 3. The signal goes: the next family is confirmed offline and saved on the phone.
  api.offline = true;
  await _handOver(
    tester,
    api.tokens[1],
    savedNote: 'Saved on this phone. The handover and its receipt files are sent when the phone is online.',
  );
  expect(api.collections, hasLength(1), reason: 'nothing reached the server');
  var queue = await db.select(db.queueItems).get();
  expect(queue.where((q) => q.status == QueueStatus.waiting), hasLength(1));

  // 4. The signal is back: the waiting handover goes in one batch and the files of both handovers are uploaded.
  api.offline = false;
  env.services.connection.report(true);
  await _until(
    tester,
    () => api.syncs.isNotEmpty && api.fileCompletes.length >= 4,
    seconds: 30,
    what: 'the queue and the files to be sent',
  );
  expect(api.syncs, hasLength(1));
  final sent = (api.syncs.single['items'] as List).cast<Map>();
  expect(sent, hasLength(1));
  expect(sent.single['type'], 'collection');
  expect(sent.single['collection']['mode'], 'offline');
  expect(sent.single['collection'].containsKey('stationName'), isFalse);
  queue = await db.select(db.queueItems).get();
  expect(
    queue.every(
      (q) => q.status == QueueStatus.sent || q.status == QueueStatus.waiting,
    ),
    isTrue,
  );
  expect(
    queue.where((q) => q.status == QueueStatus.waiting),
    isEmpty,
    reason: 'both handovers are sent',
  );
  // Each handover declared a signature and its strokes: four files, each PUT once.
  expect(api.puts, hasLength(4));
  expect(api.puts.toSet(), hasLength(4));
  final stored = await db.select(db.files).get();
  expect(stored.every((f) => f.status != FileStatus.pendingHandover), isTrue);
}
