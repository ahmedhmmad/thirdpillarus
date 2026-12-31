import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/photo.dart';
import 'package:bms_field/intake/draft_store.dart';
import 'package:bms_field/intake/flow.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/intake/steps/sign_screen.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/queue_support.dart' show json, syncResponse, uuid;
import '../support/scan_harness.dart';

/// Gives [kit], and [answer]s each registration (accepted by default).
Future<http.Response> Function(http.Request r) server({
  Map<String, Object?>? kit,
  Map<String, Object?> Function(String id)? answer,
}) =>
    (r) async => switch (r.url.path) {
      '/api/field/intake/kit' => http.Response(
        jsonEncode(kit ?? kitJson()),
        200,
        headers: json,
      ),
      '/api/field/sync' => syncResponse(r, answer),
      _ => http.Response('{}', 200, headers: json),
    };

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  late DraftStore drafts;
  setUp(() async {
    h = ScanHarness(now: start)..offline = true;
    h.services.connection.report(false);
    drafts = h.services.intakeDrafts;
    await signInToRegister(h.db);
    await putKit(h.db);
  });
  tearDown(() => h.close());

  Future<Session> session() async =>
      Session.fromRow((await h.db.currentSession())!);
  Future<IntakeDraft> saved(WidgetTester tester, String id) async {
    // What the screen is still saving goes first: it cannot go on while this waits.
    await real(tester, 10);
    return (await tester.runAsync(() => drafts.open(id, 'u1')))!;
  }

  Future<void> open(
    WidgetTester tester,
    String id, {
    IntakeRefusal? refusal,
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
          refusal: refusal,
        ),
        lang: lang,
      ),
    );
    await real(tester, 10);
  }

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await real(tester);
  }

  /// A registration that could be finished, opened at [step].
  Future<String> ready(
    WidgetTester tester,
    String step, {
    void Function(IntakeForm f)? change,
  }) async => (await tester.runAsync(() async {
    final id = await readyDraft(h.services);
    final form = (await drafts.open(id, 'u1'))!.form;
    change?.call(form);
    await drafts.save(id, form, step: step);
    return id;
  }))!;

  Future<void> notice(WidgetTester tester, String part) async {
    await until(tester, find.textContaining(part));
    expect(find.textContaining(part), findsWidgets);
    await tapKey(tester, 'notice-ok');
  }

  group('medical', () {
    screenTest('is asked of staff with the medical permission', (tester) async {
      final id = await ready(tester, 'medical');
      await open(tester, id);
      expect(find.text('Medical needs'), findsOneWidget);
      expect(find.text('STEP 5 OF 10'), findsOneWidget);
    });

    screenTest('without it only whether somebody needs support is asked', (
      tester,
    ) async {
      await tester.runAsync(() => putKit(h.db, medical: false));
      final id = await ready(tester, 'child:c1');
      await open(tester, id);
      await notice(tester, 'medical answers of this registration were deleted');
      expect(find.text('STEP 4 OF 10'), findsOneWidget);
      await tapKey(tester, 'intake-next');
      expect(find.byKey(const Key('medical-not-asked')), findsOneWidget);
      expect(find.byKey(const Key('needs-c1')), findsNothing);
      await tapKey(tester, 'pill-no');
      expect(find.byKey(const Key('medical-not-asked')), findsNothing);
      await tapKey(tester, 'intake-next');
      expect(find.text('STEP 6 OF 10'), findsOneWidget);
      final form = (await saved(tester, id)).form;
      expect(form.medical, isEmpty);
      expect(form.answers['medicalNeed'], 'no');
    });

    screenTest('answers not saved yet are not deleted without a word', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'medical',
        change: (f) => f.medical.clear(),
      );
      await open(tester, id);
      final box = find.byKey(const Key('needs-a1'));
      await tester.ensureVisible(box);
      await tester.pump();
      await tester.tap(box);
      await tester.runAsync(() async {
        await putKit(h.db, medical: false);
        h.services.intakeKits.revision.value++;
      });
      await real(tester, 10);
      await notice(tester, 'medical answers of this registration were deleted');
    });
  });

  group('documents', () {
    test('of a person taken off the form are gone from the open one', () async {
      final id = await readyDraft(h.services);
      final flow = (await IntakeFlow.open(h.services, await session(), id))!;
      addTearDown(flow.dispose);
      expect(flow.files.map((f) => f.personKey), contains('a2'));
      flow.edit((f) => f.chooseFamilyType('elderly'));
      await flow.flush();
      expect(flow.files.map((f) => f.personKey), isNot(contains('a2')));
    });

    // Its answer is taken back first: the child of the test family has none now.
    void noPaper(IntakeForm f) =>
        f.children.single.docs.remove('birthCertificate');

    screenTest('a photo is kept for the person and the question', (
      tester,
    ) async {
      final id = await ready(tester, 'documents', change: noPaper);
      h.photoCamera.next = tinyPng;
      await open(tester, id);
      await tapKey(tester, 'photo-c1-birthCertificate');
      final draft = await saved(tester, id);
      final file = draft.files.where((f) => f.personKey == 'c1').single;
      expect(
        (file.documentTypeId, file.question),
        (uuid(902), 'birthCertificate'),
      );
      expect(
        draft.form.children.single.docs['birthCertificate']!.state,
        'file',
      );
      expect(find.text('Photo saved'), findsNWidgets(2));
      // One is enough, and there is nothing left to explain.
      for (final key in ['photo', 'missing']) {
        expect(find.byKey(Key('$key-c1-birthCertificate')), findsNothing);
      }
      await tester.runAsync(() => h.services.intakeFiles.remove(file.id));
      await real(tester);
      expect(
        find.byKey(const Key('photo-c1-birthCertificate')),
        findsOneWidget,
        reason: 'without the photo it is asked again',
      );
      await tapKey(tester, 'intake-next');
      expect(
        find.byKey(const Key('error-documents.c1.birthCertificate')),
        findsOneWidget,
      );
    });

    screenTest('of the damage and of other papers there may be several', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'documents',
        change: (f) => f.housing = 'damaged',
      );
      await open(tester, id);
      for (final (i, q) in [
        'damagePhotos',
        'damagePhotos',
        'otherDocuments',
        'otherDocuments',
      ].indexed) {
        h.photoCamera.next = Uint8List.fromList([...tinyPng, i]);
        await tapKey(tester, 'photo-a1-$q');
      }
      final files = (await saved(tester, id)).files;
      expect(
        [
          for (final f in files)
            if (f.personKey == 'a1' && !f.isConsent)
              (f.question, f.documentTypeId),
        ],
        [
          for (final q in ['damagePhotos', 'otherDocuments']) ...[
            (q, uuid(904)),
            (q, uuid(904)),
          ],
        ],
      );
    });

    screenTest('only an ID document can be one the person never had', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'documents',
        change: (f) => f.adults.first.docs.clear(),
      );
      await open(tester, id);
      await tapKey(tester, 'missing-a1-photo');
      expect(find.byKey(const Key('option-lost')), findsOneWidget);
      expect(find.byKey(const Key('option-never_had')), findsNothing);
      await tapKey(tester, 'option-lost');
      await tapKey(tester, 'missing-a1-idDocument');
      await tapKey(tester, 'option-never_had');
      expect(
        (await saved(
          tester,
          id,
        )).form.adults.first.docs.map((q, d) => MapEntry(q, d.reason)),
        {'photo': 'lost', 'idDocument': 'never_had'},
      );
    });

    screenTest('with an old form of the phone only the reason can be given', (
      tester,
    ) async {
      await tester.runAsync(() => putKit(h.db, fields: false));
      final id = await ready(tester, 'documents', change: noPaper);
      await open(tester, id);
      expect(find.byKey(const Key('photo-c1-birthCertificate')), findsNothing);
      expect(
        find.byKey(const Key('missing-c1-birthCertificate')),
        findsOneWidget,
      );
    });

    screenTest('one photo that cannot be shrunk is refused in words', (
      tester,
    ) async {
      final id = await ready(tester, 'documents', change: noPaper);
      h.photoCamera.next = tinyPng;
      await open(tester, id);
      for (final (failure, text) in [
        (const ReceiptPhotoTooLarge(), 'larger than 2 MB'),
        (const FormatException(), 'could not be taken or prepared'),
      ]) {
        h.resizer.failure = failure;
        await tapKey(tester, 'photo-c1-birthCertificate');
        await notice(tester, text);
      }
      expect((await saved(tester, id)).files, hasLength(3));
    });

    screenTest('a paper that is not here is marked with the reason', (
      tester,
    ) async {
      final id = await ready(tester, 'documents', change: noPaper);
      await open(tester, id);
      await tapKey(tester, 'missing-c1-birthCertificate');
      await tapKey(tester, 'option-lost');
      expect(find.text('Missing: Lost or destroyed'), findsOneWidget);
      await real(tester);
      final docs = (await saved(tester, id)).form.children.single.docs;
      final paper = docs['birthCertificate']!;
      expect((paper.state, paper.reason), ('missing', 'lost'));
    });

    screenTest(
      'a photo from before Android closed the app is with its person, and in no other draft',
      (tester) async {
        final other = await ready(tester, 'documents');
        final id = await ready(tester, 'documents', change: noPaper);
        // The app ends while the camera is open: nothing after the call runs.
        h.photoCamera.failure = null;
        final never = Completer<Uint8List?>();
        h.photoCamera.waiting = never;
        await open(tester, id);
        await tapKey(tester, 'photo-c1-birthCertificate');
        await close(tester);

        h.photoCamera
          ..waiting = null
          ..lost = tinyPng;
        await tester.runAsync(h.services.intakeCamera.recover);
        final files = (await saved(tester, id)).files;
        expect(files, hasLength(4));
        expect(
          (
            files.last.personKey,
            files.last.documentTypeId,
            files.last.question,
          ),
          ('c1', uuid(902), 'birthCertificate'),
        );
        expect((await saved(tester, other)).files, hasLength(3));
        await open(tester, id);
        expect(find.text('Photo saved'), findsNWidgets(2));
      },
    );
  });

  group('consent', () {
    screenTest('says that the wording is a draft while nobody approved it', (
      tester,
    ) async {
      final id = await ready(tester, 'consent');
      await open(tester, id);
      expect(find.byKey(const Key('wakalah-draft')), findsNothing);
      await close(tester);
      await tester.runAsync(() => putKit(h.db, approvedAt: null));
      await open(tester, id);
      expect(find.byKey(const Key('wakalah-draft')), findsOneWidget);
      expect(find.textContaining('v1.0'), findsWidgets);
    });

    screenTest('the text can be read in the other language', (tester) async {
      final id = await ready(tester, 'consent');
      await open(tester, id);
      expect(find.text('statement en'), findsOneWidget);
      await tapKey(tester, 'other-language');
      expect(find.text('statement ar'), findsOneWidget);
      expect(find.text('notice ar'), findsOneWidget);
    });

    screenTest('a signer sees the children they sign for', (tester) async {
      final id = await ready(tester, 'signer:a1');
      await open(tester, id);
      expect(find.byKey(const Key('signs-for')), findsOneWidget);
      expect(find.byKey(const Key('consent-c1')), findsOneWidget);
      expect(find.byKey(const Key('consent-a2')), findsNothing);
      expect(find.text('Signature saved'), findsOneWidget);
    });

    screenTest('a signature is given on its own page', (tester) async {
      final id = await ready(tester, 'signer:a1');
      await tester.runAsync(() => drafts.clearConsent(id));
      await open(tester, id);
      expect(find.byKey(const Key('not-signed')), findsOneWidget);
      await tapKey(tester, 'sign');
      expect(find.byType(SignScreen), findsOneWidget);
      expect(find.textContaining('Rent and housing'), findsNWidgets(2));
      await tester.drag(
        find.byKey(const Key('signature-pad')),
        const Offset(80, 30),
      );
      await tester.pump();
      await tapKey(tester, 'sign-save');
      await until(tester, find.byKey(const Key('signed')));
      expect(find.byType(SignScreen), findsNothing);
      expect(find.byKey(const Key('signed')), findsOneWidget);
      final draft = await saved(tester, id);
      expect(
        draft.files.where((f) => f.isConsent).map((f) => (f.personKey, f.kind)),
        [('a1', 'consent_signature'), ('a1', 'consent_strokes')],
      );
      expect(draft.signedAt, isNotNull);
      expect(draft.consentVersions!['wakalah'], 'v1.0');
    });

    screenTest('other scopes delete the signature and say so', (tester) async {
      final id = await ready(tester, 'signer:a1');
      await open(tester, id);
      await tapKey(tester, 'scope-c1-school');
      await notice(tester, 'their signature or thumbprint was deleted');
      expect(find.byKey(const Key('not-signed')), findsOneWidget);
      final draft = await saved(tester, id);
      expect(draft.files.where((f) => f.isConsent), isEmpty);
      expect(draft.files, hasLength(1), reason: 'the portrait stays');
    });

    for (final (what, step, change) in [
      (
        'a birth date',
        'child:c1',
        (WidgetTester tester) =>
            enterDate(tester, 'units.0.members.2.dob', '2006', '5', '1'),
      ),
      (
        'a marital status',
        'child:c1',
        (WidgetTester tester) async {
          // 16 years old and married: a family unit of their own, but still a minor who signs as its head.
          await enterDate(tester, 'units.0.members.2.dob', '2010', '5', '1');
          await tapKey(tester, 'answer-units.0.members.2.maritalStatus');
          await tapKey(tester, 'option-married');
        },
      ),
    ]) {
      screenTest(
        '$what that moves a child to another signer deletes the signature',
        (tester) async {
          final id = await ready(tester, step);
          await open(tester, id);
          await change(tester);
          await tapKey(tester, 'intake-back');
          await notice(tester, 'their signature or thumbprint was deleted');
          final draft = await saved(tester, id);
          expect(draft.files.where((f) => f.isConsent), isEmpty);
        },
      );
    }

    screenTest('an own-unit answer that moves a child does too', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'adult:a3',
        change: (f) {
          f.adults.add(
            IntakePerson.fromJson({
              ...f.adults[1].toJson(),
              'key': 'a3',
              'relation': 'brother',
              'gender': 'male',
              'maritalStatus': 'single',
            }, 'a'),
          );
          f.children.first.attachedTo = 'a3';
        },
      );
      await open(tester, id);
      await tapKey(tester, 'own-unit');
      await tapKey(tester, 'intake-back');
      await notice(tester, 'their signature or thumbprint was deleted');
      expect(
        (await saved(tester, id)).files.where((f) => f.isConsent),
        isEmpty,
      );
    });

    screenTest('an end date in the past is refused', (tester) async {
      final id = await ready(tester, 'signer:a1');
      await open(tester, id);
      await enterDate(
        tester,
        'consent.perPerson.0.wakalah.validUntil',
        '2026',
        '12',
        '19',
      );
      await tapKey(tester, 'intake-next');
      expect(find.text('The end date is in the past'), findsOneWidget);
      expect(find.textContaining('Consent of'), findsOneWidget);
    });

    screenTest('with a form over 72 hours old it is refused, and all is kept', (
      tester,
    ) async {
      final id = await ready(tester, 'signer:a1');
      h.now = start.add(const Duration(hours: 73));
      await open(tester, id);
      expect(find.byKey(const Key('consent-kit-old')), findsOneWidget);
      final before = (await saved(tester, id)).form.toJson();
      await tapKey(tester, 'scope-a1-school');
      await notice(tester, 'more than 72 hours old');
      await tapKey(tester, 'sign');
      await tester.drag(
        find.byKey(const Key('signature-pad')),
        const Offset(80, 30),
      );
      await tester.pump();
      await tapKey(tester, 'sign-save');
      await real(tester, 10);
      await notice(tester, 'more than 72 hours old');
      final after = await saved(tester, id);
      expect(after.form.toJson(), before);
      expect(after.files, hasLength(3));
      expect(after.signedAt!.toUtc(), start);
    });

    screenTest('a text approved before the signature: everybody signs again', (
      tester,
    ) async {
      final id = await ready(tester, 'finish');
      await open(tester, id);
      await tester.runAsync(() async {
        await putKit(
          h.db,
          wakalah: 'v2.0',
          approvedAt: '2026-12-20T08:00:00.000Z',
        );
        h.services.intakeKits.revision.value++;
      });
      await real(tester, 10);
      await notice(tester, 'The wakalah text has changed');
      expect(find.byKey(const Key('wakalah-ack')), findsOneWidget);
      final draft = await saved(tester, id);
      expect(draft.files.where((f) => f.isConsent), isEmpty);
      expect((draft.signedAt, draft.consentVersions), (null, null));
      expect(draft.form.wakalahAck, isFalse);
      expect(draft.form.adults.first.idNumber, secrets[1]);
    });

    screenTest('a text approved after the signature: the consent stands', (
      tester,
    ) async {
      final id = await ready(tester, 'consent');
      await tester.runAsync(
        () => putKit(
          h.db,
          wakalah: 'v2.0',
          approvedAt: '2026-12-20T10:00:00.000Z',
        ),
      );
      await open(tester, id);
      expect(find.byKey(const Key('wakalah-stands')), findsOneWidget);
      expect(find.byKey(const Key('notice-ok')), findsNothing);
      final draft = await saved(tester, id);
      expect(draft.files.where((f) => f.isConsent), hasLength(2));
      expect(draft.consentVersions!['wakalah'], 'v1.0');
    });
  });

  group('a consent that no longer holds', () {
    Future<void> newText(WidgetTester tester, String approvedAt) async {
      await tester.runAsync(() async {
        await putKit(h.db, wakalah: 'v2.0', approvedAt: approvedAt);
        h.services.intakeKits.revision.value++;
      });
      await real(tester, 10);
    }

    screenTest('a name drawn under the old text is not kept for the new one', (
      tester,
    ) async {
      final id = await ready(tester, 'signer:a1');
      await open(tester, id);
      await tapKey(tester, 'sign');
      await tester.drag(
        find.byKey(const Key('signature-pad')),
        const Offset(80, 30),
      );
      await tester.pump();
      await newText(tester, '2026-12-20T08:00:00.000Z');
      await notice(tester, 'The wakalah text has changed');
      await tapKey(tester, 'sign-save');
      await real(tester, 20);
      final draft = await saved(tester, id);
      expect(draft.files.where((f) => f.isConsent), isEmpty);
      expect((draft.signedAt, draft.consentVersions), (null, null));
    });

    screenTest('nor is a thumbprint', (tester) async {
      final id = await ready(
        tester,
        'signer:a1',
        change: (f) {
          for (final w in f.wakalah.values) {
            w.consentMethod = 'thumbprint';
          }
        },
      );
      await open(tester, id);
      final camera = h.photoCamera.waiting = Completer();
      await tapKey(tester, 'thumbprint');
      await newText(tester, '2026-12-20T08:00:00.000Z');
      await notice(tester, 'The wakalah text has changed');
      camera.complete(tinyPng);
      await real(tester, 20);
      final draft = await saved(tester, id);
      expect(draft.files.where((f) => f.isConsent), isEmpty);
      expect((draft.signedAt, draft.consentVersions), (null, null));
    });

    screenTest(
      'a box ticked just before a new text arrives counts for the old',
      (tester) async {
        final id = await ready(tester, 'consent');
        await tester.runAsync(() => drafts.clearConsent(id));
        await open(tester, id);
        final box = find.byKey(const Key('privacy-ack'));
        await tester.ensureVisible(box);
        await tester.pump();
        await tester.tap(box);
        await newText(tester, '2026-12-20T10:00:00.000Z');
        expect((await saved(tester, id)).consentVersions!['wakalah'], 'v1.0');
      },
    );

    screenTest('a text that changes while it is being read is said', (
      tester,
    ) async {
      final id = await ready(tester, 'consent');
      await tester.runAsync(() => drafts.clearConsent(id));
      await open(tester, id);
      await newText(tester, '2026-12-20T08:00:00.000Z');
      await notice(tester, 'The wakalah text has changed');
    });

    screenTest('one more consent after another privacy text: all agree again', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'signer:a2',
        change: (f) => f.messaging['a1'] = IntakeMessaging(sms: true),
      );
      await open(tester, id);
      await tester.runAsync(() async {
        final kit = kitJson();
        for (final part in ['privacyNotice', 'messaging']) {
          kit[part] = {...kit[part]! as Map, 'version': 'later'};
        }
        await h.db
            .update(h.db.intakeKits)
            .write(IntakeKitsCompanion(kitJson: Value(jsonEncode(kit))));
        h.services.intakeKits.revision.value++;
      });
      await real(tester, 10);
      expect(find.byKey(const Key('notice-ok')), findsNothing);
      await tapKey(tester, 'wakalah-a2');
      await notice(tester, 'The privacy notice or the text about messages');
      final draft = await saved(tester, id);
      expect((draft.signedAt, draft.consentVersions), (null, null));
      expect(draft.files.where((f) => f.isConsent), isEmpty);
      expect(draft.form.privacyAck, isFalse);
      expect(draft.form.agreed, isEmpty);
      expect(draft.form.messaging, isEmpty);
    });

    for (final (what, method) in [
      ('no wakalah', ''),
      ('a signature of her own', 'signature'),
    ]) {
      screenTest(
        'what the father said in front of witnesses is not the word of an aunt with $what',
        (tester) async {
          final id = await ready(
            tester,
            'signer:a1',
            change: (f) {
              f.wakalah.remove('a1');
              f.wakalah['c1'] = IntakeWakalah(on: true, scopes: ['rent']);
              f.adults.add(
                IntakePerson.fromJson({
                  ...f.adults[1].toJson(),
                  'key': 'a3',
                  'relation': 'sister',
                  'maritalStatus': 'single',
                  'ownUnit': true,
                  'ownUnitSet': true,
                }, 'a'),
              );
              if (method.isNotEmpty) {
                f.wakalah['a3'] = IntakeWakalah(
                  on: true,
                  scopes: ['rent'],
                  consentMethod: method,
                );
              }
            },
          );
          await open(tester, id);
          await notice(tester, 'their signature or thumbprint was deleted');
          await tapKey(tester, 'pill-verbal_witness');
          for (final name in ['witnessName', 'witnessName2']) {
            await enter(tester, 'consent.perPerson.3.wakalah.$name', 'W $name');
          }
          expect(
            (await saved(tester, id)).form.wakalah['c1']!.witnessName2,
            'W witnessName2',
          );
          await close(tester);

          // The child now belongs to the family unit of the aunt.
          await tester.runAsync(() async {
            final form = (await drafts.open(id, 'u1'))!.form;
            form.children.first.attachedTo = 'a3';
            await drafts.save(id, form, step: 'signer:a3');
          });
          await open(tester, id);
          await notice(tester, 'Who signs for whom has changed');
          final w = (await saved(tester, id)).form.wakalah;
          expect((w['c1']!.consentMethod, w['c1']!.witnessName), ('', ''));
          expect(w['c1']!.scopes, ['rent']);
          if (method.isNotEmpty) expect(w['a3']!.consentMethod, '');
          // Not to be passed over: how she agrees is asked again.
          await tapKey(tester, 'intake-next');
          expect(find.byKey(const Key('consent-a3')), findsOneWidget);
          expect(find.text('Required'), findsOneWidget);
        },
      );
    }
  });

  group('finishing', () {
    screenTest('is blocked while something is missing, and leads there', (
      tester,
    ) async {
      final id = await ready(
        tester,
        'finish',
        change: (f) {
          f
            ..housing = ''
            ..privacyAck = false
            ..agreed.remove('a2');
          f.wakalah['c1']!.scopes = ['school'];
        },
      );
      await open(tester, id);
      await notice(tester, 'their signature or thumbprint was deleted');
      for (final page in [
        'address-housing',
        'consent-notRead',
        'signer:a1-notSigned-a1',
        'signer:a2-notAgreed-a2',
      ]) {
        expect(find.byKey(Key('gap-$page')), findsOneWidget, reason: page);
      }
      await tapKey(tester, 'intake-finish');
      expect(
        await tester.runAsync(() => h.db.select(h.db.queueItems).get()),
        isEmpty,
      );
      await tapKey(tester, 'gap-address-housing');
      expect(find.byKey(const Key('error-housing')), findsOneWidget);
    });

    screenTest('says Saved while offline', (tester) async {
      final id = await ready(tester, 'finish');
      await open(tester, id);
      expect(find.byKey(const Key('all-done')), findsOneWidget);
      await tapKey(tester, 'intake-finish');
      await until(tester, find.byKey(const Key('finish-saved')));
      expect(find.byKey(const Key('finish-saved')), findsOneWidget);
      expect(find.textContaining('Saved.'), findsOneWidget);
    });

    screenTest('says Sent while online, on a form asked for just before', (
      tester,
    ) async {
      final id = await ready(tester, 'finish');
      h
        ..offline = false
        ..handler = server(
          answer: (id) => {
            'id': id,
            'status': 'accepted',
            'flags': ['medical_not_saved'],
          },
        );
      h.services.connection.report(true);
      await open(tester, id);
      h.requests.clear();
      await tapKey(tester, 'intake-finish');
      await until(tester, find.byKey(const Key('finish-sent')));
      expect(find.byKey(const Key('finish-sent')), findsOneWidget);
      expect(
        find.textContaining('Sent without the medical answers'),
        findsOneWidget,
      );
      final paths = [for (final r in h.requests) r.url.path];
      expect(
        paths.indexOf('/api/field/intake/kit'),
        lessThan(paths.indexOf('/api/field/sync')),
      );
      // Its files wait for the next try.
      h.services.queue.cancelRetry();
    });

    screenTest('says why the server refused it, and opens it again', (
      tester,
    ) async {
      final id = await ready(tester, 'finish');
      h
        ..offline = false
        ..handler = server(
          answer: (id) => {
            'id': id,
            'status': 'rejected',
            'error': 'intake_answers_invalid',
            'params': {'problem': 'address.area: too_big'},
          },
        );
      h.services.connection.report(true);
      await open(tester, id);
      await tapKey(tester, 'intake-finish');
      await until(tester, find.byKey(const Key('finish-refused')));
      expect(find.byKey(const Key('finish-refused')), findsOneWidget);
      expect(find.textContaining('intake_answers_invalid'), findsNothing);
      await tapKey(tester, 'finish-fix');
      await until(tester, find.byKey(const Key('refusal')));
      expect(find.byKey(const Key('refusal')), findsOneWidget);
      expect(find.byKey(const Key('error-address.area')), findsOneWidget);
    });

    screenTest('online it finds the newer text before it sends', (
      tester,
    ) async {
      final id = await ready(tester, 'finish');
      h
        ..offline = false
        ..handler = server(
          kit: kitJson(wakalah: 'v2.0', approvedAt: '2026-12-20T08:00:00.000Z'),
        );
      h.services.connection.report(true);
      await open(tester, id);
      await tapKey(tester, 'intake-finish');
      await real(tester, 10);
      await notice(tester, 'The wakalah text has changed');
      expect(
        await tester.runAsync(() => h.db.select(h.db.queueItems).get()),
        isEmpty,
      );
      expect(find.byKey(const Key('wakalah-ack')), findsOneWidget);
    });

    screenTest('works with an old form once every consent is taken', (
      tester,
    ) async {
      final id = await ready(tester, 'finish');
      h.now = start.add(const Duration(hours: 100));
      await open(tester, id);
      await tapKey(tester, 'intake-finish');
      await until(tester, find.byKey(const Key('finish-saved')));
      expect(find.byKey(const Key('finish-saved')), findsOneWidget);
    });
  });

  group('a refused registration', () {
    Future<void> refused(
      WidgetTester tester,
      String code,
      Map<String, Object?> params,
    ) async {
      final id = await ready(tester, 'finish');
      await open(tester, id, refusal: IntakeRefusal(code, params, 'Why.'));
    }

    screenTest('opens at the answer the server names', (tester) async {
      await refused(tester, 'intake_answers_invalid', {
        'problem': 'units.0.members.1.dob: invalid_date',
      });
      expect(find.text('Why.'), findsOneWidget);
      expect(find.text('Adult 2'), findsOneWidget);
      expect(
        find.byKey(const Key('error-units.0.members.1.dob')),
        findsOneWidget,
      );
    });

    screenTest('opens the consent again when the text had changed', (
      tester,
    ) async {
      await refused(tester, 'wakalah_wording_changed', {
        'current': 'v2.0',
        'sent': 'v1.0',
      });
      await notice(tester, 'this phone still has the old one');
      expect(find.byKey(const Key('wakalah-ack')), findsOneWidget);
    });
  });

  for (final lang in ['en', 'ar']) {
    screenTest('fits a narrow phone with letters twice the size, $lang', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(() {
        tester.view.reset();
        tester.platformDispatcher.clearAllTestValues();
      });
      for (final step in [
        'medical',
        'aid',
        'documents',
        'notes',
        'consent',
        'signer:a1',
        'finish',
      ]) {
        final id = await ready(tester, step);
        await open(tester, id, lang: lang);
        expect(tester.takeException(), isNull, reason: '$lang $step');
        if (step == 'signer:a1') {
          await tapKey(tester, 'sign');
          expect(tester.takeException(), isNull, reason: 'the pad');
        }
        await close(tester);
      }
    });
  }
}
