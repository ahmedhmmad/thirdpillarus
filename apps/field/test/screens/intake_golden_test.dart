import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:bms_field/auth/session.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/intake/intake_home_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/queue_support.dart' show uuid;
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
      ..nameArParts = nameOf('سامي أحمد الخطيب')
      ..nameEnParts = nameOf('Sami Ahmad Al-Khatib')
      ..phone = '0591234567';
    form.adults[1]
      ..nameArParts = nameOf('هدى محمود الخطيب')
      ..nameEnParts = nameOf('Huda Mahmoud Al-Khatib');
    form.children[0]
      ..nameArParts = nameOf('يوسف سامي الخطيب')
      ..nameEnParts = nameOf('Yousef Sami Al-Khatib');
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

  Future<void> opened(
    WidgetTester tester,
    String lang,
    double height,
    String id,
  ) async {
    await show(
      tester,
      lang,
      height,
      (s) => IntakeFlowScreen(services: h.services, session: s, draftId: id),
    );
    // The saved pictures decode outside the fake clock.
    await ScanHarness.settleImages(tester);
  }

  /// A drawn stand-in for a photo of a paper: no real document is in the tests.
  Future<Uint8List> paper() async {
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder)
      ..drawColor(const Color(0xFFE9EEF5), BlendMode.src);
    final ink = Paint()..color = const Color(0xFF7D8CA3);
    canvas.drawRect(const Rect.fromLTWH(16, 20, 60, 76), ink);
    for (var y = 24.0; y < 100; y += 18) {
      canvas.drawRect(Rect.fromLTWH(92, y, 90, 7), ink);
    }
    final image = await recorder.endRecording().toImage(200, 120);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    return png!.buffer.asUint8List();
  }

  /// A few strokes on the pad.
  Future<void> sketch(WidgetTester tester) async {
    final box = tester.getRect(find.byKey(const Key('signature-pad')));
    final pen = await tester.startGesture(box.topLeft + const Offset(60, 120));
    for (final step in const [
      Offset(20, -60),
      Offset(20, 70),
      Offset(25, -50),
      Offset(20, 45),
      Offset(30, -30),
      Offset(60, 10),
    ]) {
      await pen.moveBy(step);
    }
    await pen.up();
    await tester.pumpAndSettle();
  }

  Future<void> page(
    WidgetTester tester,
    String lang,
    double height,
    IntakeForm form,
    String step,
  ) async => opened(tester, lang, height, await draft(tester, form, step));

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
      await page(tester, lang, 1000, family(), 'family_type');
      await golden('family_type', lang);
    });

    screenTest('a person ($lang)', (tester) async {
      await page(tester, lang, 1980, family(), 'adult:a1');
      await golden('person', lang);
    });

    screenTest('a person with errors ($lang)', (tester) async {
      final form = family();
      form.adults[1]
        ..nameArParts = nameOf('')
        ..nameEnParts = nameOf('')
        ..dob = '1990-2-30'
        ..noId = false
        ..idNumber = '12'
        ..phone = '99'
        ..muslim = ''
        ..hasWealth = 'yes';
      await page(tester, lang, 3480, form, 'adult:a2');
      await tapKey(tester, 'intake-next');
      await golden('person_errors', lang);
    });

    screenTest('the address ($lang)', (tester) async {
      final form = family();
      form.answers
        ..remove('apartment')
        ..remove('rent');
      await page(tester, lang, 1350, form, 'address');
      await tapKey(tester, 'intake-next');
      await golden('address', lang);
    });

    screenTest('a child with a father of their own ($lang)', (tester) async {
      final form = family();
      final child = form.children.single;
      form
        ..answers['ownChildren'] = '0'
        ..answers['otherChildren'] = '1'
        ..chooseChildRelation(child.key, 'stepchild');
      child
        ..parentKey = 'a2'
        ..father.sayyid = 'no'
        ..father.status.status = 'deceased';
      await page(tester, lang, 3120, form, 'child:c1');
      await golden('child', lang);
    });

    screenTest('medical needs ($lang)', (tester) async {
      await page(tester, lang, 2060, family(), 'medical');
      await golden('medical', lang);
    });

    screenTest('aid from others ($lang)', (tester) async {
      final form = family()
        ..answers['aidReceived'] = 'yes'
        ..aid = [
          {
            'organisation': lang == 'ar' ? 'جمعية تجربة' : 'Test charity',
            'aidType': 'food',
            'frequency': 'monthly',
            'amount': '120',
            'receivedOn': '2026-11-02',
          },
        ];
      await page(tester, lang, 1300, form, 'aid');
      await golden('aid', lang);
    });

    screenTest('the children ($lang)', (tester) async {
      final form = family()..chooseFamilyType('single_mother');
      await page(tester, lang, 1200, form, 'children');
      await golden('children', lang);
    });

    screenTest('the documents ($lang)', (tester) async {
      final form = family();
      form.children.single.docs.remove('photo');
      final id = await draft(tester, form, 'documents');
      await tester.runAsync(() async {
        await h.services.intakeFiles.add(
          id,
          'a1',
          'document',
          await paper(),
          documentTypeId: uuid(900),
          question: 'idDocument',
        );
      });
      await opened(tester, lang, 1940, id);
      await golden('documents', lang);
    });

    screenTest('the wakalah text ($lang)', (tester) async {
      await tester.runAsync(() => putKit(h.db, approvedAt: null));
      await page(tester, lang, 1100, family(), 'consent');
      await golden('consent', lang);
    });

    screenTest('a signature ($lang)', (tester) async {
      await page(tester, lang, 780, family(), 'signer:a1');
      await tapKey(tester, 'sign');
      await sketch(tester);
      await golden('sign', lang);
      await tapKey(tester, 'sign-save');
      // Until the signature is saved and its page is closed, however busy the machine is.
      final save = find.byKey(const Key('sign-save'));
      for (var i = 0; i < 100 && save.evaluate().isNotEmpty; i++) {
        await real(tester, 5);
      }
      expect(save, findsNothing);
      tester.view.physicalSize = const Size(360, 2240);
      await real(tester);
      await golden('signature', lang);
    });

    screenTest('a thumbprint ($lang)', (tester) async {
      final form = family();
      form.wakalah
        ..remove('c1')
        ..['a1']!.consentMethod = 'thumbprint';
      await page(tester, lang, 1660, form, 'signer:a1');
      await golden('thumbprint', lang);
    });

    screenTest('words in front of witnesses ($lang)', (tester) async {
      final form = family()..children.first.attachedTo = '';
      form.wakalah.remove('c1');
      form.adults.first.phone = '';
      form.wakalah['a1']!
        ..scopes = ['rent', 'other']
        ..otherProject = lang == 'ar' ? 'سقيا الماء' : 'Water project'
        ..consentMethod = 'verbal_witness'
        ..witnessName = lang == 'ar' ? 'خالد سعيد' : 'Khaled Saeed';
      await page(tester, lang, 1600, form, 'signer:a1');
      await tapKey(tester, 'intake-next');
      await golden('verbal', lang);
    });

    screenTest('the last check ($lang)', (tester) async {
      final form = family()..housing = '';
      await page(tester, lang, 780, form, 'finish');
      await golden('finish', lang);
    });

    screenTest('finished without internet ($lang)', (tester) async {
      final id = await draft(tester, family(), 'finish');
      await tester.runAsync(() async {
        await h.services.intakeFiles.add(
          id,
          'a1',
          'consent_signature',
          await paper(),
        );
        await h.services.intakeDrafts.consented(
          id,
          (await currentKit(h.services))!,
        );
      });
      await opened(tester, lang, 640, id);
      await tapKey(tester, 'intake-finish');
      await real(tester, 10);
      await golden('saved', lang);
    });
  }
}
