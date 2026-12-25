import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/handover/photo.dart';
import 'package:bms_field/scan/camera.dart';
import 'package:bms_field/scan/token.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:bms_field/sync/hub_identity.dart';
import 'package:bms_field/theme.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart' show WidgetTester, find;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const dId = '22222222-2222-4222-8222-222222222222';
const otherDId = '99999999-9999-4999-8999-999999999999';
const sA = '33333333-3333-4333-8333-333333333331';
const sB = '33333333-3333-4333-8333-333333333332';

/// A 1x1 PNG, a stand-in for a thumbnail from the download.
final tinyPng = Uint8List.fromList(
  base64.decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
);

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

/// A camera that shows a box and lets the test "read" a code.
class FakeCamera implements QrCamera {
  void Function(String raw)? _onCode;
  VoidCallback? _onUnavailable;
  int views = 0;

  void emit(String raw) => _onCode?.call(raw);
  void fail() => _onUnavailable?.call();

  @override
  Widget view({
    required void Function(String raw) onCode,
    required VoidCallback onUnavailable,
  }) {
    _onCode = onCode;
    _onUnavailable = onUnavailable;
    views++;
    return const ColoredBox(key: Key('fake-camera'), color: Color(0xFF0B1027));
  }
}

Map<String, Object?> recipientJson({
  required String id,
  required String name,
  String ref = 'TP-GZ-00001',
  int size = 4,
  String stationId = sA,
  String status = 'waiting',
  String fundRule = 'zakat_and_sadaqah',
  bool eligible = true,
  List<Map<String, Object?>>? people,
  List<Map<String, Object?>> mayReceive = const [],
  List<Map<String, Object?>> tokens = const [],
  String? collectedAt,
  String? collectedStation,
  String? collectedBy,
  String itemKind = 'food_parcel',
  String? eligibilityId,
}) => {
  'id': id,
  'householdId': 'h-$id',
  'householdRef': ref,
  'displayName': name,
  'size': size,
  'stationId': stationId,
  'status': status,
  'fundRule': fundRule,
  'eligibleForFund': eligible,
  'eligibilityId': ?eligibilityId,
  'collectedAt': ?collectedAt,
  'collectedStation': ?collectedStation,
  'collectedBy': ?collectedBy,
  'amount': {
    'items': [
      {
        'kind': itemKind,
        'money': {'amount': '45.00', 'currency': 'USD'},
        'quantity': 1,
      },
    ],
  },
  'tokenHashes': tokens,
  'people':
      people ??
      [
        {
          'id': 'p-$id',
          'name': name,
          'role': 'head',
          'mayCollect': true,
          'thumbnail': base64.encode(tinyPng),
        },
      ],
  'mayReceive': mayReceive,
};

Map<String, Object?> tokenJson(
  String token, {
  String kind = 'family',
  bool revoked = false,
  String? distributionId,
  Map<String, Object?>? holder,
}) => {
  'hash': hashToken(token),
  'kind': kind,
  'revoked': revoked,
  'distributionId': ?distributionId,
  'holder': ?holder,
};

/// A thumbprint camera that hands back what the test gives it (null: the person backed out), and a resizer that
/// passes it through, or fails as the test says.
class FakePhotoCamera implements PhotoCamera {
  Uint8List? next;
  Uint8List? lost;
  Object? failure;

  /// The camera stays open until the test completes this.
  Completer<Uint8List?>? waiting;
  int opened = 0;

  @override
  Future<Uint8List?> recoverLostPhoto() async {
    final l = lost;
    lost = null;
    return l;
  }

  @override
  Future<Uint8List?> takePhoto() async {
    opened++;
    if (failure != null) throw failure!;
    if (waiting != null) return waiting!.future;
    return next;
  }
}

class FakeResizer implements ImageResizer {
  Object? failure;
  final shrunk = <Uint8List>[];

  @override
  Future<Uint8List> shrink(Uint8List original) async {
    if (failure != null) throw failure!;
    shrunk.add(original);
    return original;
  }
}

/// What a screen test needs: an in-memory database with a signed-in session and downloaded packages, services with a
/// fake camera and an API that answers as the test says.
class ScanHarness {
  ScanHarness({
    this.now,
    bool realHandover = false,
    Future<void> Function(String newKey)? rekey,
    String? hubPublicKey,
    Future<List<InternetAddress>> Function()? hubAddresses,
    HubIdentities? hubIdentities,
    bool? canHost,
  }) {
    filesRoot = Directory.systemTemp.createTempSync('bms_files_');
    FlutterSecureStorage.setMockInitialValues({});
    now ??= DateTime.utc(2026, 12, 20, 9);
    db = AppDatabase(NativeDatabase.memory());
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async {
        requests.add(r);
        if (offline) throw const SocketException('no signal');
        final h = handler;
        return h == null ? http.Response('{}', 200) : await h(r);
      }),
      deviceId: device.id,
      appVersion: '0.1.0',
      token: () async => 'tok',
      signals: signals,
    );
    services = AppServices(
      db: db,
      lock: AppLock(_Auth()),
      api: api,
      signals: signals,
      signIn: SignIn(
        oauth: _OAuth(),
        api: api,
        db: db,
        device: device,
        appVersion: '0.1.0',
      ),
      clock: () => now!,
      camera: camera,
      photoCamera: photoCamera,
      resizer: resizer,
      filesDir: () async => filesRoot,
      rekey: rekey,
      downloader: hubPublicKey == null
          ? null
          : Downloader(
              api: api,
              db: db,
              publicKey: hubPublicKey,
              clock: () => now!,
            ),
      hubAddresses: hubAddresses ?? () async => const [],
      hubIdentities: hubIdentities,
      canHost: canHost,
      startHandover: realHandover
          ? null
          : (context, request) async => handovers.add(request),
    );
  }

  DateTime? now;
  late final AppDatabase db;
  late final ApiClient api;
  late final AppServices services;
  final camera = FakeCamera();
  final photoCamera = FakePhotoCamera();
  final resizer = FakeResizer();
  late final Directory filesRoot;
  final requests = <http.Request>[];
  final handovers = <HandoverRequest>[];
  bool offline = false;
  Future<http.Response> Function(http.Request r)? handler;

  Session get session => Session(
    userId: 'u1',
    name: 'Amina R.',
    token: 'tok',
    lastOnlineContact: now,
    countryId: 'c1',
  );

  Future<void> close() async {
    await db.close();
    if (filesRoot.existsSync()) filesRoot.deleteSync(recursive: true);
  }

  /// Stores one activated package of [distribution] with [recipients] (as the server sends them).
  Future<void> seed({
    String distribution = dId,
    required List<Map<String, Object?>> recipients,
    List<Map<String, String>>? stations,
    String fundRule = 'zakat_and_sadaqah',
    String status = 'scheduled',
    String title = 'Winter food parcels',
    String unit = 'household',
    String fundingSource = 'pool',
    String date = '2026-12-20',
  }) async {
    final pid = 'pkg-$distribution';
    final header = {
      'id': distribution,
      'refCode': 'DST-1',
      'title': title,
      'date': date,
      'status': status,
      'unit': unit,
      'fundRule': fundRule,
      'fundingSource': fundingSource,
      'currency': 'USD',
      'stations':
          stations ??
          [
            {'id': sA, 'name': 'Hall A'},
          ],
      'location': {'name': 'Community centre, Block 4', 'address': ''},
    };
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: pid,
            headerJson: jsonEncode(header),
            manifestJson: jsonEncode({
              'packageId': pid,
              'distributionId': distribution,
              'generatedAt': now!.toIso8601String(),
              'chunkCount': 1,
              'chunkSha256': ['a' * 64],
              'publicKeyId': 'k',
              'signature': 'AAAA',
            }),
            activatedAt: Value(now),
          ),
        );
    for (final r in recipients) {
      final id = r['id']! as String;
      await db
          .into(db.recipients)
          .insert(
            RecipientsCompanion.insert(
              id: id,
              packageId: pid,
              stationId: r['stationId']! as String,
              dataJson: jsonEncode(r),
            ),
          );
      for (final t in (r['tokenHashes']! as List)) {
        final tk = t as Map<String, Object?>;
        await db
            .into(db.tokenHashes)
            .insert(
              TokenHashesCompanion.insert(
                hash: tk['hash']! as String,
                recipientId: id,
                kind: tk['kind']! as String,
                revoked: Value(tk['revoked'] == true),
                distributionId: tk['distributionId'] as String? ?? distribution,
              ),
            );
      }
      for (final p in (r['people']! as List)) {
        final pm = p as Map<String, Object?>;
        final thumb = pm['thumbnail'] as String?;
        await db
            .into(db.people)
            .insert(
              PeopleCompanion.insert(
                id: pm['id']! as String,
                recipientId: id,
                name: pm['name']! as String,
                thumbnail: Value(thumb == null ? null : base64.decode(thumb)),
              ),
            );
      }
    }
  }

  /// The scan endpoint answers with [body] (online).
  void scanAnswers(Map<String, Object?> body) {
    handler = (r) async {
      if (r.url.path == '/api/distributions/$dId/scan') {
        return http.Response(
          jsonEncode(body),
          200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }
      return http.Response('{}', 200);
    };
  }

  /// Lets the thumbnails finish decoding (the codec runs outside the fake clock). On a busy machine that takes longer than the
  /// first wait, so it goes on, for at most 10 seconds, while a picture on the screen is still empty.
  static Future<void> settleImages(WidgetTester tester) async {
    var wait = 150;
    for (var waited = 0; waited < 10000; waited += wait, wait = 50) {
      await tester.runAsync(
        () => Future<void>.delayed(Duration(milliseconds: wait)),
      );
      await tester.pumpAndSettle();
      final pictures = tester.widgetList<RawImage>(find.byType(RawImage));
      if (pictures.every((p) => p.image != null)) return;
    }
  }

  Widget app(Widget home, {String lang = 'en'}) => MaterialApp(
    debugShowCheckedModeBanner: false,
    locale: Locale(lang),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: AppTheme.light(languageCode: lang),
    builder: (context, child) => Theme(
      data: AppTheme.light(languageCode: lang),
      child: child!,
    ),
    home: home,
  );
}
