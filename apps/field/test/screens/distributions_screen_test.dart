import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:bms_field/theme.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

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

/// A downloader that does what the test says instead of calling a server.
class _FakeDownloader extends Downloader {
  _FakeDownloader({required super.api, required super.db});
  final calls = <String>[];
  Future<void> Function(DownloadProgress? onProgress)? behaviour;

  @override
  Future<void> download(
    String distributionId, {
    required String countryId,
    required Map<String, Object?> header,
    DownloadProgress? onProgress,
    String? hubFingerprint,
  }) async {
    calls.add('$distributionId $countryId');
    await behaviour?.call(onProgress);
  }
}

Map<String, Object?> header(
  String id,
  String title,
  String date, {
  String status = 'scheduled',
  String? lateUntil,
}) => {
  'id': id,
  'refCode': 'DST-${id.substring(0, 2)}',
  'title': title,
  'date': date,
  'lateUntil': ?lateUntil,
  'status': status,
  'location': {'name': 'Al-Amal hall', 'address': ''},
};

const idToday = '11000000-0000-4000-8000-000000000000';
const idDownloading = '12000000-0000-4000-8000-000000000000';
const idUpcoming = '13000000-0000-4000-8000-000000000000';
const idOld = '14000000-0000-4000-8000-000000000000';
const idYesterday = '15000000-0000-4000-8000-000000000000';
const idClosed = '16000000-0000-4000-8000-000000000000';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late AppServices services;
  late _FakeDownloader downloader;
  late bool online;
  late List<Map<String, Object?>> remote;
  late DateTime now;

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    now = DateTime.utc(2026, 12, 20, 9);
    online = true;
    remote = [];
    db = AppDatabase(NativeDatabase.memory());
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    final api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async {
        if (!online) throw const SocketException('no signal');
        if (r.url.path == '/api/field/distributions') {
          expect(r.headers['x-country-id'], 'c1');
          return http.Response(
            jsonEncode({'items': remote}),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }
        return http.Response('{}', 200);
      }),
      deviceId: device.id,
      appVersion: '0.1.0',
      token: () async => 'tok',
      signals: signals,
    );
    downloader = _FakeDownloader(api: api, db: db);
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
      clock: () => now,
      downloader: downloader,
    );
  });
  tearDown(() => db.close());

  Future<void> package(
    String id,
    Map<String, Object?> h, {
    required int chunks,
    required int stored,
    required DateTime generated,
    required bool activated,
  }) async {
    final pid = 'pkg-$id';
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: pid,
            headerJson: jsonEncode(h),
            manifestJson: jsonEncode({
              'packageId': pid,
              'distributionId': id,
              'generatedAt': generated.toIso8601String(),
              'chunkCount': chunks,
              'chunkSha256': List.filled(chunks, 'a' * 64),
              'publicKeyId': 'k',
              'signature': 'AAAA',
            }),
            activatedAt: Value(activated ? generated : null),
          ),
        );
    for (var i = 0; i < stored; i++) {
      await db
          .into(db.chunks)
          .insert(
            ChunksCompanion.insert(
              packageId: pid,
              index: i,
              sha256: 'a' * 64,
              body: Uint8List.fromList([1]),
            ),
          );
    }
  }

  Future<void> show(
    WidgetTester tester, {
    String lang = 'en',
    String? country = 'c1',
    bool lead = false,
    Size size = const Size(360, 1100),
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        locale: Locale(lang),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        theme: AppTheme.light(languageCode: lang),
        home: DistributionsScreen(
          session: Session(
            userId: 'u1',
            name: lang == 'ar' ? 'سامي' : 'Sami',
            token: 'tok',
            lastOnlineContact: now,
            countryId: country,
            leadCountryIds: lead ? ['c1'] : const [],
          ),
          services: services,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  /// Today's ready and downloading, an upcoming one not downloaded, one out of date; plus what must not be listed.
  Future<void> seed(String lang) async {
    final ar = lang == 'ar';
    final hToday = header(
      idToday,
      ar ? 'طرود الشتاء' : 'Winter food parcels',
      '2026-12-20',
    );
    final hDownloading = header(
      idDownloading,
      ar ? 'كسوة الأطفال' : 'Children clothing',
      '2026-12-20',
    );
    final hUpcoming = header(
      idUpcoming,
      ar ? 'سلال رمضان' : 'Ramadan baskets',
      '2026-12-27',
    );
    final hOld = header(
      idOld,
      ar ? 'مساعدات الإيجار' : 'Rent support',
      '2026-12-23',
    );
    remote = [
      hToday,
      hDownloading,
      hUpcoming,
      hOld,
      header(idYesterday, 'Yesterday', '2026-12-19'),
      header(idClosed, 'Closed one', '2026-12-21', status: 'closed'),
    ];
    await package(
      idToday,
      hToday,
      chunks: 10,
      stored: 0,
      generated: now.subtract(const Duration(hours: 2)),
      activated: true,
    );
    await package(
      idDownloading,
      hDownloading,
      chunks: 10,
      stored: 3,
      generated: now.subtract(const Duration(hours: 1)),
      activated: false,
    );
    await package(
      idOld,
      hOld,
      chunks: 4,
      stored: 0,
      generated: now.subtract(const Duration(hours: 30)),
      activated: true,
    );
  }

  testWidgets(
    'online: today and upcoming with the four download states, a banner for the old package, and the connection mode',
    (tester) async {
      await seed('en');
      await show(tester);

      expect(find.text('Online'), findsOneWidget);
      expect(find.text('Today'.toUpperCase()), findsOneWidget);
      expect(find.text('Upcoming'.toUpperCase()), findsOneWidget);
      expect(find.text('Winter food parcels'), findsOneWidget);
      expect(find.text('Yesterday'), findsNothing, reason: 'yesterday is over');
      expect(
        find.text('Closed one'),
        findsNothing,
        reason: 'a closed distribution is not worked',
      );

      String state(String id) => tester
          .widget<Text>(
            find.descendant(
              of: find.byKey(Key('state-$id')),
              matching: find.byType(Text),
            ),
          )
          .data!;
      expect(state(idToday), 'Ready');
      expect(state(idDownloading), 'Downloading 3 of 10');
      expect(state(idUpcoming), 'Not downloaded');
      expect(state(idOld), 'Out of date');
      expect(find.byKey(const Key('stale-banner')), findsOneWidget);
      expect(find.textContaining('more than 24 hours old'), findsOneWidget);
      // Today's ready one needs no button; the others do.
      expect(find.text('Download'), findsOneWidget);
      expect(find.text('Resume'), findsOneWidget);
      expect(find.text('Download again'), findsOneWidget);
    },
  );

  testWidgets(
    'only a country lead can start hub setup and cancellation does not register',
    (tester) async {
      await seed('en');
      await show(tester);
      final hub = find.byKey(const Key('hub-$idToday'));
      expect(hub, findsNothing);
      await show(tester, lead: true);
      expect(hub, findsOneWidget);
      await tester.tap(hub);
      await tester.pumpAndSettle();
      expect(find.textContaining('Wi-Fi hotspot'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Wi-Fi hotspot'), findsNothing);
    },
  );

  testWidgets('a ready distribution opens the scanner, online or not', (
    tester,
  ) async {
    await seed('en');
    online = false;
    await show(tester);
    final scan = find.byKey(const Key('scan-$idToday'));
    expect(scan, findsOneWidget);
    expect(find.text('Open scanner'), findsOneWidget);
    expect(tester.widget<OutlinedButton>(scan).onPressed, isNotNull);
    // Not for the one that is only downloading or out of date.
    expect(find.byKey(const Key('scan-$idOld')), findsNothing);
    expect(find.byKey(const Key('scan-$idDownloading')), findsNothing);
  });

  testWidgets('no banner when every package is fresh', (tester) async {
    final h = header(idToday, 'Winter food parcels', '2026-12-20');
    remote = [h];
    await package(
      idToday,
      h,
      chunks: 2,
      stored: 0,
      generated: now.subtract(const Duration(hours: 23)),
      activated: true,
    );
    await show(tester);
    expect(find.byKey(const Key('stale-banner')), findsNothing);
  });

  testWidgets(
    'offline: what is on the phone is listed, the mode says offline and nothing can be downloaded',
    (tester) async {
      await seed('en');
      online = false;
      await show(tester);
      expect(find.textContaining('Offline'), findsOneWidget);
      expect(find.text('Winter food parcels'), findsOneWidget);
      expect(
        find.text('Ramadan baskets'),
        findsNothing,
        reason: 'not on the phone',
      );
      final buttons = tester.widgetList<FilledButton>(
        find.byType(FilledButton),
      );
      expect(buttons.every((b) => b.onPressed == null), isTrue);
    },
  );

  testWidgets(
    'Download asks for this distribution in this country, shows progress, then Ready',
    (tester) async {
      final h = header(idUpcoming, 'Ramadan baskets', '2026-12-27');
      remote = [h];
      final finish = Completer<void>();
      downloader.behaviour = (onProgress) async {
        onProgress?.call(4, 10);
        await finish.future;
        await package(
          idUpcoming,
          h,
          chunks: 10,
          stored: 0,
          generated: now,
          activated: true,
        );
      };
      await show(tester);
      await tester.tap(find.text('Download'));
      await tester.pump();
      expect(downloader.calls, ['$idUpcoming c1']);
      expect(find.text('Downloading 4 of 10'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsOneWidget);
      expect(
        tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );

      finish.complete();
      await tester.pumpAndSettle();
      expect(find.text('Ready'), findsOneWidget);
      expect(find.byType(FilledButton), findsNothing);
    },
  );

  testWidgets(
    'a download that could not be verified says so, with who to ask, and can be tried again',
    (tester) async {
      remote = [header(idUpcoming, 'Ramadan baskets', '2026-12-27')];
      downloader.behaviour = (_) async => throw const ManifestNotVerified();
      await show(tester);
      await tester.tap(find.text('Download'));
      await tester.pumpAndSettle();
      expect(find.textContaining('could not be verified'), findsOneWidget);
      expect(
        find.textContaining('Country Manager or System Admin'),
        findsOneWidget,
      );
      expect(find.text('Download'), findsOneWidget);
    },
  );

  testWidgets(
    'a refusal from the server is shown as its sentence, not its code',
    (tester) async {
      remote = [header(idUpcoming, 'Ramadan baskets', '2026-12-27')];
      downloader.behaviour = (_) async => throw const ApiError(
        code: 'distribution_not_downloadable',
        status: 409,
        params: {'status': 'closed'},
      );
      await show(tester);
      await tester.tap(find.text('Download'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('cannot be downloaded for offline use'),
        findsOneWidget,
      );
      expect(
        find.textContaining('distribution_not_downloadable'),
        findsNothing,
      );
    },
  );

  testWidgets('a user with no country sees why and what to do', (tester) async {
    await show(tester, country: null);
    expect(
      find.textContaining('no distributions in any country'),
      findsOneWidget,
    );
  });

  for (final lang in ['en', 'ar']) {
    testWidgets('distributions list golden, $lang, 360 px wide', (
      tester,
    ) async {
      await seed(lang);
      await show(tester, lang: lang);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/distributions_$lang.png'),
      );
    });

    testWidgets('distributions list offline golden, $lang', (tester) async {
      await seed(lang);
      online = false;
      await show(tester, lang: lang, size: const Size(360, 700));
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/distributions_offline_$lang.png'),
      );
    });
  }

  testWidgets('Arabic is right to left', (tester) async {
    await seed('ar');
    await show(tester, lang: 'ar');
    expect(
      Directionality.of(tester.element(find.byType(DistributionsScreen))),
      TextDirection.rtl,
    );
    expect(find.text('متصل بالإنترنت'), findsOneWidget);
    expect(find.text('جارٍ التنزيل 3 من 10'), findsOneWidget);
  });
}
