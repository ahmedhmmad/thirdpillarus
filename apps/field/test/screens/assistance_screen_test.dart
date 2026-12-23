import 'dart:convert';

import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/screens/assistance_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/queue_support.dart' show signInAs;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  test(
    'assistance amounts preserve currency precision and the minor-unit cap',
    () {
      expect(validFieldAmount('12.500', 'JOD'), isTrue);
      expect(validFieldAmount('12.500', 'ILS'), isFalse);
      expect(validFieldAmount('10000000000.000', 'JOD'), isTrue);
      for (final value in ['0', '0.00', '-1', '1e2', '10000000000.001']) {
        expect(validFieldAmount(value, 'JOD'), isFalse);
      }
    },
  );

  testWidgets(
    'Arabic digits and decimal sign in amount and quantity are taken',
    (tester) async {
      final h = ScanHarness(now: DateTime(2026, 12, 20, 11));
      addTearDown(h.close);
      tester.view.physicalSize = const Size(400, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      h.offline = true;
      late DistributionInfo dist;
      late RecipientView recipient;
      await tester.runAsync(() async {
        await h.seed(
          recipients: [recipientJson(id: 'r1', name: 'Fatima')],
        );
        await h.db.customStatement(
          'update distributions set manifest_json = ?',
          ['{"assistanceProgramId":"prog"}'],
        );
        await signInAs(h.db);
        dist = (await DistributionInfo.load(h.db, dId))!;
        recipient = (await RecipientView.local(h.db, dist, 'r1'))!;
      });
      await tester.pumpWidget(
        h.app(
          AssistanceScreen(
            services: h.services,
            session: h.session,
            dist: dist,
            recipient: recipient,
            programId: 'prog',
          ),
          lang: 'ar',
        ),
      );
      await tester.pumpAndSettle();
      Future<void> choose(String label, String value) async {
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
        await tester.tap(find.text(value).last);
        await tester.pumpAndSettle();
      }

      await choose('المستفيد', 'Fatima');
      await choose('المستلم', 'Fatima');
      await choose('الفئة', 'علاج');
      await choose('الطريقة', 'عيني (بضائع)');
      await choose('مصدر التمويل', 'صدقة');
      await tester.enterText(find.widgetWithText(TextField, 'الصنف'), 'دواء');
      await tester.enterText(find.widgetWithText(TextField, 'الكمية'), '٣');
      await tester.enterText(find.widgetWithText(TextField, 'المبلغ'), '١٢٫۵٠');
      await tester.pump();
      expect(find.text('12.50'), findsOneWidget);
      await tester.tap(find.byType(FilledButton));
      for (var i = 0; i < 6; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 50)),
        );
        await tester.pump();
      }
      final queued = (await tester.runAsync(() => h.db.queueFor('u1')))!;
      final event =
          ((jsonDecode(queued.single.payloadJson) as Map)['assistance']
                  as Map)['event']
              as Map;
      expect(event['money'], {'amount': '12.50', 'currency': 'USD'});
      expect(event['quantity'], 3);
      h.services.queue.cancelRetry();
    },
  );
}
