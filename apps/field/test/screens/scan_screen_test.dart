import 'dart:convert';

import 'package:bms_field/api/errors.dart';

import 'package:bms_field/scan/scan_service.dart';
import 'package:bms_field/scan/token.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/screens/scan_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart' show openAttempt, uuid;
import '../support/scan_harness.dart';

const tFatima = 'tok-fatima';
const tReem = 'tok-reem';
const tRevoked = 'tok-revoked';
const tNoFund = 'tok-nofund';
const tOtherDist = 'tok-other-dist';
const tElsewhere = 'tok-elsewhere';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;

  setUp(() async {
    h = ScanHarness();
    h.offline = true;
    await h.seed(
      stations: [
        {'id': sA, 'name': 'Hall A'},
        {'id': sB, 'name': 'Hall B'},
      ],
      recipients: [
        recipientJson(
          id: 'r1',
          name: 'Fatima Abu Hasan',
          ref: 'TP-GZ-00418',
          size: 5,
          tokens: [tokenJson(tFatima)],
          mayReceive: [
            {'name': 'Fatima Abu Hasan', 'note': 'head_of_household'},
          ],
        ),
        recipientJson(
          id: 'r2',
          name: 'Reem Awad',
          ref: 'TP-GZ-00290',
          status: 'collected',
          collectedAt: '2026-12-20T09:36:00.000Z',
          collectedStation: 'Hall A',
          collectedBy: 'Khaled M.',
          tokens: [tokenJson(tReem)],
        ),
        recipientJson(
          id: 'r3',
          name: 'Salma Nasser',
          ref: 'TP-GZ-00301',
          tokens: [tokenJson(tRevoked, revoked: true)],
        ),
        recipientJson(
          id: 'r4',
          name: 'Huda Barghouti',
          ref: 'TP-GZ-00302',
          fundRule: 'zakat_only',
          eligible: false,
          tokens: [tokenJson(tNoFund)],
        ),
        recipientJson(
          id: 'r5',
          name: 'Omar Saleh',
          ref: 'TP-GZ-00303',
          tokens: [
            tokenJson(
              tOtherDist,
              kind: 'distribution',
              distributionId: otherDId,
            ),
          ],
        ),
      ],
    );
    // A family that is in another downloaded distribution, so its card is known but not on this list.
    await h.seed(
      distribution: otherDId,
      recipients: [
        recipientJson(
          id: 'x1',
          name: 'Rania Khoury',
          ref: 'TP-GZ-00587',
          size: 4,
          tokens: [tokenJson(tElsewhere)],
        ),
      ],
    );
  });
  tearDown(() => h.close());

  /// Shows the scan screen. With several stations nothing is chosen for the person, so the helper picks [station] first
  /// (null leaves the picker alone, for the tests of the picker itself).
  Future<void> show(
    WidgetTester tester, {
    String lang = 'en',
    String? station = 'Hall A',
  }) async {
    tester.view.physicalSize = const Size(360, 960);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      h.app(
        ScanScreen(
          session: h.session,
          services: h.services,
          distributionId: dId,
        ),
        lang: lang,
      ),
    );
    await tester.pumpAndSettle();
    if (station != null &&
        find.byKey(const Key('station-picker')).evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const Key('station-picker')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(station).last);
      await tester.pumpAndSettle();
    }
  }

  Future<void> typeToken(WidgetTester tester, String token) async {
    await tester.enterText(find.byKey(const Key('token-field')), token);
    await tester.tap(find.byKey(const Key('look-up')));
    await tester.pumpAndSettle();
  }

  final cases = <(String, String, String, String, String, String)>[
    // token, en title, en text part, ar title, ar text part, queued result
    (
      tFatima,
      'On the list',
      'Check the person',
      'ضمن القائمة',
      'التحقق من الشخص',
      '',
    ),
    (
      tElsewhere,
      'Not on the list',
      'ask a Country Manager to do it in the web app',
      'خارج القائمة',
      'اطلب من مدير الدولة',
      'not_on_list',
    ),
    (
      tReem,
      'Already collected',
      '(TP-GZ-00290) collected from this distribution at',
      'سبق أن استلمت',
      'من هذا التوزيع في',
      'already_collected',
    ),
    (
      tRevoked,
      'Revoked or lost ID',
      'Ask the family to visit the office for a new card.',
      'هوية ملغاة أو مفقودة',
      'اطلب من العائلة زيارة المكتب',
      'revoked',
    ),
    (
      tOtherDist,
      'Not valid for this distribution',
      'issued for a different distribution, or this one is closed',
      'غير صالحة لهذا التوزيع',
      'صدرت هذه البطاقة لتوزيع آخر',
      'not_valid_for_distribution',
    ),
    (
      tNoFund,
      'Not eligible for this fund',
      'this distribution pays zakat only',
      'غير مستحقة لهذا الصندوق',
      'يدفع من الزكاة فقط',
      'not_eligible_for_fund',
    ),
    (
      'nobody-has-this',
      'Code not recognised',
      'Check that the whole QR code is in view',
      'الرمز غير معروف',
      'تأكّد من ظهور رمز QR كاملًا',
      'unknown_token',
    ),
  ];

  for (final (lang, text) in [
    ('en', 'This distribution starts on \u20662026-12-21\u2069'),
    ('ar', 'يبدأ هذا التوزيع في \u20662026-12-21\u2069'),
  ]) {
    testWidgets('a distribution that has not started says so, $lang', (
      tester,
    ) async {
      await show(tester, lang: lang);
      expect(find.byKey(const Key('not-started')), findsNothing);
      await tester.pumpWidget(const SizedBox());
      await h.db.customStatement(
        "update distributions set header_json = replace(header_json, '2026-12-20', '2026-12-21')",
      );
      await show(tester, lang: lang);
      expect(find.textContaining(text), findsOneWidget);
    });
  }

  for (final c in cases) {
    for (final lang in ['en', 'ar']) {
      testWidgets('offline ${c.$1} shows its card in $lang', (tester) async {
        await show(tester, lang: lang);
        await typeToken(tester, c.$1);
        expect(find.text(lang == 'en' ? c.$2 : c.$4), findsWidgets);
        expect(find.textContaining(lang == 'en' ? c.$3 : c.$5), findsWidgets);
        expect(find.byType(ErrorWidget), findsNothing);
      });
    }
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('scan result goldens, $lang: On the list', (tester) async {
      await show(tester, lang: lang);
      await typeToken(tester, tFatima);
      await ScanHarness.settleImages(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/scan_on_list_$lang.png'),
      );
    });

    testWidgets('scan result goldens, $lang: Already collected', (
      tester,
    ) async {
      await show(tester, lang: lang);
      await typeToken(tester, tReem);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/scan_already_collected_$lang.png'),
      );
    });

    testWidgets('scan screen golden, $lang: waiting for a card', (
      tester,
    ) async {
      await show(tester, lang: lang);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/scan_waiting_$lang.png'),
      );
    });
  }

  testWidgets(
    'the scan screen pulls the changes feed when entered and each time the user comes back to it',
    (tester) async {
      h.offline = false;
      var pulls = 0;
      h.handler = (r) async {
        if (r.url.path == '/api/field/distributions/$dId/changes') {
          pulls++;
          return http.Response(
            jsonEncode({
              'cursor': 'c',
              'revokedHashes': <String>[],
              'removedRecipientIds': <String>[],
              'collectedRecipientIds': <Object?>[],
            }),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }
        return http.Response('{}', 200);
      };
      h.services.startSync('c1');
      await show(tester);
      final entered = pulls;
      expect(entered, greaterThanOrEqualTo(1));

      await tester.tap(find.byKey(const Key('manual-search')));
      await tester.pumpAndSettle();
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(
        pulls,
        greaterThan(entered),
        reason: 'back on the scan screen: pulled',
      );

      final afterLookup = pulls;
      await typeToken(tester, tFatima);
      await tester.tap(find.byKey(const Key('open-family')));
      await tester.pumpAndSettle();
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(
        pulls,
        greaterThan(afterLookup),
        reason: 'back from the family screen: pulled',
      );
      h.services.stopSync();
    },
  );

  testWidgets('a collected family says when, where and by whom', (
    tester,
  ) async {
    await show(tester);
    await typeToken(tester, tReem);
    expect(
      find.textContaining(
        'at Hall A (scanned by Khaled M.). Nothing was logged.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('a token marked revoked locally shows "Revoked or lost ID"', (
    tester,
  ) async {
    await show(tester);
    await typeToken(tester, tRevoked);
    expect(find.text('Revoked or lost ID'), findsOneWidget);
    expect(find.byKey(const Key('open-family')), findsNothing);
  });

  testWidgets(
    'with several stations nothing is chosen for the person: a scan asks for a station first, then goes',
    (tester) async {
      await show(tester, station: null);
      await typeToken(tester, tFatima);
      expect(
        find.textContaining('Choose your station above before scanning'),
        findsOneWidget,
      );
      expect(find.text('On the list'), findsNothing);
      expect(await h.db.queueFor('u1'), isEmpty);
      await tester.tap(find.byKey(const Key('station-picker')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Hall A').last);
      await tester.pumpAndSettle();
      await typeToken(tester, tFatima);
      expect(find.text('On the list'), findsOneWidget);
    },
  );

  testWidgets(
    'at another station the card says so and asks for a reason later',
    (tester) async {
      await show(tester, station: null);
      await tester.tap(find.byKey(const Key('station-picker')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Hall B').last);
      await tester.pumpAndSettle();
      await typeToken(tester, tFatima);
      expect(find.text('At another station'), findsOneWidget);
      expect(
        find.textContaining('Listed at Hall A, not at this station'),
        findsOneWidget,
      );
      expect(find.textContaining('needs a reason'), findsOneWidget);
    },
  );

  testWidgets(
    'every blocked local result queues a scan_denial in the SyncItem shape, with only the token hash',
    (tester) async {
      await show(tester);
      await typeToken(tester, tRevoked);
      final rows = await h.db.queueFor('u1');
      expect(rows, hasLength(1));
      final p = jsonDecode(rows.single.payloadJson) as Map<String, dynamic>;
      expect(p['type'], 'scan_denial');
      expect(p['distributionId'], dId);
      final d = p['denial'] as Map<String, dynamic>;
      expect(d.keys.toSet(), {
        'id',
        'tokenHash',
        'householdId',
        'stationId',
        'result',
        'deviceTime',
      });
      expect(d['result'], 'revoked');
      expect(d['tokenHash'], hashOfToken(tRevoked));
      expect(d['householdId'], 'h-r3');
      expect(d['stationId'], sA);
      expect(RegExp(r'^[0-9a-f-]{36}$').hasMatch(d['id'] as String), isTrue);
      expect(DateTime.parse(d['deviceTime'] as String).isUtc, isTrue);
      expect(rows.single.payloadJson.contains(tRevoked), isFalse);
      expect(rows.single.ownerUserId, 'u1');

      // On the list is not blocked: nothing more is queued.
      await tester.tap(find.byKey(const Key('scan-next')));
      await tester.pumpAndSettle();
      await typeToken(tester, tFatima);
      expect(await h.db.queueFor('u1'), hasLength(1));
    },
  );

  testWidgets(
    'with no downloaded list and no connection it says why and what to do',
    (tester) async {
      await h.db.delete(h.db.distributions).go();
      await show(tester);
      await typeToken(tester, tFatima);
      expect(
        find.textContaining('no downloaded list for this distribution'),
        findsOneWidget,
      );
      expect(find.textContaining('Connect to the internet'), findsOneWidget);
    },
  );

  testWidgets('the camera feeds the same lookup, once per code', (
    tester,
  ) async {
    await show(tester);
    expect(find.byKey(const Key('fake-camera')), findsOneWidget);
    h.camera.emit(tRevoked);
    h.camera.emit(tRevoked);
    await tester.pumpAndSettle();
    expect(find.text('Revoked or lost ID'), findsOneWidget);
    expect(await h.db.queueFor('u1'), hasLength(1));
  });

  testWidgets(
    'a camera that cannot open says so and the typed field still works',
    (tester) async {
      await show(tester);
      h.camera.fail();
      await tester.pumpAndSettle();
      expect(find.textContaining('camera could not be opened'), findsOneWidget);
      await typeToken(tester, tRevoked);
      expect(find.text('Revoked or lost ID'), findsOneWidget);
    },
  );

  testWidgets(
    'online: only the extracted token hash goes in the scan body, the answer is shown and the banner says Online',
    (tester) async {
      await h.db.customStatement("UPDATE distributions SET country_id = 'c2'");
      h.offline = false;
      h.scanAnswers({
        'result': 'already_collected',
        'recipient': {
          'id': 'r2',
          'householdRef': 'TP-GZ-00290',
          'displayName': 'Reem Awad',
          'size': 4,
          'stationName': 'Hall A',
          'status': 'collected',
          'fund': 'sadaqah',
          'mayReceive': <Object?>[],
          'items': <Object?>[],
        },
        'previous': {
          'at': '2026-12-20T09:36:00.000Z',
          'stationName': 'Hall A',
          'staffName': 'Khaled M.',
        },
      });
      await show(tester);
      await typeToken(
        tester,
        'https://card.example/id/tp1.abc/?q=test#fragment',
      );
      final scan = h.requests.where(
        (r) => r.url.path == '/api/distributions/$dId/scan',
      );
      expect(scan, hasLength(1));
      expect(jsonDecode(scan.single.body), {
        'tokenHash': hashToken('tp1.abc'),
        'stationId': sA,
      });
      expect(scan.single.headers['x-country-id'], 'c2');
      expect(find.text('Already collected'), findsWidgets);
      expect(find.text('Online'), findsOneWidget);
      // The server logs what it classified: nothing is queued, and the token is nowhere else.
      expect(await h.db.queueFor('u1'), isEmpty);
      expect(find.textContaining('Checked on this phone'), findsNothing);
    },
  );

  testWidgets(
    'with the API slower than the timeout the local classifier answers and the banner says Offline',
    (tester) async {
      h.offline = false;
      h.api.timeout = const Duration(milliseconds: 80);
      h.handler = (r) async {
        await Future<void>.delayed(const Duration(milliseconds: 400));
        return http.Response('{"result":"on_list"}', 200);
      };
      h.services.connection.report(true);
      await show(tester);
      await tester.runAsync(() async {
        await tester.enterText(find.byKey(const Key('token-field')), tRevoked);
        await tester.tap(find.byKey(const Key('look-up')));
        await Future<void>.delayed(const Duration(milliseconds: 700));
      });
      await tester.pumpAndSettle();
      expect(find.text('Revoked or lost ID'), findsOneWidget);
      expect(find.textContaining('Offline'), findsOneWidget);
      expect(find.textContaining('Checked on this phone'), findsOneWidget);
    },
  );

  testWidgets('a refusal from the server is shown as its sentence', (
    tester,
  ) async {
    h.offline = false;
    h.handler = (r) async => http.Response(
      jsonEncode({
        'error': 'scan_rate_limited',
        'message': '',
        'params': {'limit': 30},
      }),
      429,
    );
    await show(tester);
    await typeToken(tester, tFatima);
    expect(
      find.textContaining('Too many scans: the limit is 30 a minute'),
      findsOneWidget,
    );
  });

  for (final status in [500, 502, 401, 426]) {
    test(
      'a $status from the server is no answer: the phone\'s own list decides, and the card still opens',
      () async {
        h.offline = false;
        h.handler = (r) async => http.Response(
          jsonEncode({
            'error': status == 426 ? 'app_update_required' : 'x',
            'message': '',
            'params': {'minVersion': '9.9.9'},
          }),
          status,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
        final dist = (await DistributionInfo.load(h.db, dId))!;
        final svc = ScanService(
          db: h.db,
          api: h.api,
          ownerUserId: 'u1',
          clock: () => h.now!,
        );
        final out = await svc.scan(
          dist: dist,
          countryId: 'c1',
          raw: tFatima,
          stationId: sA,
        );
        expect(out.result, 'on_list');
        expect(out.source, ScanSource.local);
      },
    );
  }

  test('a refusal that is a real answer (a rate limit) is still thrown, not replaced by the local list', () async {
    h.offline = false;
    h.handler = (r) async => http.Response(
      jsonEncode({
        'error': 'scan_rate_limited',
        'message': '',
        'params': {'limit': 30},
      }),
      429,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final svc = ScanService(
      db: h.db,
      api: h.api,
      ownerUserId: 'u1',
      clock: () => h.now!,
    );
    await expectLater(
      svc.scan(dist: dist, countryId: 'c1', raw: tFatima, stationId: sA),
      throwsA(isA<ApiError>()),
    );
  });

  test('a family with a save that got no answer opens to finish it, even when it shows as collected', () async {
    await openAttempt(h.db, n: 1, recipient: 'r2');
    final service = ScanService(
      db: h.db,
      api: h.api,
      ownerUserId: 'u1',
      clock: () => h.now!,
    );
    final dist = (await DistributionInfo.load(h.db, dId))!;
    Future<ScanOutcome> scan() =>
        service.scan(dist: dist, countryId: 'c1', raw: tReem);
    h.offline = true;
    final offline = await scan();
    expect(offline.result, 'on_list');
    expect(offline.recipient!.id, 'r2');
    expect(await h.db.queueFor('u1'), isEmpty, reason: 'not a blocked scan');

    h.offline = false;
    h.scanAnswers({
      'result': 'already_collected',
      'recipient': {'id': 'r2', 'displayName': 'Reem Awad'},
    });
    expect((await scan()).result, 'on_list');

    await h.db.deleteAttempt(uuid(1));
    expect((await scan()).result, 'already_collected');
  });

  test('the service keeps no plain token: the denial of an unknown code holds only its hash', () async {
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final svc = ScanService(
      db: h.db,
      api: h.api,
      ownerUserId: 'u1',
      clock: () => h.now!,
    );
    final out = await svc.scan(
      dist: dist,
      countryId: 'c1',
      raw: 'https://x.test/c/secret-code',
    );
    expect(out.result, 'unknown_token');
    final all = await h.db.select(h.db.queueItems).get();
    expect(all.single.payloadJson.contains('secret-code'), isFalse);
    expect(all.single.payloadJson.contains(out.tokenHash), isTrue);
  });
}

String hashOfToken(String t) => hashToken(t);
