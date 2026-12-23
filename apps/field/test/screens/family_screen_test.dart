import 'dart:convert';

import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/screens/family_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart' show openAttempt;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;

  setUp(() async {
    h = ScanHarness();
    h.services.connection.report(true);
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
          size: 6,
          mayReceive: [
            {'name': 'Fatima Abu Hasan', 'note': 'head_of_household'},
          ],
          people: [
            {
              'id': 'p1',
              'name': 'Fatima Abu Hasan',
              'role': 'head',
              'mayCollect': true,
              'thumbnail': base64.encode(tinyPng),
            },
            {
              'id': 'p2',
              'name': 'Amira Saleh',
              'role': 'parent',
              'mayCollect': true,
            },
            {'id': 'p3', 'name': 'Omar', 'role': 'child', 'mayCollect': false},
          ],
        ),
        recipientJson(
          id: 'r2',
          name: 'Reem Awad',
          ref: 'TP-GZ-00290',
          people: [
            {
              'id': 'p9',
              'name': 'Reem Awad',
              'role': 'head',
              'mayCollect': true,
            },
          ],
        ),
        recipientJson(
          id: 'r3',
          name: 'Salma Nasser',
          ref: 'TP-GZ-00301',
          status: 'collected',
        ),
      ],
    );
  });
  tearDown(() => h.close());

  Future<void> show(
    WidgetTester tester,
    String recipientId, {
    String lang = 'en',
    String method = 'scan',
    String? stationId,
    Size size = const Size(360, 1000),
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final view = (await RecipientView.local(h.db, dist, recipientId))!;
    await tester.pumpWidget(
      h.app(
        FamilyScreen(
          session: h.session,
          services: h.services,
          dist: dist,
          recipient: view,
          method: method,
          tokenHash: method == 'scan' ? 'a' * 64 : null,
          stationId: stationId,
          openedAt: DateTime(2026, 12, 20, 11, 41),
        ),
        lang: lang,
      ),
    );
    await tester.pumpAndSettle();
    await ScanHarness.settleImages(tester);
  }

  FilledButton confirm(WidgetTester tester) =>
      tester.widget<FilledButton>(find.byKey(const Key('confirm')));

  testWidgets(
    'a family with a save that got no answer says so and stays open to finish it, even shown as collected',
    (tester) async {
      await openAttempt(h.db, n: 1, recipient: 'r2');
      await show(tester, 'r2', stationId: sB);
      expect(find.byKey(const Key('open-attempt')), findsOneWidget);
      expect(
        find.byKey(const Key('station-reason')),
        findsNothing,
        reason: 'the reason given then is sent again',
      );
      await tester.tap(find.byKey(const Key('identity-check')));
      await tester.pumpAndSettle();
      expect(confirm(tester).onPressed, isNotNull);

      // A new screen each time, as in the app: it reads the attempt when it opens.
      await openAttempt(h.db, n: 2, recipient: 'r3');
      await tester.pumpWidget(const SizedBox());
      await show(tester, 'r3');
      expect(find.byKey(const Key('blocked')), findsNothing);
      expect(find.byKey(const Key('open-attempt')), findsOneWidget);

      await openAttempt(h.db, n: 3, owner: 'u2');
      await tester.pumpWidget(const SizedBox());
      await show(tester, 'r1');
      expect(
        find.byKey(const Key('open-attempt')),
        findsNothing,
        reason: 'another person’s',
      );
    },
  );

  testWidgets(
    'Confirm stays disabled until the photo is opened, and says why',
    (tester) async {
      await h.db.customStatement("UPDATE distributions SET country_id = 'c2'");
      await show(tester, 'r1');
      expect(confirm(tester).onPressed, isNull);
      expect(
        find.textContaining('Open the photo and check it matches'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('family-photo')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('photo-large')), findsOneWidget);
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      expect(confirm(tester).onPressed, isNotNull);

      await tester.ensureVisible(find.byKey(const Key('confirm')));
      await tester.tap(find.byKey(const Key('confirm')));
      await tester.pumpAndSettle();
      expect(h.handovers, hasLength(1));
      final r = h.handovers.single;
      expect(r.method, 'scan');
      expect(r.recipient.id, 'r1');
      expect(r.collectedByPersonId, 'p1');
      expect(r.distributionId, dId);
      expect(r.countryId, 'c2');
      expect(r.tokenHash, 'a' * 64);
      expect(r.online, isTrue);
      expect(r.otherStationReason, isNull);
      expect(r.staffName, 'Amina R.');
    },
  );

  testWidgets('at another station Confirm needs a reason', (tester) async {
    await show(tester, 'r1', stationId: sB);
    await tester.tap(find.byKey(const Key('family-photo')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    expect(confirm(tester).onPressed, isNull);
    expect(
      find.textContaining(
        'Write why this person is collecting at this station',
      ),
      findsOneWidget,
    );
    await tester.enterText(
      find.byKey(const Key('station-reason')),
      'Their station was full',
    );
    await tester.pump();
    expect(confirm(tester).onPressed, isNotNull);
    await tester.ensureVisible(find.byKey(const Key('confirm')));
    await tester.tap(find.byKey(const Key('confirm')));
    await tester.pumpAndSettle();
    expect(h.handovers.single.otherStationReason, 'Their station was full');
    expect(h.handovers.single.stationId, sB);
  });

  testWidgets(
    'the reason stops at what the server takes, and says how much is left',
    (tester) async {
      await show(tester, 'r1', stationId: sB);
      final field = find.byKey(const Key('station-reason'));
      String text() => tester.widget<TextField>(field).controller!.text;
      await tester.enterText(field, 'Full');
      await tester.pump();
      expect(find.text('4/500'), findsOneWidget);
      // Counted as the server counts: an emoji is two, and never cut in half.
      await tester.enterText(field, '${'x' * 499}👍👍');
      await tester.pump();
      expect(text(), 'x' * 499);
      expect(find.text('499/500'), findsOneWidget);
      await tester.enterText(field, 'x' * 600);
      await tester.pump();
      expect(text(), 'x' * 500);
      expect(find.text('500/500'), findsOneWidget);
    },
  );

  testWidgets(
    'a person with no thumbnail says so, and Confirm needs the identity check instead',
    (tester) async {
      await show(tester, 'r2');
      expect(
        find.text('No photo in the download; check the record'),
        findsOneWidget,
      );
      expect(confirm(tester).onPressed, isNull);
      await tester.ensureVisible(find.byKey(const Key('identity-check')));
      await tester.tap(find.byKey(const Key('identity-check')));
      await tester.pump();
      expect(confirm(tester).onPressed, isNotNull);
    },
  );

  testWidgets('the zakat note and the family are shown', (tester) async {
    await show(tester, 'r1');
    expect(
      find.text('Zakat: hand it to Fatima Abu Hasan (head of the family)'),
      findsOneWidget,
    );
    await tester.scrollUntilVisible(find.text('Family members (3)'), 200);
    expect(find.text('Amira Saleh · Parent'), findsOneWidget);
  });

  testWidgets('a family that already collected cannot be confirmed', (
    tester,
  ) async {
    await show(tester, 'r3');
    expect(find.byKey(const Key('confirm')), findsNothing);
    expect(find.byKey(const Key('blocked')), findsOneWidget);
  });

  testWidgets('online, Not present is marked through the marks endpoint', (
    tester,
  ) async {
    await h.db.customStatement("UPDATE distributions SET country_id = 'c2'");
    h.handler = (r) async => http.Response('{}', 201);
    await show(tester, 'r1');
    await tester.ensureVisible(find.byKey(const Key('mark-absent')));
    await tester.tap(find.byKey(const Key('mark-absent')));
    await tester.pumpAndSettle();
    final post = h.requests.singleWhere(
      (r) => r.url.path == '/api/distributions/$dId/marks',
    );
    expect(jsonDecode(post.body), {'recipientId': 'r1', 'status': 'absent'});
    expect(post.headers['x-country-id'], 'c2');
    expect(find.byKey(const Key('marked')), findsOneWidget);
    expect(
      find.textContaining(
        'They can still collect until \u20662026-12-20\u2069',
      ),
      findsOneWidget,
    );
  });

  testWidgets(
    'a mark that gets no answer says so and that nothing was saved, instead of doing nothing',
    (tester) async {
      await show(tester, 'r1');
      h.offline = true; // the line drops between opening the family and pressing the button
      await tester.ensureVisible(find.byKey(const Key('mark-absent')));
      await tester.tap(find.byKey(const Key('mark-absent')));
      await tester.pumpAndSettle();
      expect(
        find.textContaining(
          'phone cannot reach the server, and marks are only recorded online',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('marked')), findsNothing);
    },
  );

  testWidgets('online, Aid denied needs a reason from the deny list', (
    tester,
  ) async {
    h.handler = (r) async => http.Response('{}', 201);
    await show(tester, 'r1');
    await tester.ensureVisible(find.byKey(const Key('mark-denied')));
    await tester.tap(find.byKey(const Key('mark-denied')));
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<FilledButton>(find.byKey(const Key('confirm-denial')))
          .onPressed,
      isNull,
    );
    await tester.tap(find.byKey(const Key('deny-reason')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ID photo does not match the person').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm-denial')));
    await tester.pumpAndSettle();
    final post = h.requests.singleWhere(
      (r) => r.url.path == '/api/distributions/$dId/marks',
    );
    expect(jsonDecode(post.body), {
      'recipientId': 'r1',
      'status': 'denied',
      'reason': 'photo_mismatch',
    });
    expect(
      find.textContaining('Reason: ID photo does not match the person'),
      findsOneWidget,
    );
  });

  testWidgets('offline, the marks say why they cannot be used', (tester) async {
    h.services.connection.report(false);
    await show(tester, 'r1');
    await tester.ensureVisible(find.byKey(const Key('mark-denied')));
    expect(
      find.text(
        'Marking needs a connection. Nothing is handed over, so you can mark this family later.',
      ),
      findsOneWidget,
    );
    expect(
      tester
          .widget<OutlinedButton>(find.byKey(const Key('mark-denied')))
          .onPressed,
      isNull,
    );
    expect(
      tester
          .widget<OutlinedButton>(find.byKey(const Key('mark-absent')))
          .onPressed,
      isNull,
    );
    expect(h.requests.where((r) => r.url.path.endsWith('/marks')), isEmpty);
  });

  testWidgets('a mark that finds no connection flips the screen to offline', (
    tester,
  ) async {
    h.offline = true;
    await show(tester, 'r1');
    await tester.ensureVisible(find.byKey(const Key('mark-absent')));
    await tester.tap(find.byKey(const Key('mark-absent')));
    await tester.pumpAndSettle();
    expect(h.services.connection.online, isFalse);
    expect(find.textContaining('Marking needs a connection'), findsOneWidget);
  });

  for (final lang in ['en', 'ar']) {
    testWidgets('family screen golden, $lang, 360 px wide', (tester) async {
      await show(tester, 'r1', lang: lang, size: const Size(360, 1180));
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/family_$lang.png'),
      );
    });

    testWidgets('family screen without a photo golden, $lang', (tester) async {
      await show(tester, 'r2', lang: lang, size: const Size(360, 760));
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/family_no_photo_$lang.png'),
      );
    });
  }
}
