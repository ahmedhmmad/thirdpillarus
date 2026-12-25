import 'package:bms_field/auth/session.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/intake/intake_home_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    await loadIcons();
  });

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  setUp(() async {
    h = ScanHarness(now: start)..offline = true;
    h.services.connection.report(false);
    await signInToRegister(h.db);
    await putKit(h.db);
  });
  tearDown(() => h.close());

  /// Test names in both languages.
  IntakeForm family() {
    final form = familyForm();
    form.adults[0]
      ..nameAr = 'سامي أحمد الخطيب'
      ..nameEn = 'Sami Ahmad Al-Khatib'
      ..phone = '0591234567';
    form.adults[1]
      ..nameAr = 'هدى محمود الخطيب'
      ..nameEn = 'Huda Mahmoud Al-Khatib';
    form.children[0]
      ..nameAr = 'يوسف سامي الخطيب'
      ..nameEn = 'Yousef Sami Al-Khatib';
    return form;
  }

  Future<Session> session() async =>
      Session.fromRow((await h.db.currentSession())!);

  Future<String> draft(
    WidgetTester tester,
    IntakeForm form,
    String step,
  ) async => (await tester.runAsync(() async {
    final id = await h.services.intakeDrafts.create(
      await session(),
      (await currentKit(h.services))!,
    );
    await h.services.intakeDrafts.save(id, form, step: step);
    return id;
  }))!;

  Future<void> show(
    WidgetTester tester,
    String lang,
    double height,
    Widget Function(Session s) screen,
  ) async {
    tester.view.physicalSize = Size(360, height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final s = (await tester.runAsync(session))!;
    await tester.pumpWidget(h.app(screen(s), lang: lang));
    await real(tester);
  }

  Future<void> page(
    WidgetTester tester,
    String lang,
    double height,
    IntakeForm form,
    String step,
  ) async {
    final id = await draft(tester, form, step);
    await show(
      tester,
      lang,
      height,
      (s) => IntakeFlowScreen(services: h.services, session: s, draftId: id),
    );
  }

  Future<void> golden(String name, String lang) => expectLater(
    find.byType(MaterialApp),
    matchesGoldenFile('../goldens/intake_${name}_$lang.png'),
  );

  for (final lang in ['en', 'ar']) {
    screenTest('the list ($lang)', (tester) async {
      await tester.runAsync(() async {
        h.now = start.add(const Duration(days: 11));
        await putKit(h.db, at: h.now);
        await putDraft(h.db, n: 1, changed: start);
        await putDraft(h.db, n: 2, owner: 'u2');
      });
      await draft(tester, family(), 'address');
      await show(
        tester,
        lang,
        900,
        (s) => IntakeHomeScreen(services: h.services, session: s),
      );
      await golden('home', lang);
    });

    screenTest('the family type ($lang)', (tester) async {
      await page(tester, lang, 800, family(), 'family_type');
      await golden('family_type', lang);
    });

    screenTest('a person ($lang)', (tester) async {
      await page(tester, lang, 1350, family(), 'adult:a1');
      await golden('person', lang);
    });

    screenTest('a person with errors ($lang)', (tester) async {
      final form = family();
      form.adults[1]
        ..nameAr = ''
        ..nameEn = ''
        ..dob = '1990-2-30'
        ..idNumber = '12'
        ..phone = '99'
        ..muslim = ''
        ..hasWealth = 'yes';
      await page(tester, lang, 2560, form, 'adult:a2');
      await tapKey(tester, 'intake-next');
      await golden('person_errors', lang);
    });

    screenTest('the children ($lang)', (tester) async {
      final form = family()..chooseFamilyType('single_mother');
      await page(tester, lang, 900, form, 'children');
      await golden('children', lang);
    });
  }
}
