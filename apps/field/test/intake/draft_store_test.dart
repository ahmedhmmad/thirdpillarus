import 'dart:convert';
import 'dart:io';

import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/draft_store.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/intake/intake_files.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';

import '../support/intake_support.dart';
import '../support/queue_support.dart' hide json;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  late DraftStore drafts;
  late IntakeFileStore files;

  setUp(() async {
    h = ScanHarness(now: start);
    h.offline = true;
    drafts = h.services.intakeDrafts;
    files = h.services.intakeFiles;
    await signInToRegister(h.db);
    await putKit(h.db);
  });
  tearDown(() => h.close());

  void pass(Duration time) => h.now = h.now!.add(time);
  Future<Session> session() async =>
      Session.fromRow((await h.db.currentSession())!);
  Future<String> create() async =>
      drafts.create(await session(), (await currentKit(h.services))!);
  Future<IntakeDraftRow> row(String id) => (h.db.select(
    h.db.intakeDrafts,
  )..where((t) => t.id.equals(id))).getSingle();
  Future<List<QueueEntry>> queue() async => [
    for (final r in await h.db.select(h.db.queueItems).get())
      QueueEntry.fromRow(r),
  ];
  Future<DraftNotReady> notReady(String id) async {
    try {
      await drafts.finish(id, (await currentKit(h.services))!);
    } on DraftNotReady catch (e) {
      return e;
    }
    fail('it was finished');
  }

  List<File> onDisk() => [
    for (final f in h.filesRoot.listSync(recursive: true))
      if (f is File) f,
  ];

  group('a draft', () {
    test(
      'keeps the form it was started with and belongs to its owner',
      () async {
        final id = await create();
        await putKit(h.db, wakalah: 'v2.0');
        final kit = (await currentKit(h.services))!;
        final draft = (await drafts.open(id, 'u1'))!;
        expect((draft.countryId, draft.step), (gaza, DraftStore.firstStep));
        expect(draft.formVersion, 3);
        expect((draft.questions(kit)['area'] as Map)['required'], isTrue);
        expect(draft.form.adults, hasLength(1));
        expect((draft.signedAt, draft.consentVersions), (null, null));
        expect(await drafts.open(id, 'u2'), isNull);
        expect(await drafts.open(uuid(1), 'u1'), isNull);

        await h.db.delete(h.db.intakeKits).go();
        expect(
          await drafts.open(id, 'u1'),
          isNull,
          reason: 'the permission is gone',
        );
        expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(1));
      },
    );

    test('is not started with a form over 72 hours old', () async {
      pass(const Duration(hours: 72));
      await create();
      pass(const Duration(minutes: 1));
      await expectLater(create(), throwsA(isA<IntakeKitTooOld>()));
    });

    test('is saved with its step and the name of the head', () async {
      final id = await create();
      final form = familyForm();
      expect(await drafts.save(id, form, step: 'children'), isTrue);
      final draft = (await drafts.open(id, 'u1'))!;
      expect(draft.form.toJson(), form.toJson());
      expect(draft.step, 'children');
      expect((await row(id)).label, 'سامي أحمد الخطيب');
      form.adults.first.nameArParts = nameOf('');
      await drafts.save(id, form, step: 'children');
      expect((await row(id)).label, '${secrets.first} Head');
      form.adults.first.nameArParts['first'] = ' اسم ';
      await drafts.save(id, form, step: 'children');
      expect((await row(id)).label, 'اسم');
    });

    test('a name saved in one piece waits in the first box, to be divided', () {
      final old = IntakePerson.fromJson({
        'key': 'a1',
        'nameAr': 'عبد الرحمن الخطيب',
      }, 'a');
      expect(old.nameArParts['first'], 'عبد الرحمن الخطيب');
      expect(old.nameArParts['family'], '');
      expect(old.nameEn, '');
      expect(old.noId, isFalse);
    });

    test('a photo of before the questions answers the one of its type, also when it is finished unseen', () async {
      final id = await readyDraft(h.services);
      await files.add(
        id,
        'c1',
        'document',
        fileBytes(7),
        documentTypeId: uuid(902),
      );
      await drafts.finish(id, (await currentKit(h.services))!);
      final body = (await queue()).single.payload['intake'] as Map;
      final documents = (body['payload'] as Map)['documents'] as List;
      expect(
        documents,
        contains(
          equals({
            'personKey': 'c1',
            'question': 'birthCertificate',
            'state': 'file',
          }),
        ),
      );
      expect(
        [
          for (final f in body['files'] as List)
            if (f['kind'] == 'document') (f['personKey'], f['documentTypeId']),
        ],
        [('a2', uuid(901)), ('c1', uuid(902))],
      );
    });

    test('its 14 days count from the last change, not from a look', () async {
      final id = await create();
      final form = familyForm();
      await drafts.save(id, form, step: 'children');
      pass(const Duration(days: 3));
      await drafts.save(id, form, step: 'notes');
      expect((await row(id)).step, 'notes');
      expect((await row(id)).updatedAt.toUtc(), start);
      form.area = 'Tel al-Hawa';
      await drafts.save(id, form, step: 'notes');
      expect(
        (await row(id)).updatedAt.toUtc(),
        start.add(const Duration(days: 3)),
      );
    });

    test('the list shows the unfinished ones of one person, the last changed first', () async {
      final seen = <List<String>>[];
      final sub = drafts
          .mine('u1')
          .listen((l) => seen.add([for (final d in l) d.id]));
      addTearDown(sub.cancel);
      await putDraft(h.db, n: 1);
      await putDraft(h.db, n: 2, changed: start.add(const Duration(hours: 1)));
      await putDraft(h.db, n: 3, owner: 'u2');
      await putDraft(h.db, n: 4, finishedAt: start);
      await pumpEventQueue();
      expect(seen.last, [uuid(2), uuid(1)]);
      final first = (await drafts.mine('u1').first).first;
      expect(
        (first.label, first.step, first.countryCode),
        (secrets.first, 'consent', 'GZ'),
      );
    });

    test('removing a person deletes their photos and signatures', () async {
      final id = await create();
      final form = familyForm();
      await drafts.save(id, form, step: 'documents');
      Future<void> card(String person) => files.add(
        id,
        person,
        'document',
        fileBytes(1),
        documentTypeId: uuid(900),
      );
      await card('a1');
      await card('a2');
      await files.add(id, 'a2', 'consent_thumbprint', fileBytes(2));
      await card('c1');
      expect(onDisk(), hasLength(4));

      form.removePerson('a2');
      await drafts.save(id, form, step: 'documents');
      final left = (await drafts.open(id, 'u1'))!.files;
      expect(left.map((f) => f.personKey), ['a1', 'c1']);
      expect(await h.db.select(h.db.files).get(), hasLength(2));
      expect(onDisk(), hasLength(2));

      form.chooseFamilyType('elderly');
      await drafts.save(id, form, step: 'documents');
      expect(onDisk(), hasLength(1));
    });

    test('medical answers still open on the screen are not saved once the person may not write them', () async {
      final id = await create();
      final form = familyForm();
      await putKit(h.db, medical: false);
      await drafts.save(id, form, step: 'medical');
      expect(form.medical, isEmpty);
      expect(await dumpDatabase(h.db), isNot(contains(secrets[2])));
      expect(await h.services.intakeKits.takeMedicalNotice(id), isTrue);
      await drafts.save(id, form, step: 'medical');
      expect(await h.services.intakeKits.takeMedicalNotice(id), isFalse);
    });

    test('discarded, nothing of it is left', () async {
      final id = await readyDraft(h.services);
      await drafts.discard(id);
      final all = await dumpDatabase(h.db);
      for (final text in [...secrets, id]) {
        expect(all, isNot(contains(text)));
      }
      expect(onDisk(), isEmpty);
      expect(await h.db.select(h.db.queueItems).get(), isEmpty);
    });

    test('a finished one is neither saved nor discarded', () async {
      final id = await readyDraft(h.services);
      await drafts.finish(id, (await currentKit(h.services))!);
      final before = await row(id);
      expect(await drafts.save(id, IntakeForm.initial(), step: 'x'), isFalse);
      await drafts.discard(id);
      await drafts.clearConsent(id);
      expect(await row(id), before);
      expect(onDisk(), hasLength(3));
      expect(await drafts.open(id, 'u1'), isNull);
    });
  });

  group('finishing', () {
    test('puts the registration in the queue as the server reads it, and the draft stays until it is accepted', () async {
      final id = await readyDraft(h.services);
      pass(const Duration(minutes: 5));
      await drafts.finish(id, (await currentKit(h.services))!);

      final e = (await queue()).single;
      expect(
        (e.status, e.itemId, e.ownerUserId),
        (QueueStatus.waiting, id, 'u1'),
      );
      expect(e.payload.keys.toSet(), {
        'type',
        'countryId',
        'countryCode',
        'ownerName',
        'label',
        'intake',
      });
      expect(e.payload['label'], 'سامي أحمد الخطيب');
      expect(e.row.createdAt.toUtc(), h.now);
      final item = e.toSyncItem()!;
      expect(item.keys.toSet(), {'type', 'countryId', 'intake'});
      expect((item['type'], item['countryId']), ('intake', gaza));
      final body = item['intake']! as Map<String, dynamic>;
      expect(body.keys.toSet(), {
        'id',
        'signedAt',
        'formVersion',
        'payload',
        'files',
      });
      expect(body['signedAt'], '2026-12-20T09:00:00.000Z');
      expect(body['formVersion'], 3);
      final payload = body['payload'] as Map;
      expect(jsonEncode(payload), contains(secrets[1]));
      expect((payload['medical'] as Map)['persons'], hasLength(1));
      expect((payload['consent'] as Map)['wakalahWordingVersion'], 'v1.0');

      final rows = {
        for (final f in await h.db.select(h.db.files).get()) f.kind: f,
      };
      final declared = (body['files'] as List).cast<Map<String, dynamic>>();
      expect(
        [
          for (final f in declared)
            (f['personKey'], f['kind'], f['contentType']),
        ],
        [
          ('a1', 'consent_signature', 'image/png'),
          ('a1', 'consent_strokes', 'application/json'),
          ('a2', 'document', 'image/jpeg'),
        ],
      );
      for (final f in declared) {
        final stored = rows['intake:${f['id']}']!;
        expect((f['sha256'], f['size']), (stored.sha256, 4));
        expect(stored.status, FileStatus.pendingHandover);
        expect(f.keys.toSet(), {
          'id',
          'personKey',
          'kind',
          'sha256',
          'size',
          'contentType',
          if (f['kind'] == 'document') 'documentTypeId',
        });
      }
      expect((await row(id)).finishedAt?.toUtc(), h.now);
    });

    test('twice makes one', () async {
      final id = await readyDraft(h.services);
      final kit = (await currentKit(h.services))!;
      await Future.wait([drafts.finish(id, kit), drafts.finish(id, kit)]);
      expect(await queue(), hasLength(1));
    });

    test(
      'needs no fresh form once every consent is taken, but consent does',
      () async {
        final id = await readyDraft(h.services);
        pass(const Duration(hours: 80));
        final kit = (await currentKit(h.services))!;
        await expectLater(
          drafts.consented(id, kit),
          throwsA(isA<IntakeKitTooOld>()),
        );
        await drafts.finish(id, kit);
        expect(await queue(), hasLength(1));
      },
    );

    test('says what is still to be corrected, and queues nothing', () async {
      final form = familyForm()..area = '';
      final id = await readyDraft(h.services, form: form);
      final e = await notReady(id);
      expect(e.problems.map((p) => p.path), [
        ['address', 'area'],
      ]);
      expect(e.unsigned, isEmpty);
      expect((e.consentMissing, e.textChanged), (false, false));
      expect(await queue(), isEmpty);
      expect((await row(id)).finishedAt, isNull);
    });

    test('needs the consent of everybody', () async {
      final id = await create();
      await drafts.save(id, familyForm(), step: 'consent');
      expect((await notReady(id)).consentMissing, isTrue);

      final refused = await readyDraft(
        h.services,
        form: familyForm()..agreed.remove('c1'),
      );
      expect((await notReady(refused)).consentMissing, isTrue);
    });

    test(
      'needs the signature of the one who signs, also for a child',
      () async {
        final form = familyForm()..wakalah.remove('a1');
        final id = await readyDraft(h.services, form: form);
        await drafts.clearConsent(id, signers: {'a1'});
        final e = await notReady(id);
        expect(e.unsigned, {'a1'});
        expect(e.consentMissing, isFalse);

        // Somebody else's signature, or the other kind, is not it.
        await files.add(id, 'a2', 'consent_signature', fileBytes(1));
        await files.add(id, 'a1', 'consent_thumbprint', fileBytes(1));
        expect((await notReady(id)).unsigned, {'a1'});
        await files.add(id, 'a1', 'consent_signature', fileBytes(1));
        await drafts.finish(id, (await currentKit(h.services))!);
        final body = (await queue()).single.payload['intake'] as Map;
        expect(
          [for (final f in body['files'] as List) (f['personKey'], f['kind'])],
          [('a2', 'document'), ('a1', 'consent_signature')],
          reason: 'what belongs to no wakalah is not sent',
        );
        expect(await h.db.select(h.db.files).get(), hasLength(2));
        expect(onDisk(), hasLength(2));
      },
    );

    test('a signature given for other terms is none, and what it was given for stays on the phone', () async {
      for (final change in <void Function(IntakeForm f)>[
        (f) => f.wakalah['c1']!.scopes = ['rent', 'school'],
        (f) => f.wakalah['a1']!.validUntil = '2027-01-01',
        (f) => f.wakalah['c1']!.on = false,
      ]) {
        final id = await readyDraft(h.services);
        final form = (await drafts.open(id, 'u1'))!.form;
        change(form);
        await drafts.save(id, form, step: 'finish');
        expect((await notReady(id)).unsigned, {'a1'});
      }
      final id = await readyDraft(h.services);
      final form = (await drafts.open(id, 'u1'))!.form
        // The order of the same scopes is no change.
        ..wakalah['a1']!.scopes = ['rent'];
      await drafts.save(id, form, step: 'finish');
      await drafts.finish(id, (await currentKit(h.services))!);
      expect(
        jsonEncode((await queue()).single.payload),
        isNot(contains('terms')),
      );
    });

    test('consent in front of witnesses needs no image', () async {
      final form = familyForm();
      for (final w in form.wakalah.values) {
        w
          ..consentMethod = 'verbal_witness'
          ..witnessName = 'One'
          ..witnessName2 = 'Two';
      }
      final id = await readyDraft(h.services, form: form);
      await drafts.finish(id, (await currentKit(h.services))!);
      final body = (await queue()).single.payload['intake'] as Map;
      expect((body['files'] as List).single['kind'], 'document');
    });

    test('a text approved after the signature costs nothing; one approved before it is read and signed again', () async {
      final id = await readyDraft(h.services);
      await putKit(
        h.db,
        wakalah: 'v2.0',
        approvedAt: '2026-12-20T08:00:00.000Z',
      );
      expect((await notReady(id)).textChanged, isTrue);
      await putKit(h.db, wakalah: 'v2.0', approvedAt: null);
      expect((await notReady(id)).textChanged, isTrue);

      await putKit(
        h.db,
        wakalah: 'v2.0',
        approvedAt: '2026-12-20T09:30:00.000Z',
      );
      final kit = (await currentKit(h.services))!;
      // One more consent now would mix two texts in one registration.
      await expectLater(
        drafts.consented(id, kit),
        throwsA(
          isA<DraftNotReady>().having((e) => e.textChanged, 'text', isTrue),
        ),
      );
      await drafts.finish(id, kit);
      final body = (await queue()).single.payload['intake'] as Map;
      expect(
        ((body['payload'] as Map)['consent'] as Map)['wakalahWordingVersion'],
        'v1.0',
        reason: 'the one that was signed',
      );
    });

    test('clearing the consent keeps the answers and documents and allows the new text', () async {
      final id = await readyDraft(h.services);
      await putKit(h.db, wakalah: 'v2.0');
      await drafts.clearConsent(id);
      var draft = (await drafts.open(id, 'u1'))!;
      expect((draft.signedAt, draft.consentVersions), (null, null));
      expect(draft.files.single.kind, 'document');
      expect(draft.form.toJson(), familyForm().toJson());
      expect(onDisk(), hasLength(1));
      await drafts.consented(id, (await currentKit(h.services))!);
      draft = (await drafts.open(id, 'u1'))!;
      expect(draft.consentVersions!['wakalah'], 'v2.0');
    });
  });

  test('only a refused registration is opened again', () async {
    final id = await readyDraft(h.services);
    await drafts.finish(id, (await currentKit(h.services))!);
    expect(await drafts.reopen(id), isFalse, reason: 'the server may have it');
    expect(await queue(), hasLength(1));
    expect(await drafts.reopen(uuid(7)), isFalse);
  });

  test('a finished registration no longer counts as unfinished', () async {
    final id = await readyDraft(h.services);
    expect(await h.services.wiper.unsent(), const Unsent(drafts: 1));
    await drafts.finish(id, (await currentKit(h.services))!);
    expect(await h.services.wiper.unsent(), const Unsent(waiting: 1, files: 3));
  });
}
