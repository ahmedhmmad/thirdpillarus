import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/sync/file_uploader.dart';
import 'package:bms_field/sync/queue_sender.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:bms_field/sync/queue_recovery.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late QueueSender sender;
  late List<(Duration, void Function())> timers;
  var online = true;
  late List<http.Request> syncs;
  Map<String, Object?> Function(String id)? answer;

  Map<String, dynamic> body(http.Request r) =>
      jsonDecode(r.body) as Map<String, dynamic>;

  setUp(() async {
    h = ScanHarness();
    // The harness's own AppServices has a queue sender too, and listens to the API client: with it connected, the first answer
    // would start a second sender on the same rows. These tests drive one sender by hand.
    h.api.onReachable = null;
    online = true;
    timers = [];
    syncs = [];
    answer = null;
    await signInAs(h.db);
    h.handler = (r) async {
      if (r.url.path == '/api/field/sync') {
        syncs.add(r);
        return syncResponse(r, answer);
      }
      return http.Response('{}', 200);
    };
    sender = QueueSender(
      db: h.db,
      api: h.api,
      clock: () => h.now!,
      isOnline: () => online,
      schedule: (d, f) {
        timers.add((d, f));
        return Timer(const Duration(days: 1), () {});
      },
    );
  });
  tearDown(() async {
    sender.dispose();
    await h.close();
  });

  test('offline assistance retains its amount and UUID on retry without a collection', () async {
    final item = {
      'id': uuid(7),
      'recipientId': uuid(4),
      'event': {
        'money': {'amount': '12.500', 'currency': 'JOD'},
      },
    };
    await h.db.enqueue(
      ownerUserId: 'u1',
      payloadJson: jsonEncode({
        'type': 'assistance',
        'distributionId': uuid(3),
        'assistance': item,
        'countryId': 'c1',
      }),
    );
    h.handler = (r) async {
      syncs.add(r);
      if (syncs.length == 1) return http.Response('busy', 503);
      return http.Response(
        jsonEncode({
          'items': [
            {'id': uuid(7), 'status': 'replay'},
          ],
        }),
        201,
      );
    };
    await sender.flush();
    await sender.flush();
    expect(syncs, hasLength(2));
    for (final request in syncs) {
      expect(body(request)['items'], [
        {'type': 'assistance', 'distributionId': uuid(3), 'assistance': item},
      ]);
    }
    expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);
  });

  for (final owner in ['u1', 'u2']) {
    test(
      'recovery sends only the original owner and ends without a local session ($owner)',
      () async {
        await queueHandover(h.db, n: 1);
        await h.db.clearSession();
        final paths = <String>[];
        h.handler = (r) async {
          paths.add(r.url.path);
          if (r.url.path == '/api/auth/queue-exchange') {
            expect(body(r)['itemIds'], [uuid(1)]);
            return http.Response(
              jsonEncode({'userId': owner, 'token': 'test-only'}),
              201,
            );
          }
          expect(r.headers['Authorization'], 'Bearer test-only');
          if (r.url.path == '/api/field/sync') return syncResponse(r, null);
          return http.Response('{}', 201);
        };
        final recovery = QueueRecovery(h.db, h.api, () async => h.filesRoot);
        expect(await recovery.hasPending(), isTrue);
        final out = await recovery.send('fixture');
        expect((out.ok, out.sent, out.open), (owner == 'u1', owner == 'u1', 0));
        expect(paths, [
          '/api/auth/queue-exchange',
          if (owner == 'u1') '/api/field/sync',
          '/api/auth/logout',
        ]);
        expect(await h.db.currentSession(), isNull);
        expect(await recovery.hasPending(), owner != 'u1');
      },
    );
  }

  test('recovery neither sends nor drops the receipt of a handover without an answer', () async {
    await openAttempt(h.db, n: 1);
    final f = await addFile(
      h.db,
      h.filesRoot,
      collectionId: uuid(1),
      status: FileStatus.unconfirmed,
    );
    final onDisk = File('${h.filesRoot.path}/${f.path}')
      ..setLastModifiedSync(DateTime.utc(2020));
    await h.db.clearSession();
    h.handler = (r) async => switch (r.url.path) {
      '/api/auth/queue-exchange' => http.Response(
        jsonEncode({'userId': 'u1', 'token': 'test-only'}),
        201,
      ),
      '/api/field/files/presign' => refusal(409, 'file_not_expected'),
      _ => http.Response('{}', 201),
    };
    final recovery = QueueRecovery(h.db, h.api, () async => h.filesRoot);
    expect(await recovery.hasPending(), isTrue);
    var out = await recovery.send('fixture');
    expect((out.ok, out.sent, out.open), (true, false, 1), reason: 'said');
    expect(onDisk.existsSync(), isTrue);
    expect(await recovery.hasPending(), isTrue);
    expect(await h.db.openAttempts('u1'), hasLength(1));

    // A file that fails for another reason is still a failure.
    await addFile(
      h.db,
      h.filesRoot,
      collectionId: uuid(2),
      status: FileStatus.ready,
    );
    h.handler = (r) async => switch (r.url.path) {
      '/api/auth/queue-exchange' => http.Response(
        jsonEncode({'userId': 'u1', 'token': 'test-only'}),
        201,
      ),
      _ => http.Response('', 503),
    };
    out = await recovery.send('fixture');
    expect((out.ok, out.sent, out.open), (false, false, 1));
  });

  test('a row that holds nothing the server could read is rejected with a reason, so it cannot keep the queue from being empty', () async {
    final bad = await h.db.enqueue(payloadJson: 'not json', ownerUserId: 'u1');
    final other = await h.db.enqueue(payloadJson: '{}', ownerUserId: 'u2');
    await queueHandover(h.db, n: 1);
    await sender.flush();

    for (final id in [bad, other]) {
      final row = await queueRow(h.db, id);
      expect(row.status, QueueStatus.rejected);
      expect(
        jsonDecode(row.resultJson!),
        containsPair('error', 'item_unreadable'),
      );
    }
    expect(syncs, hasLength(1));
    expect((body(syncs.single)['items'] as List), hasLength(1));
    final waiting = await (h.db.select(
      h.db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.waiting))).get();
    expect(waiting, isEmpty);

    // Offline too: the mark does not need the server.
    online = false;
    final again = await h.db.enqueue(payloadJson: '[]', ownerUserId: 'u1');
    await sender.flush();
    expect((await queueRow(h.db, again)).status, QueueStatus.rejected);
  });

  test('sends only what the server schema defines, with a batch id and the phone id', () async {
    await queueHandover(h.db, n: 1);
    await queueDenial(h.db, n: 2);
    await sender.flush();

    expect(syncs, hasLength(1));
    final b = body(syncs.single);
    expect(b.keys.toSet(), {'batchId', 'deviceId', 'items'});
    final items = (b['items'] as List).cast<Map<String, dynamic>>();
    expect(items[0].keys.toSet(), {'type', 'distributionId', 'collection'});
    expect(items[1].keys.toSet(), {'type', 'distributionId', 'denial'});
    expect((items[1]['denial'] as Map).keys.toSet(), {
      'id',
      'tokenHash',
      'stationId',
      'result',
      'deviceTime',
    });
    expect(syncs.single.headers['Authorization'], 'Bearer tok');
  });

  test(
    'accepted, replay and duplicate are all sent; their files become ready',
    () async {
      final a = await queueHandover(h.db, n: 1);
      final r = await queueHandover(h.db, n: 2);
      final d = await queueHandover(h.db, n: 3);
      for (final n in [1, 2, 3]) {
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(n),
          status: FileStatus.pendingHandover,
        );
      }
      answer = (id) => {
        'id': id,
        'status': {
          uuid(1): 'accepted',
          uuid(2): 'replay',
          uuid(3): 'duplicate',
        }[id],
      };
      await sender.flush();

      for (final id in [a, r, d]) {
        expect((await queueRow(h.db, id)).status, QueueStatus.sent);
      }
      expect(
        jsonDecode((await queueRow(h.db, d)).resultJson!)['result'],
        'duplicate',
      );
      final files = await h.db.select(h.db.files).get();
      expect(files.map((f) => f.status), everyElement(FileStatus.ready));
    },
  );

  test('a rejected item stays, with its reason; its files never upload and come back on resend', () async {
    final id = await queueHandover(h.db, n: 1);
    final file = await addFile(
      h.db,
      h.filesRoot,
      collectionId: uuid(1),
      status: FileStatus.pendingHandover,
    );
    answer = (i) => {
      'id': i,
      'status': 'rejected',
      'error': 'distribution_closed',
      'params': {'needsPermission': 'approve_overrides'},
    };
    await sender.flush();

    final row = await queueRow(h.db, id);
    expect(row.status, QueueStatus.rejected);
    expect(jsonDecode(row.resultJson!)['error'], 'distribution_closed');
    expect((await fileRow(h.db, file.id)).status, FileStatus.rejected);

    // The distribution is reopened: sending it again is possible, and the files wait for the handover again.
    answer = null;
    await sender.resend(id);
    expect((await queueRow(h.db, id)).status, QueueStatus.waiting);
    expect((await queueRow(h.db, id)).resultJson, isNull);
    expect((await fileRow(h.db, file.id)).status, FileStatus.pendingHandover);
    await sender.flush();
    expect((await queueRow(h.db, id)).status, QueueStatus.sent);
    expect((await fileRow(h.db, file.id)).status, FileStatus.ready);
  });

  test('a batch that fails with a network error is sent again with the same batch id', () async {
    await queueHandover(h.db, n: 1);
    h.offline = true;
    final first = await sender.flush();
    expect(first.networkError, isTrue);
    h.offline = false;
    // A handover made meanwhile does not change the batch that was in flight.
    await queueHandover(h.db, n: 2);
    await sender.flush();

    expect(
      h.requests.where((r) => r.url.path == '/api/field/sync'),
      hasLength(3),
    );
    expect(syncs, hasLength(2));
    final retry = body(syncs[0]);
    expect(retry['items'], hasLength(1));
    expect(body(syncs[1])['items'], hasLength(1));
    expect(body(syncs[1])['batchId'], isNot(retry['batchId']));
    final failed = jsonDecode(
      h.requests.firstWhere((r) => r.url.path == '/api/field/sync').body,
    );
    expect(retry['batchId'], failed['batchId']);
    expect(
      (await h.db.queueFor('u1')).map((r) => r.status),
      everyElement(QueueStatus.sent),
    );
  });

  test('250 waiting items go in three batches of 100, 100 and 50', () async {
    for (var i = 1; i <= 250; i++) {
      await queueHandover(h.db, n: i);
    }
    await sender.flush();
    expect(syncs.map((r) => (body(r)['items'] as List).length), [100, 100, 50]);
    expect(syncs.map((r) => body(r)['batchId']).toSet(), hasLength(3));
    expect(
      (await h.db.queueFor('u1', status: QueueStatus.sent)),
      hasLength(250),
    );
  });

  test('backs off 5 s, 15 s, 60 s, then every 5 minutes, and starts over after a success', () async {
    await queueHandover(h.db, n: 1);
    h.offline = true;
    for (var i = 0; i < 5; i++) {
      await sender.flush();
    }
    expect(timers.map((t) => t.$1), [
      const Duration(seconds: 5),
      const Duration(seconds: 15),
      const Duration(seconds: 60),
      const Duration(minutes: 5),
      const Duration(minutes: 5),
    ]);
    h.offline = false;
    // The timer fires: it flushes again.
    timers.last.$2();
    await pumpEventQueue();
    expect(syncs, hasLength(1));
    expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);

    await queueHandover(h.db, n: 2);
    h.offline = true;
    await sender.flush();
    expect(timers.last.$1, const Duration(seconds: 5));
  });

  test('another user signed in sees who the waiting handovers belong to and nothing is sent', () async {
    await queueHandover(h.db, n: 1, owner: 'u2', ownerName: 'Sami K.');
    await queueHandover(h.db, n: 2, owner: 'u2', ownerName: 'Sami K.');
    await queueHandover(h.db, n: 3);
    final result = await sender.flush();

    expect(syncs, hasLength(1));
    expect(body(syncs.single)['items'], hasLength(1));
    expect(
      ((body(syncs.single)['items'] as List).single['collection'] as Map)['id'],
      uuid(3),
    );
    expect(result.heldBack, 2);
    expect(
      (await h.db.queueFor('u2')).map((r) => r.status),
      everyElement(QueueStatus.waiting),
    );
  });

  test('a manager cannot send another staff queue in any country', () async {
    await queueHandover(h.db, n: 1, owner: 'u2', ownerName: 'Sami K.');
    await signInAs(h.db, id: 'u9', name: 'Other', leads: ['c-other']);
    await sender.flush();
    expect(syncs, isEmpty);

    await signInAs(h.db, id: 'u9', name: 'Lead', leads: ['c-other', 'c1']);
    await sender.flush();
    expect(syncs, isEmpty);
    expect((await h.db.queueFor('u2')).single.status, QueueStatus.waiting);
  });

  test('nothing is sent while the phone knows it is offline, or when nobody is signed in', () async {
    await queueHandover(h.db, n: 1);
    online = false;
    await sender.flush();
    expect(h.requests, isEmpty);
    online = true;
    await h.db.clearSession();
    await sender.flush();
    expect(h.requests, isEmpty);
  });

  test(
    'a refusal of the whole batch keeps the items and does not back off',
    () async {
      await queueHandover(h.db, n: 1);
      h.handler = (r) async => refusal(403, 'device_not_registered');
      final result = await sender.flush();
      expect(result.error?.code, 'device_not_registered');
      expect(timers, isEmpty);
      expect((await h.db.queueFor('u1')).single.status, QueueStatus.waiting);
    },
  );

  test('a 5xx is not an answer: it backs off like a lost connection', () async {
    await queueHandover(h.db, n: 1);
    h.handler = (r) async => http.Response('bad gateway', 502);
    final result = await sender.flush();
    expect(result.networkError, isTrue);
    expect(timers.single.$1, const Duration(seconds: 5));
  });

  test('an item the answer does not mention stays waiting', () async {
    await queueHandover(h.db, n: 1);
    await queueHandover(h.db, n: 2);
    h.handler = (r) async => http.Response(
      jsonEncode({
        'items': [
          {'id': uuid(1), 'status': 'accepted'},
        ],
      }),
      201,
      headers: json,
    );
    await sender.flush();
    final rows = await h.db.queueFor('u1');
    expect(rows.map((r) => r.status), [QueueStatus.sent, QueueStatus.waiting]);
  });

  test('two flushes at once make one request', () async {
    await queueHandover(h.db, n: 1);
    await Future.wait([sender.flush(), sender.flush()]);
    expect(syncs, hasLength(1));
  });

  test(
    'a failing server (5xx) does not count as reached, a refusal does',
    () async {
      final reached = <bool>[];
      final s = QueueSender(
        db: h.db,
        api: h.api,
        onReachable: reached.add,
        schedule: (d, f) => Timer(const Duration(days: 1), () {}),
      );
      addTearDown(s.dispose);
      await queueHandover(h.db, n: 1);
      for (final status in [503, 403]) {
        h.handler = (r) async => http.Response('{}', status);
        await s.flush(force: true);
      }
      expect(reached, [false, true]);
    },
  );

  test(
    'uploads run after the sends and their network trouble also backs off',
    () async {
      final files = FakeUploads();
      final s = QueueSender(
        db: h.db,
        api: h.api,
        isOnline: () => true,
        schedule: (d, f) {
          timers.add((d, f));
          return Timer(const Duration(days: 1), () {});
        },
        files: files,
      );
      addTearDown(s.dispose);
      await queueHandover(h.db, n: 1);
      files.networkError = true;
      final r = await s.flush();
      expect(files.calls, 1);
      expect(r.networkError, isTrue);
      expect(timers.single.$1, const Duration(seconds: 5));
    },
  );

  group('the retry timer, the long timeout and a batch refused as a whole', () {
    test('a retry the timer fires sends even while the phone believes it is offline, and goes on backing off if it still fails', () async {
      await queueHandover(h.db, n: 1);
      h.offline = true;
      await sender.flush();
      expect(timers.map((t) => t.$1), [const Duration(seconds: 5)]);
      // The flag is stale-false (nothing has told the app the line is back): the timer's flush ignores it...
      online = false;
      timers.last.$2();
      await pumpEventQueue();
      // ...found the server still unreachable, and scheduled the next pause instead of stopping
      expect(timers.map((t) => t.$1), [
        const Duration(seconds: 5),
        const Duration(seconds: 15),
      ]);
      // and now the line is back: the next firing sends
      h.offline = false;
      timers.last.$2();
      await pumpEventQueue();
      expect(syncs, hasLength(1));
      expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);
    });

    for (final fails in [true, false]) {
      test(
        'force during send applies only to the next round (failure=$fails)',
        () async {
          await queueHandover(h.db, n: 1);
          h.handler = (r) async {
            syncs.add(r);
            if (syncs.length == 1) {
              online = false;
              unawaited(sender.flush(force: true));
              if (fails) throw const SocketException('offline');
              await queueHandover(h.db, n: 2);
            }
            return syncResponse(r, answer);
          };
          await sender.flush();
          expect(syncs, hasLength(fails ? 1 : 2));
          await sender.flush();
          expect(syncs, hasLength(fails ? 1 : 2));
        },
      );
    }

    test(
      'a flush asked for while the one before is just ending is never dropped',
      () async {
        for (var steps = 0; steps < 12; steps++) {
          syncs.clear();
          await queueHandover(h.db, n: 100 + steps);
          var asked = false;
          late final QueueSender ending;
          ending = QueueSender(
            db: h.db,
            api: h.api,
            clock: () => h.now!,
            isOnline: () {
              if (asked) return true;
              asked = true;
              // The first run finds the phone offline and ends; the second is asked for [steps] turns later.
              void later(int left) => scheduleMicrotask(
                () => left == 0 ? unawaited(ending.flush()) : later(left - 1),
              );
              later(steps);
              return false;
            },
          );
          await ending.flush();
          await pumpEventQueue();
          expect(syncs, hasLength(1), reason: '$steps turns after');
          ending.dispose();
        }
      },
    );

    test('an item the server failed on stays waiting with its files, says why and is sent again; the others go on', () async {
      for (var n = 1; n <= 3; n++) {
        await queueHandover(h.db, n: n);
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(n),
          status: FileStatus.pendingHandover,
        );
      }
      answer = (id) => id == uuid(2)
          ? {
              'id': id,
              'status': 'retry',
              'error': 'sync_item_failed',
              'params': <String, Object?>{},
            }
          : {
              'id': id,
              'status': 'accepted',
              'flags': ['needs_review'],
            };
      final before = sender.revision.value;
      final out = await sender.flush();
      expect((out.sent, out.rejected, out.networkError), (2, 0, false));
      expect(sender.revision.value, greaterThan(before));
      final rows = {
        for (final r in await h.db.queueFor('u1'))
          QueueEntry.fromRow(r).itemId: r,
      };
      final failed = rows[uuid(2)]!;
      expect(failed.status, QueueStatus.waiting);
      expect(failed.attempts, 1);
      expect(QueueEntry.fromRow(failed).error, 'sync_item_failed');
      for (final n in [1, 3]) {
        expect(rows[uuid(n)]!.status, QueueStatus.sent);
        expect(QueueEntry.fromRow(rows[uuid(n)]!).flags, ['needs_review']);
      }
      final files = {
        for (final f in await h.db.select(h.db.files).get())
          f.collectionId: f.status,
      };
      expect(files, {
        uuid(1): FileStatus.ready,
        uuid(2): FileStatus.pendingHandover,
        uuid(3): FileStatus.ready,
      });
      expect(timers.map((t) => t.$1), [const Duration(seconds: 5)]);

      timers.last.$2();
      await pumpEventQueue();
      expect(timers.last.$1, const Duration(seconds: 15));
      expect(body(syncs.last)['batchId'], isNot(body(syncs.first)['batchId']));

      answer = null;
      timers.last.$2();
      await pumpEventQueue();
      expect((body(syncs.last)['items'] as List), hasLength(1));
      final done = (await h.db.queueFor('u1'))
          .firstWhere((r) => r.id == failed.id);
      expect(done.status, QueueStatus.sent);
      expect(QueueEntry.fromRow(done).error, isNull);
      expect(sender.retryAt, isNull);
    });

    test('a person pressing Send now is not forced: with the offline flag set, nothing is asked; forced, it is', () async {
      await queueHandover(h.db, n: 1);
      online = false;
      await sender.flush();
      expect(syncs, isEmpty);
      await sender.flush(force: true);
      expect(syncs, hasLength(1));
    });

    test('the sync waits as long as a background call may (30 s), not the 3 s of an online scan', () async {
      expect(
        ApiClient.backgroundTimeout,
        greaterThanOrEqualTo(const Duration(seconds: 30)),
      );
      h.api.timeout = const Duration(milliseconds: 20);
      h.handler = (r) async {
        await Future<void>.delayed(const Duration(milliseconds: 150));
        return syncResponse(r, null);
      };
      await queueHandover(h.db, n: 1);
      final result = await sender.flush();
      expect(result.networkError, isFalse);
      expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);
    });

    for (final status in [408, 429, 500, 502, 503]) {
      test(
        'a whole batch answered $status is kept and retried with the backoff, under the same batch id',
        () async {
          var calls = 0;
          final ids = <Object?>[];
          h.handler = (r) async {
            calls++;
            ids.add(body(r)['batchId']);
            if (calls == 1) {
              return http.Response('{"error":"busy"}', status, headers: json);
            }
            return syncResponse(r, null);
          };
          await queueHandover(h.db, n: 1);
          final first = await sender.flush();
          expect(first.networkError, isTrue);
          expect(first.error, isNull);
          expect(timers.single.$1, const Duration(seconds: 5));
          expect(
            (await h.db.queueFor('u1')).single.status,
            QueueStatus.waiting,
          );
          timers.last.$2();
          await pumpEventQueue();
          expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);
          expect(ids.toSet(), hasLength(1));
        },
      );
    }

    test(
      'any other refusal of the whole batch (400) is not retried by itself',
      () async {
        h.handler = (r) async => http.Response(
          '{"error":"device_not_registered"}',
          403,
          headers: json,
        );
        await queueHandover(h.db, n: 1);
        final r = await sender.flush();
        expect(r.error?.code, 'device_not_registered');
        expect(timers, isEmpty);
      },
    );
  });
}

class FakeUploads implements UploadRun {
  int calls = 0;
  bool networkError = false;

  @override
  Future<UploadResult> flush({
    bool registrations = false,
    bool Function()? pause,
  }) async {
    calls++;
    return UploadResult(networkError: networkError);
  }
}
