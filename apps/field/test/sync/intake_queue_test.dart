import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/draft_store.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/sync/file_uploader.dart';
import 'package:bms_field/sync/hub_decisions.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:bms_field/sync/queue_recovery.dart';
import 'package:bms_field/sync/queue_sender.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/queue_support.dart';
import '../support/scan_harness.dart';

/// Registrations on their way to the server. What matters most: no handover ever waits for one.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late QueueSender sender;
  late DraftStore drafts;
  late List<(Duration, void Function())> timers;

  /// What reached the server, in order: `sync h1 h2`, `sync i<id>`, `file <collection>`, `photo <file id>`.
  late List<String> log;
  late List<Map<String, dynamic>> bodies;

  /// What it answers for a registration, or for a file of one; null: accepted.
  late FutureOr<http.Response?> Function(http.Request r, String id) onIntake;
  late FutureOr<http.Response?> Function(http.Request r) onPhoto;
  late FutureOr<http.Response?> Function(http.Request r) onHandovers;

  Map<String, dynamic> body(http.Request r) =>
      jsonDecode(r.body) as Map<String, dynamic>;

  /// A handover is named by its number, a registration by `i` and its number or the start of its id.
  String name(String id) => id.startsWith('00000000-0000-4000')
      ? '${int.parse(id.substring(24), radix: 16)}'
      : id.substring(0, 8);

  QueueSender newSender() => QueueSender(
    db: h.db,
    api: h.api,
    clock: () => h.now!,
    files: FileUploader(
      db: h.db,
      api: h.api,
      filesDir: () async => h.filesRoot,
      clock: () => DateTime.now().add(const Duration(hours: 1)),
    ),
    schedule: (d, f) {
      timers.add((d, f));
      return Timer(const Duration(days: 1), () {});
    },
  );

  setUp(() async {
    h = ScanHarness(now: DateTime.utc(2026, 12, 20, 9));
    h.api.onReachable = null; // one sender, driven by hand
    drafts = DraftStore(
      db: h.db,
      kits: h.services.intakeKits,
      files: h.services.intakeFiles,
      clock: () => h.now!,
    );
    timers = [];
    log = [];
    bodies = [];
    onIntake = (_, _) => null;
    onPhoto = (_) => null;
    onHandovers = (_) => null;
    await signInToRegister(h.db);
    await putKit(h.db);
    h.handler = (r) async {
      final path = r.url.path;
      if (path == '/api/field/sync') {
        final b = body(r);
        bodies.add(b);
        final items = (b['items'] as List).cast<Map<String, dynamic>>();
        if (items.any((i) => i['type'] == 'intake')) {
          final id = (items.first['intake'] as Map)['id'] as String;
          log.add('sync i${name(id)}');
          return await onIntake(r, id) ?? syncResponse(r, null);
        }
        log.add(
          'sync ${[for (final i in items) 'h${name((i['collection'] as Map)['id'] as String)}'].join(' ')}',
        );
        return await onHandovers(r) ?? syncResponse(r, null);
      }
      final presign = http.Response(
        jsonEncode({'url': 'https://files.example.test/put'}),
        201,
        headers: json,
      );
      switch (path) {
        case '/api/field/files/presign':
          log.add('file ${name(body(r)['collectionId'] as String)}');
          return presign;
        case '/api/field/intake/files/presign':
          log.add('photo');
          return await onPhoto(r) ?? presign;
        case '/api/field/files/complete' || '/api/field/intake/files/complete':
          return http.Response('{"ok":true}', 200, headers: json);
      }
      return http.Response('', 200);
    };
    sender = newSender();
  });
  tearDown(() async {
    sender.dispose();
    await h.close();
  });

  Future<String> finished() async {
    final id = await readyDraft(h.services);
    await drafts.finish(id, (await currentKit(h.services))!);
    return id;
  }

  Future<QueueEntry> entry(int id) async =>
      QueueEntry.fromRow(await queueRow(h.db, id));
  Future<QueueEntry> only() async =>
      QueueEntry.fromRow((await h.db.select(h.db.queueItems).get()).single);
  Future<List<FileStatus>> fileStates() async => [
    for (final f in await h.db.select(h.db.files).get()) f.status,
  ];
  List<File> onDisk() => [
    for (final f in h.filesRoot.listSync(recursive: true))
      if (f is File) f,
  ];
  Future<int> handover(int n, {bool receipt = false}) async {
    if (receipt) {
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(n),
        status: FileStatus.pendingHandover,
      );
    }
    return queueHandover(h.db, n: n);
  }

  test('toSyncItem returns the intake item without a distributionId, and it is not marked unreadable', () async {
    final id = await queueIntake(h.db, n: 1);
    expect(await sender.rejectUnreadable(), 0);
    final item = (await entry(id)).toSyncItem()!;
    expect(item.keys.toSet(), {'type', 'countryId', 'intake'});
    expect(item['countryId'], gaza);

    // Without its country, id or answers, or as something a hub took, it could never be read.
    final whole = (await entry(id)).payload;
    final intake = whole['intake'] as Map<String, dynamic>;
    for (final broken in [
      {...whole}..remove('countryId'),
      {...whole, 'countryId': 7},
      {
        ...whole,
        'intake': {...intake}..remove('id'),
      },
      {
        ...whole,
        'intake': {...intake, 'id': 7},
      },
      {
        ...whole,
        'intake': {...intake}..remove('payload'),
      },
      {...whole, 'relay': <String, Object?>{}},
    ]) {
      final bad = await h.db.enqueue(
        ownerUserId: 'u1',
        payloadJson: jsonEncode(broken),
      );
      expect((await entry(bad)).toSyncItem(), isNull, reason: '$broken');
    }
    expect(await sender.rejectUnreadable(), 6);
  });

  test('each intake is alone in its batch, after handovers and their files, whatever was saved first', () async {
    await queueIntake(h.db, n: 1);
    await handover(2, receipt: true);
    await queueIntake(h.db, n: 3);
    await handover(4);
    final result = await sender.flush();
    expect(log, ['sync h2 h4', 'file 2', 'sync i1', 'sync i3']);
    expect(bodies.map((b) => b['batchId']).toSet(), hasLength(3));
    expect((result.sent, result.rejected, result.networkError), (4, 0, false));
    expect(timers, isEmpty);
  });

  test('accepted: draft, answers, ID numbers and medical text are gone from the database; the files go up', () async {
    final id = await finished();
    final declared = {
      for (final f
          in ((await only()).payload['intake'] as Map)['files'] as List)
        (f as Map)['id'],
    };
    expect(await dumpDatabase(h.db), contains(secrets[1]));
    await h.db
        .into(h.db.meta)
        .insert(
          MetaCompanion.insert(key: 'intake_medical_deleted_$id', value: '1'),
        );
    // The connection is lost right after the answer.
    onPhoto = (_) => throw const SocketException('gone');
    h.now = h.now!.add(const Duration(hours: 1));
    await sender.flush();

    final e = await only();
    expect(e.status, QueueStatus.sent);
    expect(e.acceptedAt, h.now);
    expect(e.payload, {
      'type': 'intake',
      'countryId': gaza,
      'countryCode': 'GZ',
      'ownerName': 'Amina R.',
      'intake': {'id': id, 'signedAt': '2026-12-20T09:00:00.000Z'},
    });
    expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
    final all = await dumpDatabase(h.db);
    for (final text in [...secrets, 'intake_medical_deleted']) {
      expect(all, isNot(contains(text)));
    }
    expect(await fileStates(), everyElement(FileStatus.ready));
    expect(timers.single.$1, const Duration(seconds: 5));

    final asked = <Map<String, dynamic>>[];
    onPhoto = (r) {
      asked.add(body(r));
      return null;
    };
    timers.last.$2();
    await pumpEventQueue();
    while (sender.running) {
      await sender.flush();
    }
    expect({for (final a in asked) a['fileId']}, declared);
    expect(await fileStates(), everyElement(FileStatus.uploaded));
    expect(onDisk(), isEmpty);
  });

  test('the uploader uses the intake routes for intake rows and the old ones otherwise', () async {
    await finished();
    await handover(2, receipt: true);
    await sender.flush();
    final calls = [
      for (final r in h.requests)
        if (r.url.path.contains('/files/')) (r.url.path, body(r)),
    ];
    expect(calls.map((c) => c.$1), [
      '/api/field/files/presign',
      '/api/field/files/complete',
      for (var i = 0; i < 3; i++) ...[
        '/api/field/intake/files/presign',
        '/api/field/intake/files/complete',
      ],
    ]);
    expect(calls.first.$2.keys, contains('collectionId'));
    final presigns = calls.skip(2).where((c) => c.$1.endsWith('presign'));
    expect(
      [for (final c in presigns) c.$2['contentType']],
      ['image/png', 'application/json', 'image/jpeg'],
    );
    for (final (path, b) in calls.skip(2)) {
      expect(b.keys.toSet(), {
        'fileId',
        if (path.endsWith('presign')) ...['sha256', 'size', 'contentType'],
      });
    }
    // What goes up is the picture itself, not the sealed bytes.
    final puts = h.requests.where((r) => r.method == 'PUT').skip(1);
    expect(
      [for (final r in puts) r.bodyBytes],
      [
        for (final n in [1, 2, 3]) fileBytes(n),
      ],
    );
    expect(await fileStates(), everyElement(FileStatus.uploaded));
  });

  test('files of an unfinished draft are never sent', () async {
    await readyDraft(h.services);
    await handover(2);
    await sender.flush();
    await h.services.uploader.flush();
    await h.services.uploader.flush(registrations: true);
    expect(log, ['sync h2']);
    expect(await fileStates(), everyElement(FileStatus.pendingHandover));
  });

  test(
    'no answer: the same id and body go again; replay is treated as accepted',
    () async {
      final id = await finished();
      // The server saved it, and the answer was lost.
      onIntake = (_, _) => throw const SocketException('lost');
      expect((await sender.flush()).networkError, isTrue);
      expect((await only()).status, QueueStatus.waiting);
      expect(await drafts.reopen(id), isFalse, reason: 'it cannot be edited');
      expect(await fileStates(), everyElement(FileStatus.pendingHandover));
      expect(timers.single.$1, const Duration(seconds: 5));

      onIntake = (r, _) => syncResponse(
        r,
        (i) => {
          'id': i,
          'status': 'replay',
          'flags': ['medical_not_saved'],
        },
      );
      await sender.flush();
      expect(bodies, hasLength(2));
      expect(jsonEncode(bodies[1]), jsonEncode(bodies[0]));
      final e = await only();
      expect((e.status, e.result), (QueueStatus.sent, 'replay'));
      expect(e.flags, ['medical_not_saved']);
      expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
      expect(await fileStates(), everyElement(FileStatus.uploaded));
    },
  );

  test('an app stopped between the answer and the bookkeeping ends in the same state after a resend', () async {
    final id = await finished();
    final row = await h.db.select(h.db.queueItems).getSingle();
    // The bookkeeping is one transaction: if any part of it fails, nothing of it is saved.
    await h.db.customStatement(
      'CREATE TRIGGER stop BEFORE UPDATE OF status ON files '
      "BEGIN SELECT RAISE(ABORT, 'stopped'); END",
    );
    final first = await sender.flush();
    expect(first.networkError, isTrue);
    expect(await h.db.select(h.db.queueItems).getSingle(), row);
    expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(1));

    await h.db.customStatement('DROP TRIGGER stop');
    final restarted = newSender();
    addTearDown(restarted.dispose);
    onIntake = (r, _) => syncResponse(r, (i) => {'id': i, 'status': 'replay'});
    await restarted.flush();
    expect((await only()).status, QueueStatus.sent);
    expect((await only()).itemId, id);
    expect(await dumpDatabase(h.db), isNot(contains(secrets[1])));
    expect(await fileStates(), everyElement(FileStatus.uploaded));
  });

  test(
    'rejected: the draft reopens with every answer and keeps its id',
    () async {
      final id = await finished();
      onIntake = (r, _) => syncResponse(
        r,
        (i) => {
          'id': i,
          'status': 'rejected',
          'error': 'intake_answers_invalid',
          'params': {'problem': 'address.area: too_small'},
        },
      );
      final result = await sender.flush();
      expect((result.rejected, result.networkError), (1, false));
      expect((await only()).error, 'intake_answers_invalid');
      expect(await fileStates(), everyElement(FileStatus.pendingHandover));
      expect(timers, isEmpty, reason: 'only a person can change the answer');

      expect(await drafts.reopen(id), isTrue);
      expect(await drafts.reopen(id), isFalse);
      expect(await h.db.select(h.db.queueItems).get(), isEmpty);
      final draft = (await drafts.open(id, 'u1'))!;
      final typed = familyForm();
      // Her portrait was photographed, which answers its question.
      typed.adults[1].docs['photo'] = IntakeDoc(state: 'file');
      expect(draft.form.toJson(), typed.toJson());
      expect(draft.files, hasLength(3));
      expect(draft.signedAt!.toUtc(), DateTime.utc(2026, 12, 20, 9));

      onIntake = (_, _) => null;
      await drafts.save(id, draft.form..area = 'Rimal', step: 'finish');
      await drafts.finish(id, (await currentKit(h.services))!);
      await sender.flush();
      expect(
        ((bodies.last['items'] as List).single['intake'] as Map)['id'],
        id,
      );
      expect((await only()).status, QueueStatus.sent);
      expect(await fileStates(), everyElement(FileStatus.uploaded));
    },
  );

  test('Send again keeps the id, body and files', () async {
    await finished();
    onIntake = (r, _) => syncResponse(
      r,
      (i) => {'id': i, 'status': 'rejected', 'error': 'permission_denied'},
    );
    await sender.flush();
    onIntake = (_, _) => null;
    await sender.resend((await only()).id);
    await sender.flush();
    expect(jsonEncode(bodies[1]['items']), jsonEncode(bodies[0]['items']));
    expect((await only()).status, QueueStatus.sent);
    expect(await fileStates(), everyElement(FileStatus.uploaded));
  });

  group('a registration never delays a handover', () {
    for (final status in [400, 413, 422]) {
      test(
        'refused as a whole ($status): only it is refused, and sending goes on',
        () async {
          final bad = await queueIntake(h.db, n: 1);
          final good = await queueIntake(h.db, n: 2);
          final other = await handover(3, receipt: true);
          onIntake = (_, id) =>
              id == uuid(1) ? http.Response('too large', status) : null;
          final result = await sender.flush();
          expect(log, ['sync h3', 'file 3', 'sync i1', 'sync i2']);
          final e = await entry(bad);
          expect(
            (e.status, e.error),
            (QueueStatus.rejected, 'sync_item_invalid'),
          );
          for (final id in [good, other]) {
            expect((await entry(id)).status, QueueStatus.sent);
          }
          expect((result.sent, result.rejected, result.error), (2, 1, null));
          expect(timers, isEmpty);
        },
      );
    }

    for (final (what, fail) in [
      ('no answer', () => throw const SocketException('gone')),
      ('a 503', () => http.Response('busy', 503)),
      ('a page that is no answer', () => http.Response('[]', 201)),
      ('a refusal of the phone', () => refusal(403, 'http_403')),
      ('a fault with the item', () => null),
    ]) {
      test(
        '$what for a registration: the next round begins with the handovers and their files',
        () async {
          await queueIntake(h.db, n: 1);
          await handover(2, receipt: true);
          onIntake = (r, _) =>
              fail() ??
              syncResponse(
                r,
                (i) => {
                  'id': i,
                  'status': 'retry',
                  'error': 'sync_item_failed',
                },
              );
          await sender.flush();
          expect(log, ['sync h2', 'file 2', 'sync i1']);
          log.clear();
          await handover(3, receipt: true);
          await sender.flush();
          expect(log, ['sync h3', 'file 3', 'sync i1']);
        },
      );
    }

    test(
      'one saved while registrations are being sent goes before the next one',
      () async {
        for (var n = 1; n <= 3; n++) {
          await queueIntake(h.db, n: n);
        }
        onIntake = (_, id) async {
          if (id != uuid(1)) return null;
          await handover(9, receipt: true);
          unawaited(sender.flush());
          return null;
        };
        await sender.flush();
        expect(log, ['sync i1', 'sync h9', 'file 9', 'sync i2', 'sync i3']);
      },
    );

    test('also when the one under way then gets no answer', () async {
      await queueIntake(h.db, n: 1);
      await queueIntake(h.db, n: 2);
      onIntake = (_, _) async {
        await handover(9);
        unawaited(sender.flush());
        throw const SocketException('timeout');
      };
      final result = await sender.flush();
      expect(log, ['sync i1', 'sync h9']);
      expect(result.networkError, isTrue);
      expect(timers.map((t) => t.$1), [const Duration(seconds: 5)]);
      expect((await h.db.queueFor('u1')).map((r) => r.status), [
        QueueStatus.waiting,
        QueueStatus.waiting,
        QueueStatus.sent,
      ]);
    });

    test('one saved while photos go up goes before the next photo', () async {
      await finished();
      var first = true;
      onPhoto = (_) async {
        if (!first) return null;
        first = false;
        await handover(9, receipt: true);
        unawaited(sender.flush());
        return null;
      };
      await sender.flush();
      expect(log.skip(1), ['photo', 'sync h9', 'file 9', 'photo', 'photo']);
      expect(await fileStates(), everyElement(FileStatus.uploaded));
    });

    test('the pauses of a registration that fails do not lengthen those of a handover', () async {
      await queueIntake(h.db, n: 1);
      onIntake = (_, _) => http.Response('busy', 503);
      for (var i = 0; i < 4; i++) {
        await sender.flush();
      }
      expect(timers.map((t) => t.$1.inSeconds), [5, 15, 60, 300]);
      await handover(2);
      onHandovers = (_) => http.Response('busy', 503);
      timers.clear();
      await sender.flush();
      expect(timers.map((t) => t.$1.inSeconds), [5]);
      expect(log.last, 'sync h2', reason: 'the server is down: nothing more');
    });

    test('a retry of a handover that comes due meanwhile goes first', () async {
      await handover(9);
      for (var n = 1; n <= 2; n++) {
        await queueIntake(h.db, n: n);
      }
      var faults = 0;
      onHandovers = (r) => faults++ == 0
          ? syncResponse(
              r,
              (i) => {'id': i, 'status': 'retry', 'error': 'sync_item_failed'},
            )
          : null;
      onIntake = (_, id) {
        if (id == uuid(1)) timers.last.$2();
        return null;
      };
      await sender.flush();
      expect(log, ['sync h9', 'sync i1', 'sync h9', 'sync i2']);
    });

    test('the photo of a handover that is cut off is tried again before other registrations once it is due', () async {
      await handover(9, receipt: true);
      await queueIntake(h.db, n: 1);
      await queueIntake(h.db, n: 2);
      final serve = h.handler!;
      var cut = true;
      h.handler = (r) {
        if (cut && r.method == 'PUT') throw const SocketException('cut');
        return serve(r);
      };
      onIntake = (_, id) {
        if (id == uuid(1)) {
          cut = false;
          timers.last.$2();
        }
        return null;
      };
      final result = await sender.flush();
      expect(log, ['sync h9', 'file 9', 'sync i1', 'file 9', 'sync i2']);
      expect(result.networkError, isFalse);
      expect(await fileStates(), [FileStatus.uploaded]);
    });

    test(
      'a registration that gets no answer does not put the handovers offline',
      () async {
        final said = <bool>[];
        h.api.onReachable = said.add;
        await queueIntake(h.db, n: 1);
        await readyDraft(h.services);
        for (final fail in [
          () => throw const SocketException('timeout'),
          () => http.Response('busy', 503),
        ]) {
          onIntake = (_, _) => fail();
          await sender.flush();
          h.handler = switch (h.handler!) {
            final serve =>
              (r) async =>
                  r.url.path == '/api/field/intake/kit' ? fail() : serve(r),
          };
          await h.services.intakeKits.refresh(gaza, force: true);
        }
        onIntake = (_, _) => null;
        onPhoto = (_) => throw const SocketException('timeout');
        await h.db
            .update(h.db.files)
            .write(const FilesCompanion(status: Value(FileStatus.ready)));
        await sender.flush();
        expect(log.last, 'photo');
        expect(said, [true], reason: 'the registration that was taken');
      },
    );

    test('something that goes wrong on this phone with a registration stays with it', () async {
      final bad = await queueIntake(h.db, n: 1);
      await handover(2, receipt: true);
      onIntake = (_, _) => throw StateError('a fault of the app');
      final result = await sender.flush();
      expect((result.sent, result.networkError), (1, true));
      expect((await entry(bad)).status, QueueStatus.waiting);
      expect(timers, hasLength(1));
      expect(await fileStates(), [FileStatus.uploaded]);
    });
  });

  test('one registration or photo that never gets through does not hold back the others', () async {
    for (var n = 1; n <= 3; n++) {
      await queueIntake(h.db, n: n);
    }
    onIntake = (_, id) =>
        id == uuid(3) ? null : throw const SocketException('timeout');
    for (var i = 0; i < 3; i++) {
      await sender.flush();
    }
    expect(log, ['sync i1', 'sync i2', 'sync i3', 'sync i1']);
    // Each keeps the batch id it was first sent under.
    expect(bodies.last['batchId'], bodies.first['batchId']);
    await sender.flush();
    expect(log.last, 'sync i2');

    log.clear();
    onIntake = (_, id) =>
        id == uuid(1) ? throw const SocketException('timeout') : null;
    await finished();
    final stuck = (await h.db.select(h.db.files).get()).first;
    onPhoto = (r) => 'intake:${body(r)['fileId']}' == stuck.kind
        ? http.Response('busy', 503)
        : null;
    await sender.flush();
    await sender.flush();
    expect((await fileStates()).where((s) => s == FileStatus.uploaded), [
      FileStatus.uploaded,
      FileStatus.uploaded,
    ]);
  });

  test('one deleted while others are being sent is not sent', () async {
    await queueIntake(h.db, n: 1);
    final gone = await queueIntake(h.db, n: 2);
    onIntake = (_, _) async {
      await (h.db.delete(
        h.db.queueItems,
      )..where((t) => t.id.equals(gone))).go();
      return null;
    };
    await sender.flush();
    expect(log, ['sync i1']);
  });

  test('another person of the phone does not send it', () async {
    await queueIntake(h.db, n: 1, owner: 'u2');
    final result = await sender.flush();
    expect(log, isEmpty);
    expect(result.heldBack, 1);
  });

  test(
    'queue-only sign-in lists intake ids and sends them and their files',
    () async {
      final id = await finished();
      await handover(2);
      await h.db.clearSession();
      final serve = h.handler!;
      Set<Object?>? listed;
      h.handler = (r) async {
        if (r.url.path == '/api/auth/queue-exchange') {
          listed = (body(r)['itemIds'] as List).toSet();
          return http.Response(
            jsonEncode({'userId': 'u1', 'token': 'test-only'}),
            201,
          );
        }
        if (r.url.path.startsWith('/api/field')) {
          expect(r.headers['Authorization'], 'Bearer test-only');
        }
        return serve(r);
      };
      final recovery = QueueRecovery(h.db, h.api, () async => h.filesRoot);
      expect(await recovery.hasPending(), isTrue);
      final out = await recovery.send('fixture');
      expect(listed, {id, uuid(2)});
      expect((out.ok, out.sent), (true, true));
      expect(log, ['sync h2', 'sync i${name(id)}', 'photo', 'photo', 'photo']);
      expect(await recovery.hasPending(), isFalse);
      expect(await fileStates(), everyElement(FileStatus.uploaded));
      expect(await dumpDatabase(h.db), isNot(contains(secrets[1])));

      // Photos left behind by a lost connection go the same way.
      await h.db
          .update(h.db.files)
          .write(const FilesCompanion(status: Value(FileStatus.ready)));
      await recovery.send('fixture');
      expect(listed, {id});
    },
  );

  test('the hub never receives an intake', () async {
    final id = await queueIntake(h.db, n: 1);
    expect(await pendingHandovers(h.db, dId), 0);
    final e = await entry(id);
    // What a hub takes is relayed under a scanner's token; a registration dressed up as that goes nowhere.
    final relayed = await h.db.enqueue(
      ownerUserId: 'u2',
      payloadJson: jsonEncode({
        ...e.payload,
        'relay': {'staffId': 'u2', 'packageId': 'p', 'token': 't'},
      }),
    );
    expect((await entry(relayed)).toSyncItem(), isNull);
    // Its UUID is never confirmed as a handover, and it goes only to the server.
    final said = await recordedHandover(
      h.db,
      distributionId: dId,
      recipientId: 'r1',
      collectionId: uuid(1),
      staffUserId: 'u1',
    );
    expect(said!.status, HubStatus.refused);
    await sender.flush();
    expect(h.requests.map((r) => r.url.host).toSet(), {'api.example.test'});
    expect(log, ['sync i1']);
  });

  group('in the running app', () {
    test(
      'finishing sends it at once, or when the connection is back',
      () async {
        Future<void> settled() async {
          for (var i = 0; i < 500; i++) {
            await Future<void>.delayed(const Duration(milliseconds: 10));
            final rows = await h.db.select(h.db.queueItems).get();
            if (rows.every((r) => r.status == QueueStatus.sent) &&
                !h.services.queue.running) {
              return;
            }
          }
        }

        final id = await readyDraft(h.services);
        h.services.connection.report(false);
        final kit = (await currentKit(h.services))!;
        await h.services.intakeDrafts.finish(id, kit);
        await pumpEventQueue();
        expect(log, isEmpty);
        h.services.connection.report(true);
        await settled();
        expect((await only()).status, QueueStatus.sent);
        expect(await fileStates(), everyElement(FileStatus.uploaded));

        await h.services.intakeDrafts.finish(await readyDraft(h.services), kit);
        await settled();
        expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
      },
    );

    test('a locked country: it is sent first, and then deleted', () async {
      final id = await readyDraft(h.services);
      h.services.connection.report(false);
      await h.services.intakeDrafts.finish(id, (await currentKit(h.services))!);
      final serve = h.handler!;
      h.handler = (r) async => r.url.path == '/api/field/intake/kit'
          ? http.Response('{"wipe":"lockdown"}', 200, headers: json)
          : serve(r);
      await h.services.intakeKits.refresh(gaza, force: true);
      expect(log, ['sync i${name(id)}', 'photo', 'photo', 'photo']);
      expect(await h.db.select(h.db.queueItems).get(), isEmpty);
      expect(await h.db.select(h.db.files).get(), isEmpty);
      expect(onDisk(), isEmpty);
    });

    test('a server that answers for handovers and not for registrations is not asked without end', () async {
      h.api.onReachable = h.services.connection.report;
      await handover(1);
      await queueIntake(h.db, n: 2);
      onHandovers = (r) => syncResponse(
        r,
        (i) => {'id': i, 'status': 'retry', 'error': 'sync_item_failed'},
      );
      onIntake = (_, _) => http.Response('busy', 503);
      h.services.connection.report(true);
      await h.services.flushQueue();
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(h.services.queue.running, isFalse);
      expect(log.where((l) => l == 'sync i2').length, lessThanOrEqualTo(2));
      expect(log.length, lessThan(8));
      h.services.queue.cancelRetry();
    });
  });
}
