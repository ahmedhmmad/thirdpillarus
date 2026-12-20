import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/scan/scan_service.dart';
import 'package:bms_field/screens/family_screen.dart';
import 'package:bms_field/screens/scan_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/scan_harness.dart';

const enSentence =
    'No connection. This distribution pays from held zakat and needs a connection. Try again.';
const arSentence =
    'لا يوجد اتصال. يُدفع هذا التوزيع من الزكاة المحتجزة ويحتاج إلى اتصال بالإنترنت. حاول مرة أخرى.';

/// Legacy packages need a connection. New packages explicitly support held review.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;

  Future<void> setUpHarness({required String funding}) async {
    h = ScanHarness();
    await h.seed(
      fundingSource: funding,
      recipients: [
        recipientJson(
          id: 'r1',
          name: 'Fatima Abu Hasan',
          tokens: [tokenJson('tok')],
        ),
      ],
    );
  }

  tearDown(() => h.close());

  Future<void> showScan(WidgetTester tester, {String lang = 'en'}) async {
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
  }

  Future<void> slowScan(WidgetTester tester) async {
    await tester.runAsync(() async {
      await tester.enterText(find.byKey(const Key('token-field')), 'tok');
      await tester.tap(find.byKey(const Key('look-up')));
      await Future<void>.delayed(const Duration(milliseconds: 700));
    });
    await tester.pumpAndSettle();
  }

  testWidgets('signed review capability allows an offline trust scan', (
    tester,
  ) async {
    await setUpHarness(funding: 'held_trust');
    await h.db.customStatement('update distributions set manifest_json = ?', [
      '{"heldReview":true}',
    ]);
    h.offline = true;
    await showScan(tester);
    await slowScan(tester);
    expect(find.byKey(const Key('result-card')), findsOneWidget);
    expect(find.text(enSentence), findsNothing);
  });

  for (final lang in ['en', 'ar']) {
    testWidgets(
      'held trust + API slower than the timeout: the sentence, no local result, nothing queued ($lang)',
      (tester) async {
        await setUpHarness(funding: 'held_trust');
        h.api.timeout = const Duration(milliseconds: 80);
        h.handler = (r) async {
          await Future<void>.delayed(const Duration(milliseconds: 400));
          return http.Response('{"result":"on_list"}', 200);
        };
        await showScan(tester, lang: lang);
        await slowScan(tester);
        expect(
          find.text(lang == 'en' ? enSentence : arSentence),
          findsOneWidget,
        );
        expect(find.byKey(const Key('result-card')), findsNothing);
        expect(find.byKey(const Key('open-family')), findsNothing);
        expect(await h.db.queueFor('u1'), isEmpty);
      },
    );
  }

  testWidgets(
    'held trust + offline: the same sentence, and a blocked card is not queued either',
    (tester) async {
      await setUpHarness(funding: 'held_trust');
      h.offline = true;
      await showScan(tester);
      await tester.enterText(
        find.byKey(const Key('token-field')),
        'unknown-code',
      );
      await tester.tap(find.byKey(const Key('look-up')));
      await tester.pumpAndSettle();
      expect(find.text(enSentence), findsOneWidget);
      expect(find.byKey(const Key('result-card')), findsNothing);
      expect(await h.db.queueFor('u1'), isEmpty);
    },
  );

  testWidgets(
    'not held trust + API slower than the timeout: still falls back to the local classifier',
    (tester) async {
      await setUpHarness(funding: 'pool');
      h.api.timeout = const Duration(milliseconds: 80);
      h.handler = (r) async {
        await Future<void>.delayed(const Duration(milliseconds: 400));
        return http.Response('{"result":"on_list"}', 200);
      };
      await showScan(tester);
      await slowScan(tester);
      expect(find.text(enSentence), findsNothing);
      expect(find.text('On the list'), findsOneWidget);
    },
  );

  for (final status in [500, 401, 426]) {
    test(
      'held trust: a $status is no answer either, and keeps the held-trust sentence, never the local list',
      () async {
        await setUpHarness(funding: 'held_trust');
        h.handler = (r) async => http.Response(
          '{"error":"x","message":""}',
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
        await expectLater(
          svc.scan(dist: dist, countryId: 'c1', raw: 'tok'),
          throwsA(isA<HeldTrustOffline>()),
        );
      },
    );
  }

  Future<FamilyScreen> family(
    String method, {
    String funding = 'held_trust',
  }) async {
    final dist = (await DistributionInfo.load(h.db, dId))!;
    expect(dist.heldTrust, funding == 'held_trust');
    final view = (await RecipientView.local(h.db, dist, 'r1'))!;
    return FamilyScreen(
      session: h.session,
      services: h.services,
      dist: dist,
      recipient: view,
      method: method,
      tokenHash: method == 'scan' ? 'a' * 64 : null,
      openedAt: DateTime(2026, 12, 20, 11, 41),
    );
  }

  for (final method in ['scan', 'manual']) {
    testWidgets(
      'held trust offline: Confirm is refused with the sentence ($method)',
      (tester) async {
        await setUpHarness(funding: 'held_trust');
        h.services.connection.report(false);
        tester.view.physicalSize = const Size(360, 1100);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(h.app(await family(method)));
        await tester.pumpAndSettle();
        await ScanHarness.settleImages(tester);
        await tester.tap(find.byKey(const Key('family-photo')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Close'));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('held-trust-online')), findsOneWidget);
        expect(find.text(enSentence), findsOneWidget);
        expect(
          tester
              .widget<FilledButton>(find.byKey(const Key('confirm')))
              .onPressed,
          isNull,
        );
        expect(h.handovers, isEmpty);
      },
    );
  }

  testWidgets(
    'the hand-off point refuses a held-trust request with no connection, whoever calls it',
    (tester) async {
      await setUpHarness(funding: 'held_trust');
      tester.view.physicalSize = const Size(360, 600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(h.app(const SizedBox()));
      final context = tester.element(find.byType(SizedBox));
      final dist = (await DistributionInfo.load(h.db, dId))!;
      final view = (await RecipientView.local(h.db, dist, 'r1'))!;
      HandoverRequest req({required bool online, required bool held}) =>
          HandoverRequest(
            distributionId: dId,
            countryId: 'c1',
            recipient: view,
            collectedByPersonId: 'p-r1',
            method: 'manual',
            online: online,
            deviceTime: DateTime(2026, 12, 20),
            staffName: 'Amina R.',
            ownerUserId: 'u1',
            heldTrust: held,
          );
      expect(
        await h.services.beginHandover(context, req(online: false, held: true)),
        isFalse,
      );
      expect(h.handovers, isEmpty);
      expect(
        await h.services.beginHandover(context, req(online: true, held: true)),
        isTrue,
      );
      expect(
        await h.services.beginHandover(
          context,
          req(online: false, held: false),
        ),
        isTrue,
      );
      expect(h.handovers, hasLength(2));
    },
  );

  testWidgets('held trust online: Confirm works as usual', (tester) async {
    await setUpHarness(funding: 'held_trust');
    h.services.connection.report(true);
    tester.view.physicalSize = const Size(360, 1100);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(h.app(await family('scan')));
    await tester.pumpAndSettle();
    await ScanHarness.settleImages(tester);
    await tester.tap(find.byKey(const Key('family-photo')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('held-trust-online')), findsNothing);
    await tester.ensureVisible(find.byKey(const Key('confirm')));
    await tester.tap(find.byKey(const Key('confirm')));
    await tester.pumpAndSettle();
    expect(h.handovers.single.heldTrust, isTrue);
    expect(h.handovers.single.online, isTrue);
  });
}
