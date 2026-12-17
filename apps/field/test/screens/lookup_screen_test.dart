import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/screens/lookup_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/scan_harness.dart';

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
        ),
        recipientJson(
          id: 'r2',
          name: 'ماجد أبو حسن',
          ref: 'TP-GZ-00419',
          stationId: sB,
        ),
        recipientJson(
          id: 'r3',
          name: 'Rania Khoury',
          ref: 'TP-GZ-00587',
          status: 'collected',
        ),
        recipientJson(
          id: 'r4',
          name: 'Salma Nasser',
          ref: 'TP-GZ-00600',
          status: 'removed',
        ),
      ],
    );
  });
  tearDown(() => h.close());

  Future<void> show(WidgetTester tester, {String lang = 'en'}) async {
    tester.view.physicalSize = const Size(360, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final dist = (await DistributionInfo.load(h.db, dId))!;
    await tester.pumpWidget(
      h.app(
        LookupScreen(
          session: h.session,
          services: h.services,
          dist: dist,
          stationId: sA,
        ),
        lang: lang,
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> search(WidgetTester tester, String q) async {
    await tester.enterText(find.byKey(const Key('lookup-field')), q);
    await tester.pumpAndSettle();
  }

  testWidgets(
    '"Abu Hasan" typed in Latin finds the Latin and the Arabic record',
    (tester) async {
      await show(tester);
      await search(tester, 'Abu Hasan');
      expect(find.byKey(const Key('lookup-row-r1')), findsOneWidget);
      expect(find.byKey(const Key('lookup-row-r2')), findsOneWidget);
      expect(find.byKey(const Key('lookup-row-r3')), findsNothing);
      // The same-script match comes first.
      expect(
        tester.getTopLeft(find.byKey(const Key('lookup-row-r1'))).dy,
        lessThan(tester.getTopLeft(find.byKey(const Key('lookup-row-r2'))).dy),
      );
    },
  );

  testWidgets('"أبو حسن" typed in Arabic finds both too, Arabic first', (
    tester,
  ) async {
    await show(tester, lang: 'ar');
    await search(tester, 'أبو حسن');
    expect(find.byKey(const Key('lookup-row-r1')), findsOneWidget);
    expect(find.byKey(const Key('lookup-row-r2')), findsOneWidget);
    expect(
      tester.getTopLeft(find.byKey(const Key('lookup-row-r2'))).dy,
      lessThan(tester.getTopLeft(find.byKey(const Key('lookup-row-r1'))).dy),
    );
  });

  testWidgets(
    'household reference and station find families, a removed one is never listed',
    (tester) async {
      await show(tester);
      await search(tester, 'tp-gz-00587');
      expect(find.byKey(const Key('lookup-row-r3')), findsOneWidget);
      expect(find.text('Collected'), findsOneWidget);
      await search(tester, 'Hall B');
      expect(find.byKey(const Key('lookup-row-r2')), findsOneWidget);
      expect(find.byKey(const Key('lookup-row-r1')), findsNothing);
      await search(tester, 'Salma');
      expect(find.byKey(const Key('lookup-none')), findsOneWidget);
      expect(find.textContaining('No family on this phone'), findsOneWidget);
    },
  );

  testWidgets(
    'a family found by search is handed over with method manual and no token',
    (tester) async {
      await show(tester);
      await search(tester, 'Fatima');
      await tester.tap(find.byKey(const Key('lookup-row-r1')));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Opened from the manual search'),
        findsOneWidget,
      );
      await ScanHarness.settleImages(tester);
      await tester.tap(find.byKey(const Key('family-photo')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('confirm')));
      await tester.tap(find.byKey(const Key('confirm')));
      await tester.pumpAndSettle();
      final r = h.handovers.single;
      expect(r.method, 'manual');
      expect(r.tokenHash, isNull);
      expect(r.recipient.id, 'r1');
      expect(r.online, isFalse);
    },
  );
}
