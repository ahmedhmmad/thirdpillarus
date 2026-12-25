import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/screens/home_screen.dart';
import 'package:bms_field/screens/queue_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late List<http.Request> syncs;
  var syncStatus = 200;
  var signedOutCount = 0;
  var rekeyFails = false;

  setUp(() async {
    rekeyFails = false;
    h = ScanHarness(
      now: DateTime(2026, 12, 20, 11),
      rekey: (k) async {
        if (rekeyFails) throw StateError('disk full');
      },
    );
    h.services.connection.report(true);
    syncs = [];
    syncStatus = 200;
    signedOutCount = 0;
    h.services.signedOut.addListener(() => signedOutCount++);
    h.handler = (r) async {
      if (r.url.path == '/api/field/sync') {
        syncs.add(r);
        return syncStatus == 200
            ? syncResponse(r, null)
            : http.Response('bad gateway', syncStatus);
      }
      return http.Response('{"items":[]}', 200);
    };
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima')],
    );
  });
  tearDown(() => h.close());

  Future<void> real(WidgetTester tester, [int rounds = 5]) async {
    for (var i = 0; i < rounds; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 50)),
      );
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> show(WidgetTester tester, {String lang = 'en'}) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.runAsync(() => signInAs(h.db));
    final session = await tester.runAsync(() => h.services.db.currentSession());
    await tester.pumpWidget(
      h.app(
        DistributionsScreen(session: h.session, services: h.services),
        lang: lang,
      ),
    );
    expect(session, isNotNull);
    await real(tester);
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('home opens tools and even an empty queue in $lang', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester);
      expect(find.byKey(const Key('home-summary')), findsOneWidget);
      await tester.tap(find.byKey(const Key('nav-tools')));
      await tester.pump();
      expect(find.byKey(const Key('home-summary')), findsNothing);
      await tester.tap(find.byKey(const Key('nav-queue')));
      await real(tester, 10);
      expect(find.byType(QueueScreen), findsOneWidget);
    });
  }

  testWidgets('the chosen language survives sign-out', (tester) async {
    await show(tester);
    await tester.runAsync(() => h.services.chooseLanguage('ar'));
    await tester.tap(find.byKey(const Key('sign-out')));
    await real(tester);
    await tester.tap(find.byKey(const Key('sign-out-confirm')));
    await real(tester, 12);
    expect(signedOutCount, 1);
    // As after a restart of the app.
    h.services.language.value = null;
    await tester.runAsync(h.services.restoreLanguage);
    expect(h.services.language.value, const Locale('ar'));
  });

  Future<int> rows(WidgetTester tester, String table) async =>
      (await tester.runAsync(
        () async =>
            (await h.db
                    .customSelect('SELECT count(*) AS n FROM $table')
                    .getSingle())
                .read<int>('n'),
      ))!;

  Future<void> three(WidgetTester tester) => tester.runAsync(() async {
    for (var n = 1; n <= 3; n++) {
      await queueHandover(h.db, n: n);
    }
  });

  testWidgets(
    '3 waiting items: it asks, sends them, then signs out and deletes everything',
    (tester) async {
      await three(tester);
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      expect(find.text('Saved items are waiting to be sent'), findsOneWidget);
      expect(find.textContaining('Not sent yet: 3'), findsOneWidget);
      expect(syncs, isEmpty, reason: 'asked first');

      await tester.tap(find.byKey(const Key('sign-out-send')));
      await real(tester, 12);
      expect(syncs, hasLength(1));
      expect(
        ((jsonDecode(syncs.single.body) as Map)['items'] as List),
        hasLength(3),
      );
      expect(signedOutCount, 1);
      expect(await rows(tester, 'queue'), 0);
      expect(await rows(tester, 'session'), 0);
      expect(await rows(tester, 'distributions'), 0);
    },
  );

  testWidgets(
    'a handover saved while the question is open is not deleted: the person is asked again with it counted',
    (tester) async {
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      expect(find.text('Sign out?'), findsOneWidget);
      // Saved while the dialog is open.
      await tester.runAsync(() => queueHandover(h.db, n: 1));
      await tester.tap(find.byKey(const Key('sign-out-confirm')));
      await real(tester, 10);
      expect(signedOutCount, 0);
      expect(await rows(tester, 'queue'), 1);
      expect(await rows(tester, 'session'), 1);
      expect(find.text('Saved items are waiting to be sent'), findsOneWidget);
      expect(find.textContaining('Not sent yet: 1'), findsOneWidget);
    },
  );

  testWidgets(
    'a wipe that fails half-way still sends the screen back to re-read the session, and says so',
    (tester) async {
      rekeyFails = true;
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      await tester.tap(find.byKey(const Key('sign-out-confirm')));
      await real(tester, 10);
      expect(signedOutCount, 1);
      expect(find.textContaining('could not be finished'), findsOneWidget);
    },
  );

  testWidgets('cancel at the first question changes nothing', (tester) async {
    await three(tester);
    await show(tester);
    await tester.tap(find.byKey(const Key('sign-out')));
    await real(tester);
    await tester.tap(find.byKey(const Key('sign-out-cancel')));
    await real(tester);
    expect(syncs, isEmpty);
    expect(signedOutCount, 0);
    expect(await rows(tester, 'queue'), 3);
    expect(await rows(tester, 'session'), 1);
  });

  testWidgets('nothing waiting: one confirmation, then everything is deleted', (
    tester,
  ) async {
    await show(tester);
    await tester.tap(find.byKey(const Key('sign-out')));
    await real(tester);
    expect(find.text('Sign out?'), findsOneWidget);
    expect(find.textContaining('deletes the downloaded lists'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sign-out-confirm')));
    await real(tester, 12);
    expect(signedOutCount, 1);
    expect(await rows(tester, 'session'), 0);
    expect(await rows(tester, 'recipients'), 0);
  });

  testWidgets(
    'the send failed: nothing is deleted until the person chooses to; Stay signed in keeps it all',
    (tester) async {
      syncStatus = 502;
      await three(tester);
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      await tester.tap(find.byKey(const Key('sign-out-send')));
      await real(tester, 12);
      expect(find.text('Some items could not be sent'), findsOneWidget);
      expect(
        find.textContaining(
          'Not sent: 3 waiting, 0 not accepted by the server, 0 photo and signature files',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('deletes them for good'), findsOneWidget);

      await tester.tap(find.byKey(const Key('sign-out-keep')));
      await real(tester);
      expect(signedOutCount, 0);
      h.services.queue.cancelRetry(); // the failed send's backoff timer
      expect(await rows(tester, 'queue'), 3);
      expect(await rows(tester, 'session'), 1);
    },
  );

  testWidgets(
    'the send failed and the person chooses to delete: then, and only then, everything goes',
    (tester) async {
      syncStatus = 502;
      await three(tester);
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      await tester.tap(find.byKey(const Key('sign-out-send')));
      await real(tester, 12);
      await tester.tap(find.byKey(const Key('sign-out-discard')));
      await real(tester, 12);
      expect(signedOutCount, 1);
      expect(await rows(tester, 'queue'), 0);
      expect(await rows(tester, 'session'), 0);
    },
  );

  testWidgets(
    'a save without an answer: the question says so and how to keep it; nothing goes until they choose',
    (tester) async {
      await tester.runAsync(() => openAttempt(h.db, n: 1));
      await show(tester);
      expect(find.textContaining('(1)'), findsOneWidget, reason: 'counted');
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      expect(
        find.textContaining('Saves without an answer yet: 1'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('sign-out-keep')));
      await real(tester);
      expect(await rows(tester, 'handover_attempts'), 1);
      expect(signedOutCount, 0);
    },
  );

  testWidgets(
    'only refused items: straight to the plain question, nothing to send',
    (tester) async {
      await tester.runAsync(() async {
        final id = await queueHandover(h.db, n: 1);
        await h.db.setQueueStatus(id, QueueStatus.rejected);
      });
      await show(tester);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      expect(syncs, isEmpty);
      expect(
        find.textContaining(
          'Not sent: 0 waiting, 1 not accepted by the server',
        ),
        findsOneWidget,
      );
    },
  );

  for (final lang in ['en', 'ar']) {
    testWidgets('sign-out question golden, $lang, 360 px wide', (tester) async {
      await three(tester);
      await show(tester, lang: lang);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/sign_out_waiting_$lang.png'),
      );
    });

    testWidgets('sign-out discard choice golden, $lang, 360 px wide', (
      tester,
    ) async {
      syncStatus = 502;
      await three(tester);
      await show(tester, lang: lang);
      await tester.tap(find.byKey(const Key('sign-out')));
      await real(tester);
      await tester.tap(find.byKey(const Key('sign-out-send')));
      await real(tester, 12);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/sign_out_discard_$lang.png'),
      );
      h.services.queue.cancelRetry();
    });
  }
}
