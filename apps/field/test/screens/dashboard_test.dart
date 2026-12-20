import 'package:bms_field/screens/home_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });
  late ScanHarness h;
  setUp(() async {
    h = ScanHarness(now: DateTime(2026, 12, 20, 11));
    h.services.connection.report(true);
    h.handler = (r) async => http.Response('{"items":[]}', 200);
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

  for (final lang in ['en', 'ar']) {
    testWidgets('signed-in dashboard and tools golden in $lang', (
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
      await real(tester, 10);
      for (final id in ['home', 'tools']) {
        await tester.tap(find.byKey(Key('nav-$id')));
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(HomeScreen),
          matchesGoldenFile('../goldens/${id}_$lang.png'),
        );
      }
    });

    testWidgets('signed-in destinations support double text in $lang', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      for (final id in ['home', 'distributions', 'tools']) {
        final button = find.byKey(Key('nav-$id'));
        expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
        await tester.tap(button);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
      }
    });
  }
}
