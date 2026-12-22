import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:bms_field/sync/changes_puller.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:bms_field/sync/hub_session.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';
import '../support/queue_support.dart' show queueRow;

class _CountingPuller extends ChangesPuller {
  _CountingPuller({
    required super.api,
    required super.db,
    required super.wiper,
  });
  int pulls = 0;
  @override
  Future<bool> pullAll(String countryId) async {
    pulls++;
    return true;
  }
}

void main() {
  test('a new country waits for the previous listener to close', () async {
    final sync = HubSession(pull: (_) {});
    final closing = Completer<void>();
    sync.start('gz', const Duration(minutes: 1));
    await sync.host(
      'gz',
      () async =>
          () => closing.future,
    );
    final stopping = sync.stopHosting();
    sync.start('eg', const Duration(minutes: 1));
    Future<CloseHub> bind() async => () async {};
    expect(await sync.host('eg', bind), isFalse);
    closing.complete();
    await stopping;
    expect(await sync.host('eg', bind), isTrue);
    await sync.stop();
  });

  testWidgets(
    'hosting pulls every 30 seconds and switching country closes the hub',
    (tester) async {
      final pulls = <String>[];
      var closed = 0;
      final sync = HubSession(pull: pulls.add);
      sync.start('gz', const Duration(minutes: 1));
      await sync.host(
        'gz',
        () async => () async {
          closed++;
        },
      );
      pulls.clear();
      await tester.pump(const Duration(seconds: 29));
      expect(pulls, isEmpty);
      await tester.pump(const Duration(seconds: 1));
      expect(pulls, ['gz']);
      await sync.stopHosting();
      expect(closed, 1);
      pulls.clear();
      await tester.pump(const Duration(seconds: 30));
      expect(pulls, isEmpty);
      await tester.pump(const Duration(seconds: 30));
      expect(pulls, ['gz']);
      await sync.host(
        'gz',
        () async => () async {
          closed++;
        },
      );
      sync.start('eg', const Duration(minutes: 1));
      expect(closed, 2);
      await sync.stop();
      pulls.clear();
      await tester.pump(const Duration(minutes: 2));
      expect(pulls, isEmpty);
    },
  );

  test('sign-out invalidates an unfinished hub bind', () async {
    final sync = HubSession(pull: (_) {});
    sync.start('gz', const Duration(minutes: 1));
    final bind = Completer<Future<void> Function()>();
    var closed = false;
    final started = sync.host('gz', () => bind.future);
    await sync.stop();
    sync.start('eg', const Duration(minutes: 1));
    Future<CloseHub> replacement() async => () async {};
    expect(await sync.host('eg', replacement), isFalse);
    bind.complete(() async {
      closed = true;
    });
    expect(await started, isFalse);
    expect(closed, isTrue);
    expect(await sync.host('eg', replacement), isTrue);
    await sync.stop();
  });
  changeSignalTests();
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late FakeServer server;
  late ChangesPuller puller;
  late DateTime now;
  String hashOf(int n) => n.toString().padLeft(64, '0');

  setUp(() async {
    now = DateTime.utc(2026, 12, 20, 9);
    db = AppDatabase(NativeDatabase.memory());
    server = FakeServer(chunks: 2, perChunk: 2);
    await Downloader(
      api: server.api(),
      db: db,
      publicKey: server.publicKey,
      clock: () => now,
    ).download(
      distId,
      countryId: 'c1',
      header: {'id': distId, 'date': '2026-12-20', 'status': 'scheduled'},
    );
    puller = ChangesPuller(
      api: server.api(),
      db: db,
      wiper: Wiper(db: db, filesDir: () async => Directory.systemTemp),
      clock: () => now,
    );
  });
  tearDown(() => db.close());

  Map<String, Object?> feed({
    String cursor = 'cur-1',
    List<String> revoked = const [],
    List<String> removed = const [],
    List<String> reversed = const [],
    List<Map<String, Object?>> collected = const [],
    Map<String, Object?>? distribution,
    String? wipe,
    String? wipeReason,
  }) => {
    'cursor': cursor,
    'revokedHashes': revoked,
    'removedRecipientIds': removed,
    'reversedRecipientIds': reversed,
    'collectedRecipientIds': collected,
    'distribution': ?distribution,
    'wipe': ?wipe,
    'wipeReason': ?wipeReason,
  };

  Future<DistributionRow> package() => db.select(db.distributions).getSingle();
  test(
    'a country switch still receives a wipe for the original package',
    () async {
      server.headersSeen.clear();
      server.changes = (_) =>
          feed(wipe: 'distribution', distribution: {'status': 'cancelled'});
      await puller.pullAll('c2');
      expect(server.headersSeen.single['x-country-id'], 'c1');
      expect(await db.select(db.distributions).get(), isEmpty);
    },
  );

  test('a legacy package follows the current country', () async {
    await db.customStatement('UPDATE distributions SET country_id = NULL');
    server.headersSeen.clear();
    server.changes = (_) => feed();
    await puller.pullAll('c2');
    expect(server.headersSeen.single['x-country-id'], 'c2');
  });

  Future<Map<String, dynamic>> recipientData(String id) async => jsonDecode(
    (await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(id))).getSingle()).dataJson,
  ) as Map<String, dynamic>;
  Future<List<Object?>> snapshot() async => [
    for (final t in ['recipients', 'token_hashes', 'people', 'distributions'])
      (await db.customSelect('SELECT * FROM $t ORDER BY 1, 2').get())
          .map((r) => r.data.toString())
          .toList(),
  ];

  test(
    'a revoked hash from the changes feed marks the token revoked',
    () async {
      expect(
        (await db.select(db.tokenHashes).get()).any((t) => t.revoked),
        isFalse,
      );
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(feed(revoked: [hashOf(1)])),
      );
      final tokens = await db.select(db.tokenHashes).get();
      expect(tokens.where((t) => t.revoked).map((t) => t.hash), [hashOf(1)]);
    },
  );

  test('items the 120 second overlap sends again change nothing: revoked, removed and collected applied twice', () async {
    final id = (await package()).packageId;
    final changes = Changes.fromJson(
      feed(
        revoked: [hashOf(1)],
        removed: ['r2'],
        collected: [
          {
            'id': 'r3',
            'at': '2026-12-20T09:30:00.000Z',
            'stationName': 'North',
            'staffName': 'Sami',
          },
        ],
        distribution: {'status': 'scheduled', 'lateUntil': '2026-12-22'},
      ),
    );
    await puller.apply(id, changes);
    final once = await snapshot();
    await puller.apply(id, changes);
    expect(await snapshot(), once);

    expect((await recipientData('r2'))['status'], 'removed');
    final r3 = await recipientData('r3');
    expect(r3['status'], 'collected');
    expect(r3['collectedStation'], 'North');
    expect(r3['collectedBy'], 'Sami');
    expect((await recipientData('r0'))['status'], 'waiting');
    expect(jsonDecode((await package()).headerJson)['lateUntil'], '2026-12-22');
  });

  test(
    'a removed recipient stays removed when a collection for it arrives',
    () async {
      final id = (await package()).packageId;
      await puller.apply(id, Changes.fromJson(feed(removed: ['r1'])));
      await puller.apply(
        id,
        Changes.fromJson(
          feed(
            collected: [
              {
                'id': 'r1',
                'at': '2026-12-20T09:30:00.000Z',
                'stationName': 'N',
                'staffName': 'S',
              },
            ],
          ),
        ),
      );
      expect((await recipientData('r1'))['status'], 'removed');
    },
  );

  test('a cursor the server refuses (invalid_cursor) is forgotten, so the next pull starts again instead of repeating the refusal', () async {
    final id = (await package()).packageId;
    await (db.update(db.distributions)..where((t) => t.packageId.equals(id)))
        .write(const DistributionsCompanion(cursor: Value('garbage')));
    server.changesError = ('invalid_cursor', 400);
    await puller.pullAll('c1');
    expect((await package()).cursor, isNull);
  });

  test('a reversed collection puts the family back to waiting, idempotently, and a corrected one in the same answer wins', () async {
    final id = (await package()).packageId;
    Map<String, Object?> collect(String at) => {
      'id': 'r3',
      'at': at,
      'stationName': 'North',
      'staffName': 'Sami',
    };
    await puller.apply(
      id,
      Changes.fromJson(feed(collected: [collect('2026-12-20T09:30:00.000Z')])),
    );
    expect((await recipientData('r3'))['status'], 'collected');
    final reversal = Changes.fromJson(feed(reversed: ['r3'], cursor: 'cur-2'));
    await puller.apply(id, reversal);
    var data = await recipientData('r3');
    expect(data['status'], 'waiting');
    expect(data.containsKey('collectedAt'), isFalse);
    expect(data.containsKey('collectedBy'), isFalse);
    final once = await snapshot();
    await puller.apply(id, reversal); // the overlap window lists it again
    expect(await snapshot(), once);
    // reversed and collected again (corrected): the reversal is applied first, so the family ends collected
    await puller.apply(
      id,
      Changes.fromJson(
        feed(
          reversed: ['r3'],
          collected: [collect('2026-12-20T10:00:00.000Z')],
          cursor: 'cur-3',
        ),
      ),
    );
    data = await recipientData('r3');
    expect(data['status'], 'collected');
    expect(data['collectedAt'], '2026-12-20T10:00:00.000Z');
  });

  test('a reversal does not undo a handover this phone still holds unsent for the same family', () async {
    final id = (await package()).packageId;
    await puller.apply(
      id,
      Changes.fromJson(
        feed(
          collected: [
            {
              'id': 'r3',
              'at': '2026-12-20T09:30:00.000Z',
              'stationName': 'N',
              'staffName': 'S',
            },
          ],
        ),
      ),
    );
    await db.enqueue(
      ownerUserId: 'u1',
      payloadJson: jsonEncode({
        'type': 'collection',
        'collection': {'recipientId': 'r3'},
      }),
    );
    await puller.apply(
      id,
      Changes.fromJson(feed(reversed: ['r3'], cursor: 'cur-2')),
    );
    expect((await recipientData('r3'))['status'], 'collected');
  });

  test('an unknown recipient or hash in the feed is ignored', () async {
    final id = (await package()).packageId;
    final before = await snapshot();
    await puller.apply(
      id,
      Changes.fromJson(
        feed(
          revoked: [hashOf(999)],
          removed: ['nope'],
          collected: [
            {
              'id': 'nope',
              'at': '2026-12-20T09:30:00.000Z',
              'stationName': '',
              'staffName': '',
            },
          ],
        ),
      ),
    );
    expect((await snapshot())[0], before[0]);
    expect((await snapshot())[1], before[1]);
  });

  test('a wipe of the distribution deletes its rows and keeps the queue of handovers', () async {
    await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
    await puller.apply(
      (await package()).packageId,
      Changes.fromJson(feed(wipe: 'distribution')),
    );
    for (final t in [
      'distributions',
      'recipients',
      'token_hashes',
      'people',
      'chunks',
    ]) {
      expect(
        (await db.customSelect('SELECT count(*) AS n FROM $t').getSingle())
            .read<int>('n'),
        0,
        reason: t,
      );
    }
    expect(
      (await db.customSelect('SELECT count(*) AS n FROM queue').getSingle())
          .read<int>('n'),
      1,
    );
    // Again (the overlap): nothing there, nothing breaks.
    await puller.pullAll('c1');
  });

  group('wipe: distribution (plan call 17)', () {
    // The test distribution's id differs from the harness one; queue items are tied to it by payload.
    Future<int> waiting(String status) async {
      final id = await db.enqueue(
        ownerUserId: 'u1',
        payloadJson: jsonEncode({
          'type': 'collection',
          'distributionId': distId,
          'collection': {'id': 'c-1', 'recipientId': 'r1'},
        }),
      );
      await db.setQueueStatus(id, QueueStatus.values.byName(status));
      return id;
    }

    Future<int> packages() async =>
        (await db.select(db.distributions).get()).length;

    test('a closed distribution with a handover still waiting is kept, its status and cursor stored; it goes once the queue is sent', () async {
      final id = await waiting('waiting');
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(
            cursor: 'cur-9',
            distribution: {'status': 'closed'},
            wipe: 'distribution',
          ),
        ),
      );
      expect(await packages(), 1);
      expect(await db.select(db.recipients).get(), isNotEmpty);
      expect((await package()).cursor, 'cur-9');
      expect(jsonDecode((await package()).headerJson)['status'], 'closed');
      expect((await queueRow(db, id)).status, QueueStatus.waiting);

      // The queue was sent. The next feed (or the end of that flush) deletes it.
      await db.setQueueStatus(id, QueueStatus.sent);
      expect(await puller.wiper.settledClosed(), 1);
      expect(await packages(), 0);
    });

    test(
      'a closed distribution with a file not uploaded is kept too',
      () async {
        await db
            .into(db.files)
            .insert(
              FilesCompanion.insert(
                collectionId: 'c-1',
                kind: 'signature',
                path: 'receipts/c-1/signature.png',
                sha256: 'a' * 64,
                size: 3,
                status: FileStatus.ready,
                distributionId: Value(distId),
              ),
            );
        await puller.apply(
          (await package()).packageId,
          Changes.fromJson(
            feed(distribution: {'status': 'cancelled'}, wipe: 'distribution'),
          ),
        );
        expect(await packages(), 1);
      },
    );

    test('a closed distribution whose items are all sent is wiped, the sent rows with it', () async {
      final id = await waiting('sent');
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(distribution: {'status': 'closed'}, wipe: 'distribution'),
        ),
      );
      expect(await packages(), 0);
      expect(
        await (db.select(db.queueItems)..where((t) => t.id.equals(id))).get(),
        isEmpty,
      );
    });

    test('a lockdown (a status that is not closed) wipes at once, and the unsent item is reported as deleted unsent', () async {
      final id = await waiting('waiting');
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(distribution: {'status': 'scheduled'}, wipe: 'distribution'),
        ),
      );
      expect(await packages(), 0);
      expect((await queueRow(db, id)).status, QueueStatus.lost);
    });

    test('wipeReason closed keeps it while something is waiting; wipeReason lockdown tries one flush, then wipes at once even though its status is closed', () async {
      final id = await waiting('waiting');
      var flushes = 0;
      puller.beforeLockdownWipe = () async => flushes++;
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(
            distribution: {'status': 'closed'},
            wipe: 'distribution',
            wipeReason: 'closed',
          ),
        ),
      );
      expect(await packages(), 1);
      expect(flushes, 0);

      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(
            distribution: {'status': 'closed'},
            wipe: 'distribution',
            wipeReason: 'lockdown',
          ),
        ),
      );
      expect(flushes, 1);
      expect(await packages(), 0);
      expect((await queueRow(db, id)).status, QueueStatus.lost);
    });

    test('a lockdown flush that sends the item leaves nothing lost', () async {
      final id = await waiting('waiting');
      puller.beforeLockdownWipe = () async =>
          db.setQueueStatus(id, QueueStatus.sent);
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(
            distribution: {'status': 'closed'},
            wipe: 'distribution',
            wipeReason: 'lockdown',
          ),
        ),
      );
      expect(await packages(), 0);
      expect(
        await (db.select(db.queueItems)..where((t) => t.id.equals(id))).get(),
        isEmpty,
      );
    });

    test('a refused handover keeps a closed distribution (a person can still see it)', () async {
      await waiting('rejected');
      await puller.apply(
        (await package()).packageId,
        Changes.fromJson(
          feed(distribution: {'status': 'closed'}, wipe: 'distribution'),
        ),
      );
      expect(await packages(), 1);
    });
  });

  test('afterPull runs after a round that reached the server, not after one that did not', () async {
    var after = 0;
    puller.afterPull = () async => after++;
    server.changes = (_) => feed();
    await puller.pullAll('c1');
    expect(after, 1);
    server.offline = true;
    await puller.pullAll('c1');
    expect(after, 1);
  });

  test(
    'a pull sends the stored cursor, keeps the new one and applies what came',
    () async {
      server.changes = (since) => since == null
          ? feed(cursor: 'cur-1', revoked: [hashOf(2)])
          : feed(cursor: 'cur-2', revoked: [hashOf(2)]);
      expect(await puller.pullAll('c1'), isTrue);
      expect(server.sinceSeen, [null]);
      expect((await package()).cursor, 'cur-1');
      expect((await package()).lastPulledAt!.toUtc(), now);
      final first = await snapshot();

      expect(await puller.pullAll('c1'), isTrue);
      expect(server.sinceSeen, [null, 'cur-1']);
      expect((await package()).cursor, 'cur-2');
      // The second answer repeats the first one's revocation: the data is the same.
      expect((await snapshot())[1], first[1]);
      expect(
        (await db.select(db.tokenHashes).get()).where((t) => t.revoked).length,
        1,
      );
    },
  );

  test('offline the pull changes nothing and says so; a package still downloading is not pulled', () async {
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: 'unfinished',
            headerJson: '{}',
            manifestJson: jsonEncode(server.manifest().toJson()),
          ),
        );
    server.changes = (_) => feed();
    expect(await puller.pullAll('c1'), isTrue);
    expect(
      server.sinceSeen,
      hasLength(1),
      reason: 'only the activated package asks',
    );

    server.offline = true;
    final before = await snapshot();
    expect(await puller.pullAll('c1'), isFalse);
    expect(await snapshot(), before);
  });

  test('every pull round first retries the complete calls the server has not heard', () async {
    final d = Downloader(
      api: server.api(),
      db: db,
      publicKey: server.publicKey,
    );
    puller.beforePull = d.completePending;
    server.changes = (_) => feed();
    await db
        .update(db.distributions)
        .write(const DistributionsCompanion(completedAt: Value(null)));
    expect(server.completes, 1);
    await puller.pullAll('c1');
    expect(server.completes, 2);
    expect((await package()).completedAt, isNotNull);
  });

  test('it pulls on an interval until stopped', () async {
    final counting = _CountingPuller(
      api: server.api(),
      db: db,
      wiper: Wiper(db: db, filesDir: () async => Directory.systemTemp),
    );
    final sync = HubSession(
      pull: (country) => unawaited(counting.pullAll(country)),
    );
    sync.start('c1', const Duration(milliseconds: 30));
    await Future<void>.delayed(const Duration(milliseconds: 150));
    await sync.stop();
    final n = counting.pulls;
    expect(n, greaterThanOrEqualTo(3));
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(counting.pulls, n);
  });
}

/// Task 14: the screens reload when a pull changed something, and the connection state follows the pulls.
void changeSignalTests() {
  group('change signals', () {
    late AppDatabase db;
    late FakeServer server;
    late ChangesPuller puller;

    setUp(() async {
      final now = DateTime.utc(2026, 12, 20, 9);
      db = AppDatabase(NativeDatabase.memory());
      server = FakeServer(chunks: 1, perChunk: 2);
      await Downloader(
        api: server.api(),
        db: db,
        publicKey: server.publicKey,
        clock: () => now,
      ).download(
        distId,
        countryId: 'c1',
        header: {'id': distId, 'date': '2026-12-20', 'status': 'scheduled'},
      );
      puller = ChangesPuller(
        api: server.api(),
        db: db,
        wiper: Wiper(db: db, filesDir: () async => Directory.systemTemp),
        clock: () => now,
      );
    });
    tearDown(() => db.close());

    Map<String, Object?> feed({
      List<String> removed = const [],
      Map<String, Object?>? distribution,
    }) => {
      'cursor': 'c',
      'revokedHashes': <String>[],
      'removedRecipientIds': removed,
      'collectedRecipientIds': <Object?>[],
      'distribution': ?distribution,
    };

    test(
      'the revision moves when something changed, not for the same feed again',
      () async {
        final id = (await db.select(db.distributions).getSingle()).packageId;
        final seen = <int>[];
        puller.revision.addListener(() => seen.add(puller.revision.value));
        final changes = Changes.fromJson(feed(removed: ['r1']));
        await puller.apply(id, changes);
        expect(seen, [1]);
        // The 120 second overlap sends it again: the rows stay as they are, so nothing needs reloading.
        await puller.apply(id, changes);
        expect(seen, [1]);
        await puller.apply(
          id,
          Changes.fromJson(feed(distribution: {'status': 'closed'})),
        );
        expect(seen, [1, 2]);
      },
    );

    test('reachability is reported after a pull that reached the server, and when it could not', () async {
      final reports = <bool>[];
      puller.onReachable = reports.add;
      server.changes = (_) => feed();
      await puller.pullAll('c1');
      server.offline = true;
      await puller.pullAll('c1');
      expect(reports, [true, false]);
    });

    test('with no downloaded distribution nothing is reported (the server was not asked)', () async {
      await db.delete(db.distributions).go();
      final reports = <bool>[];
      puller.onReachable = reports.add;
      await puller.pullAll('c1');
      expect(reports, isEmpty);
    });
  });
}
