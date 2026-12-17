import 'package:bms_field/api/errors.dart';
import 'package:bms_field/screens/device_blocked_screen.dart';
import 'package:bms_field/screens/update_required_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;

  setUp(() async {
    h = ScanHarness(now: DateTime(2026, 12, 20, 11));
    await signInAs(h.db);
    h.handler = (r) async => r.url.path == '/api/field/sync'
        ? http.Response('bad gateway', 502)
        : http.Response('{"ok":true}', 200);
  });
  tearDown(() => h.close());

  Future<void> finish(WidgetTester tester) async {
    for (var i = 0; i < 40; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 50)),
      );
      await tester.pump(const Duration(milliseconds: 50));
      if (find.byKey(const Key('blocked-wiping')).evaluate().isEmpty) break;
    }
    await tester.pumpAndSettle();
  }

  void narrow(WidgetTester tester) {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
  }

  for (final lang in ['en', 'ar']) {
    testWidgets(
      'revoked phone, two handovers could not be sent, golden, $lang',
      (tester) async {
        narrow(tester);
        await tester.runAsync(() async {
          await queueHandover(h.db, n: 1);
          await queueHandover(h.db, n: 2);
        });
        await tester.pumpWidget(
          h.app(
            DeviceBlockedScreen(
              services: h.services,
              error: const ApiError(code: 'device_revoked', status: 403),
            ),
            lang: lang,
          ),
        );
        await finish(tester);
        expect(find.byKey(const Key('blocked-lost')), findsOneWidget);
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('../goldens/device_revoked_$lang.png'),
        );
      },
    );

    testWidgets('wipe order, the server not reachable, golden, $lang', (
      tester,
    ) async {
      narrow(tester);
      h.offline = true;
      await tester.pumpWidget(
        h.app(
          DeviceBlockedScreen(
            services: h.services,
            error: const ApiError(code: 'device_wipe', status: 410),
          ),
          lang: lang,
        ),
      );
      await finish(tester);
      expect(find.byKey(const Key('blocked-unconfirmed')), findsOneWidget);
      expect(find.byKey(const Key('blocked-lost')), findsNothing);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/device_wipe_$lang.png'),
      );
    });

    testWidgets(
      'update required and the sending screen before it, golden, $lang',
      (tester) async {
        narrow(tester);
        await tester.pumpWidget(
          h.app(const UpdateRequiredScreen(minVersion: '2.0.0'), lang: lang),
        );
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('../goldens/update_required_$lang.png'),
        );
        await tester.pumpWidget(
          h.app(const SendingBeforeUpdateScreen(), lang: lang),
        );
        await tester.pump(const Duration(milliseconds: 300));
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('../goldens/update_sending_$lang.png'),
        );
      },
    );
  }
}
