import 'dart:convert';

import 'package:bms_field/app.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/screens/home_screen.dart';
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/intake/intake_home_screen.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/queue_support.dart' show signInAs, uuid;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  setUp(() async {
    h = ScanHarness(now: start);
    h.offline = true;
    await signInToRegister(h.db);
  });
  tearDown(() => h.close());

  Future<Session> session() async =>
      Session.fromRow((await h.db.currentSession())!);
  Future<IntakeDraftRow> row(String id) => (h.db.select(
    h.db.intakeDrafts,
  )..where((d) => d.id.equals(id))).getSingle();

  Future<void> home(WidgetTester tester, {String lang = 'en'}) async {
    final s = (await tester.runAsync(session))!;
    await tester.pumpWidget(
      h.app(
        IntakeHomeScreen(services: h.services, session: s),
        lang: lang,
      ),
    );
    await real(tester);
  }

  Future<void> open(
    WidgetTester tester,
    String id, {
    String lang = 'en',
  }) async {
    final s = (await tester.runAsync(session))!;
    await tester.pumpWidget(
      h.app(
        IntakeFlowScreen(
          key: UniqueKey(),
          services: h.services,
          session: s,
          draftId: id,
        ),
        lang: lang,
      ),
    );
    await real(tester);
  }

  Future<String> draft(
    WidgetTester tester, {
    IntakeForm? form,
    String step = 'family_type',
  }) async => (await tester.runAsync(() async {
    await putKit(h.db);
    final id = await h.services.intakeDrafts.create(
      await session(),
      (await currentKit(h.services))!,
    );
    if (form != null) await h.services.intakeDrafts.save(id, form, step: step);
    return id;
  }))!;

  group('the home of the phone', () {
    Future<void> dashboard(WidgetTester tester, {required bool gives}) async {
      await tester.runAsync(() async {
        await signInToRegister(h.db);
        if (gives) await signInAs(h.db);
      });
      final s = (await tester.runAsync(session))!;
      await tester.pumpWidget(
        h.app(HomeScreen(session: s, services: h.services)),
      );
      await real(tester);
    }

    screenTest('has the card only for whoever may register families', (
      tester,
    ) async {
      await dashboard(tester, gives: true);
      expect(find.byKey(const Key('register-card')), findsNothing);
      expect(find.byKey(const Key('nav-distributions')), findsOneWidget);
    });

    screenTest('works for staff who only register families', (tester) async {
      await dashboard(tester, gives: false);
      expect(find.byKey(const Key('register-card')), findsOneWidget);
      expect(find.byKey(const Key('nav-distributions')), findsNothing);
      expect(find.byKey(const Key('nav-tools')), findsNothing);
      expect(find.byKey(const Key('nav-queue')), findsOneWidget);
      expect(find.textContaining('No distributions'), findsNothing);
      expect(
        h.requests.where((r) => r.url.path == '/api/field/distributions'),
        isEmpty,
      );
      await tapKey(tester, 'open-intake');
      expect(find.byType(IntakeHomeScreen), findsOneWidget);
    });

    screenTest('warns of a registration that will soon be deleted', (
      tester,
    ) async {
      await tester.runAsync(() async {
        await putKit(h.db);
        await putDraft(h.db, n: 1, changed: start);
      });
      h.now = start.add(const Duration(days: 9));
      await dashboard(tester, gives: false);
      expect(find.byKey(const Key('intake-expiring')), findsNothing);
      h.now = start.add(const Duration(days: 10));
      await tester.pumpWidget(const SizedBox());
      await dashboard(tester, gives: false);
      expect(find.byKey(const Key('intake-expiring')), findsOneWidget);
    });
  });

  group('the list', () {
    screenTest('without a form on the phone says to connect once', (
      tester,
    ) async {
      await home(tester);
      expect(
        find.textContaining('Connect to the internet once to load the form'),
        findsOneWidget,
      );
      expect(
        tester
            .widget<FilledButton>(
              find.descendant(
                of: find.byKey(const Key('intake-new')),
                matching: find.byType(FilledButton),
              ),
            )
            .onPressed,
        isNull,
      );
    });

    screenTest('where new registrations are off says who turns them on', (
      tester,
    ) async {
      await tester.runAsync(
        () => putKit(h.db, forms: {'staffIntakeOpen': false}),
      );
      await home(tester);
      expect(find.byKey(const Key('intake-off')), findsOneWidget);
      expect(find.textContaining('Ask a System Admin'), findsOneWidget);
      await tapKey(tester, 'intake-new');
      expect(find.text('STEP 1 OF 10'), findsNothing);
    });

    screenTest('with a form over 72 hours old says so, and keeps drafts open', (
      tester,
    ) async {
      final id = await draft(tester, form: familyForm(), step: 'address');
      h.now = start.add(const Duration(hours: 73));
      await home(tester);
      expect(find.textContaining('more than 72 hours old'), findsOneWidget);
      await tapKey(tester, 'open-$id');
      expect(find.text('Address and housing'), findsOneWidget);
    });

    screenTest('says why the server gives no form', (tester) async {
      h
        ..offline = false
        ..handler = (_) async => http.Response(
          jsonEncode({
            'error': 'permission_denied',
            'params': {
              'missingPermission': 'intake',
              'needsRole': 'case_worker',
            },
          }),
          403,
        );
      await home(tester);
      expect(find.byKey(const Key('kit-notice')), findsOneWidget);
      expect(find.textContaining('intake'), findsNothing);
      expect(find.textContaining('Register families'), findsOneWidget);
    });

    screenTest('names each unfinished registration, its step and its date', (
      tester,
    ) async {
      await tester.runAsync(() async {
        await putKit(h.db);
        await putDraft(h.db, n: 1, changed: DateTime.utc(2026, 12, 18, 9));
        await putDraft(h.db, n: 2, changed: DateTime.utc(2026, 12, 19, 9));
        await (h.db.update(
          h.db.intakeDrafts,
        )..where((d) => d.id.equals(uuid(2)))).write(
          const IntakeDraftsCompanion(label: Value(''), step: Value('address')),
        );
      });
      await home(tester);
      expect(find.text(secrets.first), findsOneWidget);
      expect(find.text('No name yet'), findsOneWidget);
      expect(
        find.text('Stopped at: Consent and wakalah (required)'),
        findsOneWidget,
      );
      expect(find.text('Stopped at: Address and housing'), findsOneWidget);
      expect(find.textContaining('2026-12-18'), findsOneWidget);
      expect(find.textContaining('2026-12-19'), findsOneWidget);
    });

    screenTest('on day 10 says when the phone deletes it', (tester) async {
      await tester.runAsync(() async {
        h.now = start.add(const Duration(days: 10));
        await putKit(h.db, at: h.now);
        await putDraft(h.db, n: 1, changed: start);
      });
      await home(tester);
      expect(find.byKey(Key('expires-${uuid(1)}')), findsOneWidget);
      expect(find.textContaining('2027-01-03'), findsOneWidget);
    });

    screenTest("counts another person's drafts and shows nothing of them", (
      tester,
    ) async {
      await tester.runAsync(() async {
        await putKit(h.db);
        await putDraft(h.db, n: 1, owner: 'u2');
        await putDraft(h.db, n: 2, owner: 'u2');
      });
      await home(tester);
      expect(
        find.textContaining(
          '2 unfinished registrations by \u2068Amina R.\u2069',
        ),
        findsOneWidget,
      );
      expect(find.text(secrets.first), findsNothing);
      expect(find.text('Open'), findsNothing);
    });

    screenTest('deletes one only after asking', (tester) async {
      final id = await draft(tester, form: familyForm());
      await home(tester);
      await tapKey(tester, 'delete-$id');
      await tapKey(tester, 'ask-no');
      expect(await tester.runAsync(() => row(id)), isNotNull);
      await tapKey(tester, 'delete-$id');
      await tapKey(tester, 'ask-yes');
      expect(
        await tester.runAsync(() => h.db.select(h.db.intakeDrafts).get()),
        isEmpty,
      );
      expect(find.text('No unfinished registrations.'), findsOneWidget);
    });
  });

  group('the pages', () {
    screenTest('a new registration goes from the family type to the people', (
      tester,
    ) async {
      await tester.runAsync(() => putKit(h.db));
      await home(tester);
      await tapKey(tester, 'intake-new');
      expect(find.text('STEP 1 OF 10'), findsOneWidget);
      await tapKey(tester, 'intake-next');
      expect(find.byKey(const Key('error-familyType')), findsOneWidget);
      await tapKey(tester, 'type-two_parents');
      expect(find.byKey(const Key('error-familyType')), findsNothing);
      await enter(tester, 'answers.family.adultsInHome', '2');
      await tapKey(tester, 'intake-next');
      expect(
        find.byKey(const Key('error-answers.family.adultsInHome')),
        findsNothing,
      );
      expect(
        find.byKey(const Key('error-answers.family.otherFamilies')),
        findsOneWidget,
      );
      await enter(tester, 'answers.family.otherFamilies', '٠');
      await tapKey(tester, 'intake-next');
      expect(find.text('STEP 2 OF 10'), findsOneWidget);
      expect(find.text('Main applicant'), findsOneWidget);
    });

    screenTest('Next goes to the first problem; Back is always allowed', (
      tester,
    ) async {
      final form = familyForm();
      form.adults.first
        ..nameArParts['first'] = ''
        ..dob = ''
        ..muslim = '';
      final id = await draft(tester, form: form, step: 'adult:a1');
      await open(tester, id);
      await tapKey(tester, 'intake-next');
      const at = 'units.0.members.0';
      expect(
        find.byKey(const Key('error-$at.nameArParts.first')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('error-$at.dob')), findsOneWidget);
      expect(find.byKey(const Key('error-$at.muslim')), findsOneWidget);
      expect(find.byKey(const Key('error-$at.sayyid')), findsNothing);
      final name = tester.widget<EditableText>(
        find
            .descendant(
              of: find.byKey(const Key('answer-$at.nameArParts.first')),
              matching: find.byType(EditableText),
            )
            .first,
      );
      expect(name.focusNode.hasFocus, isTrue, reason: 'the topmost one');

      await enter(tester, '$at.nameArParts.first', 'سامي');
      expect(
        find.byKey(const Key('error-$at.nameArParts.first')),
        findsNothing,
      );
      await tapKey(tester, 'intake-back');
      expect(find.text('Which describes this family?'), findsOneWidget);
    });

    screenTest('an ID number is needed, or the reason there is none', (
      tester,
    ) async {
      final form = familyForm()..adults.first.idNumber = '';
      final id = await draft(tester, form: form, step: 'adult:a1');
      await open(tester, id);
      const at = 'units.0.members.0.idNumber';
      await tapKey(tester, 'intake-next');
      expect(find.byKey(const Key('error-$at')), findsOneWidget);
      expect(
        find.textContaining('Enter the ID or passport number'),
        findsOneWidget,
      );
      await tapKey(tester, 'no-id');
      await tapKey(tester, 'intake-next');
      expect(find.byKey(const Key('error-$at')), findsOneWidget);
      await tester.tap(
        find
            .descendant(
              of: find.byKey(const Key('answer-$at')),
              matching: find.byType(InkWell),
            )
            .first,
      );
      await tester.pumpAndSettle();
      await tapKey(tester, 'option-lost');
      await tapKey(tester, 'intake-next');
      expect(find.text('Main applicant'), findsNothing);
    });

    screenTest("somebody else's empty page does not hide a problem here", (
      tester,
    ) async {
      final form = familyForm();
      form.adults.last.dob = '';
      form.adults.first.phone = '12';
      final id = await draft(tester, form: form, step: 'adult:a1');
      await open(tester, id);
      await tapKey(tester, 'intake-next');
      expect(
        find.byKey(const Key('error-units.0.members.0.phone')),
        findsOneWidget,
      );
      expect(find.text('Main applicant'), findsOneWidget);
    });

    screenTest(
      'a value typed just before the app is closed is there again, at the same step',
      (tester) async {
        final id = await draft(tester, form: familyForm(), step: 'adult:a2');
        await open(tester, id);
        await enter(
          tester,
          'units.0.members.1.nameEnParts.first',
          'Half a na',
          wait: false,
        );
        await tester.pumpWidget(const SizedBox());
        await real(tester);
        await open(tester, id);
        expect(find.text('Half a na'), findsOneWidget);
        expect(find.text('Adult 2'), findsOneWidget);
      },
    );

    screenTest('Arabic digits are taken and kept as Latin ones', (
      tester,
    ) async {
      final id = await draft(tester, form: familyForm(), step: 'adult:a1');
      await open(tester, id, lang: 'ar');
      await enter(tester, 'units.0.members.0.phone', '٠٥٩١٢٣٤٥٦٧');
      final saved = await tester.runAsync(() => row(id));
      expect(saved!.answersJson, contains('0591234567'));
    });

    screenTest('the ID number is never learned by the keyboard', (
      tester,
    ) async {
      final id = await draft(tester, form: familyForm(), step: 'adult:a1');
      await open(tester, id);
      final field = tester.widget<TextField>(
        find.descendant(
          of: find.byKey(const Key('answer-units.0.members.0.idNumber')),
          matching: find.byType(TextField),
        ),
      );
      expect(field.enableSuggestions, isFalse);
      expect(field.autocorrect, isFalse);
      expect(field.enableIMEPersonalizedLearning, isFalse);
      expect(field.textDirection, TextDirection.ltr);
    });

    screenTest('labels and stars are those the draft was started with', (
      tester,
    ) async {
      final id = await draft(tester, form: familyForm(), step: 'address');
      await tester.runAsync(
        () => (h.db.update(h.db.intakeDrafts)..where((d) => d.id.equals(id)))
            .write(
              IntakeDraftsCompanion(
                formJson: Value(
                  jsonEncode({
                    'version': 2,
                    'questions': {
                      'area': {'labelEn': 'Camp block', 'required': false},
                      'housing': {'labelEn': 'Home now', 'required': true},
                    },
                  }),
                ),
              ),
            ),
      );
      await open(tester, id);
      expect(find.text('Camp block'), findsOneWidget);
      expect(find.text('Area'), findsNothing);
      expect(find.text('Home now *'), findsOneWidget);
    });

    screenTest('a family type that leaves people out asks first', (
      tester,
    ) async {
      final id = await draft(tester, form: familyForm());
      await open(tester, id);
      await tapKey(tester, 'type-elderly');
      expect(find.text('Change the family type?'), findsOneWidget);
      await tapKey(tester, 'ask-no');
      await tapKey(tester, 'type-elderly');
      await tapKey(tester, 'ask-yes');
      final form = IntakeForm.fromJson(
        jsonDecode((await tester.runAsync(() => row(id)))!.answersJson)
            as Map<String, dynamic>,
      );
      expect(form.people, hasLength(1));
    });

    screenTest('children are added one page at a time and can be taken off', (
      tester,
    ) async {
      final form = familyForm()..children = [];
      final id = await draft(tester, form: form, step: 'children');
      await open(tester, id);
      await tapKey(tester, 'intake-next');
      expect(find.text('Add at least one child'), findsOneWidget);
      await tapKey(tester, 'add-child');
      expect(find.text('Dependent 1'), findsOneWidget);
      await tapKey(tester, 'remove-person');
      await tapKey(tester, 'ask-yes');
      expect(find.textContaining('No dependents added'), findsOneWidget);
    });

    screenTest("a mother alone answers for the children's father", (
      tester,
    ) async {
      final form = familyForm()..chooseFamilyType('single_mother');
      final id = await draft(tester, form: form, step: 'children');
      await open(tester, id);
      await tapKey(tester, 'intake-next');
      expect(find.byKey(const Key('error-fatherSayyid')), findsOneWidget);
      expect(find.text('Children living with you'), findsWidgets);
    });

    screenTest('what is missing is named, answer by answer', (tester) async {
      final form = familyForm()..area = '';
      form.answers
        ..remove('rent')
        ..remove('apartment');
      final id = await draft(tester, form: form, step: 'address');
      await open(tester, id);
      await tapKey(tester, 'intake-next');
      final banner = find.byKey(const Key('page-fields'));
      expect(banner, findsOneWidget);
      for (final name in [
        'Area',
        'Apartment / unit number',
        'Monthly rent (local currency)',
      ]) {
        expect(
          find.descendant(of: banner, matching: find.textContaining(name)),
          findsWidgets,
          reason: name,
        );
      }
      // A question that does not apply any more is not missing.
      await choose(tester, 'housing', 'homeless');
      expect(
        find.descendant(of: banner, matching: find.textContaining('rent')),
        findsNothing,
      );
      expect(
        find.byKey(const Key('answer-answers.family.homelessSince')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('answer-answers.family.rent')), findsNothing);
    });

    screenTest('a stepchild: whose child, and the own father, once for two', (
      tester,
    ) async {
      final form = familyForm();
      form.children.add(
        IntakePerson.fromJson({
          ...form.children.first.toJson(),
          'key': 'c2',
        }, 'c'),
      );
      form.answers['ownChildren'] = '0';
      form.answers['otherChildren'] = '2';
      final id = await draft(tester, form: form, step: 'child:c1');
      await open(tester, id);
      expect(find.byKey(const Key('own-father')), findsNothing);
      await choose(tester, 'units.0.members.2.relationToHead', 'stepchild');
      await choose(tester, 'children.0.parentKey', 'a2');
      expect(find.byKey(const Key('own-father')), findsOneWidget);
      await tapKey(tester, 'intake-next');
      expect(
        find.byKey(const Key('error-children.0.father.sayyid')),
        findsOneWidget,
      );
      await tapKey(tester, 'pill-no', within: 'children.0.father.sayyid');
      await choose(tester, 'children.0.father.status', 'deceased');
      expect(
        find.byKey(const Key('answer-answers.people.c1.ownFatherDeathDate')),
        findsOneWidget,
      );
      await enter(tester, 'answers.people.c1.ownFatherName', 'Father Test');
      await tapKey(tester, 'intake-back');

      await tapKey(tester, 'child-c2');
      await choose(tester, 'units.0.members.3.relationToHead', 'stepchild');
      await choose(tester, 'children.1.parentKey', 'a2');
      await choose(tester, 'children.1.sameFatherAs', 'c1');
      expect(
        find.byKey(const Key('answer-children.1.father.sayyid')),
        findsNothing,
      );
      final saved = IntakeForm.fromJson(
        jsonDecode((await tester.runAsync(() => row(id)))!.answersJson)
            as Map<String, dynamic>,
      );
      expect(saved.children.last.father.sameAs, 'c1');
    });

    screenTest('aid from others is asked with all of its answers', (
      tester,
    ) async {
      final form = familyForm()..answers.remove('aidReceived');
      final id = await draft(tester, form: form, step: 'aid');
      await open(tester, id);
      expect(find.byKey(const Key('add-aid')), findsNothing);
      await tapKey(tester, 'intake-next');
      expect(
        find.byKey(const Key('error-answers.family.aidReceived')),
        findsOneWidget,
      );
      await tapKey(tester, 'pill-yes');
      await tapKey(tester, 'intake-next');
      for (final q in [
        'organisation',
        'aidType',
        'frequency',
        'amount',
        'receivedOn',
      ]) {
        expect(
          find.byKey(Key('error-answers.aid.0.$q')),
          findsOneWidget,
          reason: q,
        );
      }
      await tapKey(tester, 'pill-no', within: 'answers.family.aidReceived');
      await tapKey(tester, 'intake-next');
      expect(find.text('STEP 7 OF 10'), findsOneWidget);
    });

    screenTest('fits a narrow phone with letters twice the size', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(() {
        tester.view.reset();
        tester.platformDispatcher.clearAllTestValues();
      });
      final form = familyForm()..chooseFamilyType('nonkin');
      for (final lang in ['en', 'ar']) {
        for (final step in [
          'family_type',
          'adult:a1',
          'adult:a2',
          'address',
          'children',
          'child:c1',
        ]) {
          final id = await draft(tester, form: form, step: step);
          await open(tester, id, lang: lang);
          expect(tester.takeException(), isNull, reason: '$lang $step');
        }
        await home(tester, lang: lang);
        expect(tester.takeException(), isNull, reason: '$lang home');
        // A database that a closed screen still reads from cannot be written outside the fake clock.
        await tester.pumpWidget(const SizedBox());
        await real(tester);
      }
    });
  });

  group('the app lock', () {
    screenTest('returns to the list with nothing lost', (tester) async {
      final id = await draft(tester, form: familyForm(), step: 'address');
      await tester.runAsync(() => h.services.lock.unlock(reason: 'x'));
      await tester.pumpWidget(BmsFieldApp(services: h.services));
      await real(tester, 10);
      await tapKey(tester, 'open-intake');
      await tapKey(tester, 'open-$id');
      await enter(tester, 'address.area', 'Block 9', wait: false);
      h.services.lock.lock();
      await real(tester, 10);
      expect(find.byType(IntakeFlowScreen), findsNothing);
      await tester.runAsync(() => h.services.lock.unlock(reason: 'x'));
      await real(tester, 10);
      expect(find.byType(IntakeHomeScreen), findsOneWidget);
      expect(find.byType(IntakeFlowScreen), findsNothing);
      await tapKey(tester, 'open-$id');
      expect(find.text('Block 9'), findsOneWidget);
      // Left by the person themselves, it does not come back.
      await tapKey(tester, 'intake-close');
      await tapKey(tester, 'intake-close');
      expect(h.services.registeringFor, isNull);
      await tester.pumpWidget(const SizedBox());
      h.services.stopSync();
      await real(tester);
    });
  });
}
