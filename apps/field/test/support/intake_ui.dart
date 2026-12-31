import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Lets the database and files work (outside the fake clock) and the screen follow.
Future<void> real(WidgetTester tester, [int rounds = 6]) async {
  for (var i = 0; i < rounds; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 15)),
    );
    await tester.pump(const Duration(milliseconds: 120));
  }
}

/// Lets the work go on until [target] is on the screen, for at most ten seconds of a busy machine; the test then says that it is not.
Future<void> until(WidgetTester tester, Finder target) async {
  for (var i = 0; i < 100 && target.evaluate().isEmpty; i++) {
    await real(tester);
  }
}

/// A test that closes its screen before it ends: the queries it watches stop outside the fake clock.
void screenTest(
  String description,
  Future<void> Function(WidgetTester tester) body,
) => testWidgets(description, (tester) async {
  await body(tester);
  await tester.pumpWidget(const SizedBox());
  await real(tester);
});

/// Taps the widget with [key], wherever it is on a page that scrolls. [within]: that of the answer at this path.
Future<void> tapKey(WidgetTester tester, String key, {String? within}) async {
  final found = within == null
      ? find.byKey(Key(key))
      : find.descendant(
          of: find.byKey(Key('answer-$within')),
          matching: find.byKey(Key(key)),
        );
  final target = found.last;
  await until(tester, found);
  await tester.ensureVisible(target);
  await tester.pump();
  await tester.tap(target);
  await real(tester);
}

/// Opens the list of the answer at [path] and takes [option].
Future<void> choose(WidgetTester tester, String path, String option) async {
  final answer = find.byKey(Key('answer-$path'));
  final target = find
      .descendant(of: answer, matching: find.byType(InkWell))
      .first;
  await until(tester, answer);
  await tester.ensureVisible(target);
  await tester.pump();
  await tester.tap(target);
  await real(tester);
  await tapKey(tester, 'option-$option');
}

/// Types [text] into the answer at [path]. [wait]: until it is saved.
Future<void> enter(
  WidgetTester tester,
  String path,
  String text, {
  bool wait = true,
}) async {
  final target = find
      .descendant(
        of: find.byKey(Key('answer-$path')),
        matching: find.byType(TextField),
      )
      .first;
  await until(tester, find.byKey(Key('answer-$path')));
  await tester.ensureVisible(target);
  await tester.pump();
  await tester.enterText(target, text);
  await tester.pump();
  if (!wait) return;
  await tester.pump(const Duration(milliseconds: 600));
  await real(tester);
}

/// Types a date into its three boxes.
Future<void> enterDate(
  WidgetTester tester,
  String path,
  String year,
  String month,
  String day,
) async {
  await until(tester, find.byKey(Key('answer-$path')));
  for (final (part, text) in [('year', year), ('month', month), ('day', day)]) {
    final target = find.descendant(
      of: find.byKey(Key('answer-$path')),
      matching: find.byKey(Key('date-$part')),
    );
    await tester.ensureVisible(target);
    await tester.pump();
    await tester.enterText(target, text);
    await tester.pump();
  }
  await tester.pump(const Duration(milliseconds: 600));
  await real(tester);
}

/// Goldens draw boxes for icons unless their font is loaded.
Future<void> loadIcons() async {
  final icons = FontLoader('MaterialIcons')
    ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
  await icons.load();
}
