import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/kit.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/queue_support.dart' hide json;
import '../support/scan_harness.dart';

http.Response answer(Object body, [int status = 200, String? date]) =>
    http.Response(
      jsonEncode(body),
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'date': ?date,
      },
    );

http.Response no(int status, String code) => answer({
  'error': code,
  'message': 'x',
  'params': <String, Object?>{},
}, status);

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  late IntakeKitStore kits;

  /// The countries asked for, in order, and what the server says about each.
  late List<String?> asked;
  late Map<String, http.Response Function()> server;

  setUp(() async {
    h = ScanHarness(now: start);
    kits = h.services.intakeKits;
    asked = [];
    server = {gaza: () => answer(kitJson())};
    await signInToRegister(h.db);
    h.handler = (r) async {
      if (r.url.path != '/api/field/intake/kit') {
        return http.Response('{}', 200);
      }
      final country = r.headers['x-country-id'];
      asked.add(country);
      return server[country]?.call() ?? no(403, 'country_not_allowed');
    };
  });
  tearDown(() => h.close());

  void pass(Duration time) => h.now = h.now!.add(time);
  Future<int> kitRows() async =>
      (await h.db.select(h.db.intakeKits).get()).length;
  Future<List<QueueEntry>> queue() async => [
    for (final r in await h.db.select(h.db.queueItems).get())
      QueueEntry.fromRow(r),
  ];

  /// Everything the database holds, as text.
  Future<String> dump() async {
    final out = StringBuffer();
    for (final t in h.db.allTables) {
      for (final r
          in await h.db
              .customSelect('SELECT * FROM "${t.actualTableName}"')
              .get()) {
        out.writeln(r.data);
      }
    }
    return '$out';
  }

  group('the kit', () {
    test('is stored as the server sent it, with both clocks', () async {
      expect(await kits.current(gaza), isNull);
      expect(await kits.refresh(gaza), KitRefresh.fresh);
      final kit = (await kits.current(gaza))!;
      expect(kit.issuedAt, start);
      expect(kit.fetchedAt.toUtc(), start);
      expect(
        (kit.countryCode, kit.phoneCode, kit.currency),
        ('GZ', '+970', 'ILS'),
      );
      expect(kit.holdsMedical, isTrue);
      expect(kit.formVersion, 3);
      expect((kit.questions['area'] as Map)['required'], isTrue);
      expect(kit.form, {'version': 3, 'questions': kit.questions});
      expect(kit.wakalahText.of('ar'), 'statement ar');
      expect(kit.wakalahApprovedAt, DateTime.utc(2026, 12, 1, 8));
      expect(kit.privacyNotice.of('en'), 'notice en');
      expect(kit.whatsapp.of('ar'), 'whatsapp ar');
      expect(kit.sms.of('en'), 'sms en');
      expect(kit.versions, {
        'wakalah': 'v1.0',
        'privacy': 'v1.0',
        'messaging': '2026-12-v1',
      });
      expect(
        [for (final d in kit.documentTypes) (d.name.of('ar'), '${d.fields}')],
        [for (final (_, _, ar, field) in documentTypes) (ar, '[$field]')],
      );
      expect(kit.outdated, isFalse);
      expect(h.requests.single.headers['Authorization'], 'Bearer tok');
    });

    test(
      'a wording nobody approved and no published form are said as such',
      () async {
        final json = kitJson(approvedAt: null);
        json['form'] = {...json['form']! as Map, 'version': null};
        server[gaza] = () => answer(json);
        await kits.refresh(gaza);
        final kit = (await kits.current(gaza))!;
        expect(kit.wakalahApprovedAt, isNull);
        expect(kit.formVersion, isNull);
      },
    );

    test('the kit of another person is not given out', () async {
      await kits.refresh(gaza);
      await signInToRegister(h.db, id: 'u2');
      expect(await kits.current(gaza), isNull);
    });
  });

  group('refresh', () {
    test('at most every 10 minutes unless forced', () async {
      expect(await kits.refresh(gaza), KitRefresh.fresh);
      pass(const Duration(minutes: 9, seconds: 59));
      expect(await kits.refresh(gaza), KitRefresh.unchanged);
      expect(asked, hasLength(1));
      expect(await kits.refresh(gaza, force: true), KitRefresh.fresh);
      pass(const Duration(minutes: 10));
      expect(await kits.refresh(gaza), KitRefresh.fresh);
      expect(asked, hasLength(3));
    });

    test('asked twice at the same moment, the server is asked once; a forced one is never lost to one that did not ask', () async {
      await Future.wait([kits.refresh(gaza), kits.refresh(gaza)]);
      expect(asked, hasLength(1));
      expect(
        await Future.wait([
          kits.refresh(gaza),
          kits.refresh(gaza, force: true),
        ]),
        [KitRefresh.unchanged, KitRefresh.fresh],
      );
    });

    test('without an answer, or with one that is not a kit, the old kit stays and the next try is not held back', () async {
      await kits.refresh(gaza);
      pass(const Duration(minutes: 11));
      h.offline = true;
      expect(await kits.refresh(gaza), KitRefresh.offline);
      h.offline = false;
      for (final bad in [
        () => http.Response('bad gateway', 502),
        () => http.Response('<html>', 200),
        () => answer({'wipe': null}),
        () => answer(kitJson(country: egypt)),
        () => no(429, 'too_many_requests'),
      ]) {
        server[gaza] = bad;
        expect(await kits.refresh(gaza), KitRefresh.offline);
      }
      expect(await kits.current(gaza), isNotNull);
      server[gaza] = () => answer(kitJson(wakalah: 'v2.0'));
      expect(await kits.refresh(gaza), KitRefresh.fresh);
      expect((await kits.current(gaza))!.versions['wakalah'], 'v2.0');
    });

    test('nobody signed in: nothing is asked', () async {
      await h.db.clearSession();
      expect(await kits.refresh(gaza, force: true), KitRefresh.offline);
      expect(asked, isEmpty);
    });

    test(
      'a kit that arrives after another person signed in is not stored',
      () async {
        server[gaza] = () => answer(kitJson());
        final before = h.handler!;
        h.handler = (r) async {
          await signInToRegister(h.db, id: 'u2');
          return before(r);
        };
        await kits.refresh(gaza);
        expect(await kitRows(), 0);
      },
    );

    test('every country with a kit, a draft or a registration is asked, and the one the person works in', () async {
      final [c1, c2, c3] = [
        '11111111-1111-4111-8111-111111111121',
        '11111111-1111-4111-8111-111111111122',
        '11111111-1111-4111-8111-111111111123',
      ];
      await putKit(h.db, country: c1);
      await putDraft(h.db, n: 1, owner: 'u2', country: c2);
      await queueIntake(h.db, n: 2, country: c3);
      await queueHandover(h.db, n: 3, country: 'no-registration');
      pass(const Duration(hours: 1));
      expect(await kits.refreshAll(), isTrue);
      expect(asked, unorderedEquals([gaza, c1, c2, c3]));

      asked.clear();
      expect(await kits.refreshAll(), isTrue);
      expect(asked, isEmpty, reason: 'also a refusal is not asked again yet');
      h.offline = true;
      expect(await kits.refreshAll(force: true), isFalse);
    });

    test('a person who may not register asks for nothing', () async {
      await signInToRegister(h.db, countries: const []);
      await kits.refreshAll(force: true);
      expect(asked, isEmpty);
    });

    test('signing in asks at once, also right after the last time', () async {
      await kits.refresh(gaza);
      await h.services.signedIn(h.session);
      await pumpEventQueue();
      expect(asked, hasLength(2));
    });

    test('a pull asks although no list is on the phone, and afterwards the 14 days are looked at', () async {
      await putDraft(
        h.db,
        n: 1,
        changed: start.subtract(const Duration(days: 20)),
      );
      expect(await h.services.puller.pullAll(gaza), isTrue);
      expect(asked, [gaza]);
      expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
      h.offline = true;
      pass(const Duration(minutes: 11));
      expect(await h.services.puller.pullAll(gaza), isFalse);
    });
  });

  group('72 hours', () {
    test('exactly 72 hours is usable, one minute more is not', () async {
      await kits.refresh(gaza);
      final kit = (await kits.current(gaza))!;
      expect(kits.usable(kit, start.add(const Duration(hours: 72))), isTrue);
      expect(
        kits.usable(kit, start.add(const Duration(hours: 72, minutes: 1))),
        isFalse,
      );
    });

    test('a phone clock set back does not extend it: the last date of the server counts', () async {
      await kits.refresh(gaza);
      final kit = (await kits.current(gaza))!;
      final setBack = start.add(const Duration(hours: 1));
      expect(kits.usable(kit, setBack), isTrue);
      h.handler = (_) async => answer(
        const <String, Object?>{},
        200,
        'Wed, 23 Dec 2026 09:01:00 GMT',
      );
      await h.api.get('/api/field/config');
      expect(kits.usable(kit, setBack), isFalse);
    });

    test('a clock set back to before the kit makes it unusable, and a new one is asked for', () async {
      await kits.refresh(gaza);
      final kit = (await kits.current(gaza))!;
      h.now = start.subtract(const Duration(days: 1));
      expect(kits.usable(kit, h.now!), isFalse);
      expect(await kits.refresh(gaza), KitRefresh.fresh);
      expect(kits.usable((await kits.current(gaza))!, h.now!), isTrue);
    });
  });

  group('refused', () {
    for (final code in ['permission_denied', 'country_not_allowed']) {
      test(
        '$code: the kit goes, the drafts stay, and the reason is kept to be shown',
        () async {
          await kits.refresh(gaza);
          final id = await putDraft(h.db, n: 1);
          server[gaza] = () => no(403, code);
          expect(await kits.refresh(gaza, force: true), KitRefresh.refused);
          expect(await kits.current(gaza), isNull);
          expect(kits.refusal(gaza)!.code, code);
          final draft = (await h.db.select(h.db.intakeDrafts).get()).single;
          expect((draft.id, draft.answersJson), (id, jsonEncode(answers)));

          // Given back.
          server[gaza] = () => answer(kitJson());
          expect(await kits.refresh(gaza, force: true), KitRefresh.fresh);
          expect(kits.refusal(gaza), isNull);
        },
      );
    }

    test(
      'a refusal about the app says nothing about the person: the kit stays',
      () async {
        await kits.refresh(gaza);
        server[gaza] = () => no(426, 'app_update_required');
        expect(await kits.refresh(gaza, force: true), KitRefresh.refused);
        expect(await kits.current(gaza), isNotNull);
      },
    );
  });

  group('without the medical permission', () {
    Future<Map<String, dynamic>> saved(int n) async => jsonDecode(
      (await (h.db.select(
        h.db.intakeDrafts,
      )..where((t) => t.id.equals(uuid(n)))).getSingle()).answersJson,
    ) as Map<String, dynamic>;

    test(
      'the medical answers of open drafts are deleted, and each says so once',
      () async {
        await putDraft(h.db, n: 1);
        await putDraft(h.db, n: 2, owner: 'u2');
        await putDraft(h.db, n: 3, finishedAt: start);
        await kits.refresh(gaza);
        expect((await saved(1))['medical'], isNotEmpty);

        server[gaza] = () => answer(kitJson(medical: false));
        await kits.refresh(gaza, force: true);
        expect(await saved(1), {...answers, 'medical': <String, Object?>{}});
        expect((await saved(2))['medical'], isNotEmpty, reason: 'not theirs');
        expect((await saved(3))['medical'], isNotEmpty, reason: 'finished');

        expect(await kits.takeMedicalNotice(uuid(1)), isTrue);
        expect(await kits.takeMedicalNotice(uuid(1)), isFalse);
        expect(await kits.takeMedicalNotice(uuid(2)), isFalse);
        // Nothing left to delete: nothing to say.
        await kits.refresh(gaza, force: true);
        expect(await kits.takeMedicalNotice(uuid(1)), isFalse);
      },
    );
  });

  group('a locked country', () {
    late List<String> order;
    setUp(() {
      order = [];
      server[gaza] = () => answer({'wipe': 'lockdown'});
      server[egypt] = () => answer(kitJson(country: egypt));
      kits = IntakeKitStore(
        db: h.db,
        api: h.api,
        wiper: h.services.wiper,
        clock: () => h.now!,
        beforeLockdownWipe: () async {
          order.add('send');
          expect(await h.db.select(h.db.intakeDrafts).get(), isNotEmpty);
        },
      );
    });

    Future<void> fill() async {
      for (final country in [gaza, egypt]) {
        await putKit(h.db, country: country);
      }
      await putDraft(h.db, n: 1);
      await putDraft(h.db, n: 2, owner: 'u2', finishedAt: start);
      await queueIntake(h.db, n: 2, owner: 'u2');
      await queueIntake(h.db, n: 3, status: QueueStatus.rejected);
      await putDraft(h.db, n: 11, country: egypt);
      await queueIntake(h.db, n: 12, country: egypt);
      for (final n in [1, 2, 11]) {
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(n),
          kind: 'intake:${uuid(n + 100)}',
          status: FileStatus.pendingHandover,
          country: n == 11 ? egypt : gaza,
        );
      }
    }

    test('is sent first, then the drafts, queue rows, files and the kit of that country only are deleted, with a note each and no name', () async {
      await fill();
      pass(IntakeKitStore.interval);
      expect(await kits.refresh(gaza), KitRefresh.lockdown);
      expect(order, ['send']);

      final left = await h.db.select(h.db.intakeDrafts).get();
      expect(left.single.id, uuid(11));
      expect(
        (await h.db.select(h.db.intakeKits).get()).single.countryId,
        egypt,
      );
      expect(
        (await h.db.select(h.db.files).get()).single.collectionId,
        uuid(11),
      );
      for (final n in [1, 2]) {
        expect(
          Directory('${h.filesRoot.path}/receipts/${uuid(n)}').existsSync(),
          isFalse,
        );
      }
      final entries = await queue();
      final lost = entries.where((e) => e.status == QueueStatus.lost).toList();
      expect({for (final e in lost) e.itemId}, {uuid(1), uuid(2), uuid(3)});
      expect(
        entries.singleWhere((e) => e.status != QueueStatus.lost).itemId,
        uuid(12),
      );
      for (final e in lost) {
        expect(e.error, 'intake_lost');
        expect(e.countryId, gaza);
        expect(e.countryCode, 'GZ');
        expect(e.ownerName, 'Amina R.');
        expect(e.ownerUserId, e.itemId == uuid(2) ? 'u2' : 'u1');
        expect(DateTime.parse(e.signedAt!), start);
        for (final secret in secrets) {
          expect(e.row.payloadJson, isNot(contains(secret)));
        }
      }
      // Once: a second look finds nothing of the country.
      await kits.refresh(gaza, force: true);
      expect(order, ['send']);
      expect(await queue(), hasLength(4));
    });

    test('also for somebody with a role there who may not register: the answer is another, the lock is the same', () async {
      await fill();
      pass(IntakeKitStore.interval);
      server[gaza] = () => no(423, 'country_locked');
      expect(await kits.refresh(gaza), KitRefresh.lockdown);
      expect(order, ['send']);
      expect((await h.db.select(h.db.intakeDrafts).get()).single.id, uuid(11));
      expect(kits.refusal(gaza)!.code, 'country_locked');
    });

    test('says why there is no form, by the code of the country', () async {
      await fill();
      pass(IntakeKitStore.interval);
      await kits.refresh(gaza);
      final why = kits.refusal(gaza)!;
      expect(why.code, 'country_locked');
      expect(why.params, {'countryName': 'GZ'});
    });

    test(
      'is noticed also when the answer about another country is broken',
      () async {
        await fill();
        pass(IntakeKitStore.interval);
        for (final broken in [gaza, egypt]) {
          server[broken] = () => http.Response('busy', 503);
        }
        await kits.refreshAll(force: true);
        expect(asked, unorderedEquals([gaza, egypt]));
      },
    );

    test('a failed last send still wipes', () async {
      await fill();
      pass(IntakeKitStore.interval);
      kits = IntakeKitStore(
        db: h.db,
        api: h.api,
        wiper: h.services.wiper,
        clock: () => h.now!,
        beforeLockdownWipe: () async => throw StateError('no line'),
      );
      expect(await kits.refresh(gaza), KitRefresh.lockdown);
      expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(1));
    });

    test('is noticed while the person works in another one, and nothing of the family is left', () async {
      await signInToRegister(h.db, country: egypt, countries: [egypt, gaza]);
      await putKit(h.db);
      await putDraft(h.db, n: 1);
      expect(await dump(), contains(secrets.first));
      pass(const Duration(minutes: 11));
      await h.services.puller.pullAll(egypt);
      expect(asked, unorderedEquals([egypt, gaza]));
      final all = await dump();
      for (final secret in secrets) {
        expect(all, isNot(contains(secret)));
      }
    });

    test('is noticed after the sign-in ended, by a phone that holds only registrations', () async {
      await fill();
      pass(const Duration(hours: 1));
      await h.db.endSession();
      final kit = h.handler!;
      h.handler = (r) async {
        if (r.url.path == '/api/field/config') return no(423, 'country_locked');
        return kit(r);
      };
      await h.services.checkOrder();
      expect(asked, unorderedEquals([gaza, egypt]));
      final kitRequests = h.requests.where(
        (r) => r.url.path == '/api/field/intake/kit',
      );
      expect(kitRequests.first.headers['Authorization'], 'Bearer tok');
      expect(
        (await h.db.select(h.db.intakeDrafts).get()).single.countryId,
        egypt,
      );
      // An answer that is not a lock changes nothing, not even with a kit in it.
      final other = (await h.db.select(h.db.intakeKits).get()).single;

      expect(other.fetchedAt.toUtc(), start);
      expect(await h.db.currentSession(), isNull);
    });

    test('what cannot be deleted keeps its rows, and is tried again at the next pull', () async {
      await fill();
      pass(IntakeKitStore.interval);
      var broken = true;
      final wiper = Wiper(
        db: h.db,
        api: h.api,
        clock: () => h.now!,
        filesDir: () async =>
            broken ? throw const FileSystemException('in use') : h.filesRoot,
      );
      kits = IntakeKitStore(
        db: h.db,
        api: h.api,
        wiper: wiper,
        clock: () => h.now!,
      );
      expect(await kits.refresh(gaza), KitRefresh.lockdown);
      expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(3));
      expect(await h.db.select(h.db.files).get(), hasLength(3));
      broken = false;
      expect(await kits.refresh(gaza), KitRefresh.lockdown);
      expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(1));
    });
  });

  test('a lock heard from the feed of a list takes the registrations of that country with it', () async {
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima')],
    );
    await (h.db.update(h.db.distributions))
        .write(const DistributionsCompanion(countryId: Value(gaza)));
    await putKit(h.db, at: start);
    await putDraft(h.db, n: 1);
    await putDraft(h.db, n: 2, country: egypt);
    final kit = h.handler!;
    h.handler = (r) async => r.url.path.endsWith('/changes')
        ? answer({
            'cursor': 'c',
            'revokedHashes': <String>[],
            'removedRecipientIds': <String>[],
            'collectedRecipientIds': <Object>[],
            'wipe': 'distribution',
            'wipeReason': 'lockdown',
          })
        : await kit(r);
    await h.services.puller.pullAll(gaza);
    expect(
      (await h.db.select(h.db.intakeDrafts).get()).single.countryId,
      egypt,
    );
  });
}
