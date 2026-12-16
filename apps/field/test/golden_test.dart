import 'package:bms_field/app.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Proves the golden setup: real fonts load and the comparator works. Screens (later tasks) follow
/// this pattern, in en LTR and ar RTL at 360 px wide.
void main() {
  for (final lang in ['en', 'ar']) {
    testWidgets('themed text, $lang, 360 px wide', (tester) async {
      tester.view.physicalSize = const Size(360, 120);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(BmsFieldApp(locale: Locale(lang)));
      await tester.pumpAndSettle();

      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/loading_$lang.png'),
      );
    });
  }
}
