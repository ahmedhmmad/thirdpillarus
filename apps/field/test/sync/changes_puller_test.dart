import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/sync/changes_puller.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';

class _CountingPuller extends ChangesPuller {
  _CountingPuller({required super.api, required super.db});
  int pulls = 0;
  @override
  Future<bool> pullAll(String countryId) async {
    pulls++;
    return true;
  }
}

void main() {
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
    puller = ChangesPuller(api: server.api(), db: db, clock: () => now);
  });
  tearDown(() => db.close());

  Map<String, Object?> feed({
    String cursor = 'cur-1',
    List<String> revoked = const [],
    List<String> removed = const [],
    List<Map<String, Object?>> collected = const [],
    Map<String, Object?>? distribution,
    String? wipe,
  }) => {
    'cursor': cursor,
    'revokedHashes': revoked,
    'removedRecipientIds': removed,
    'collectedRecipientIds': collected,
    'distribution': ?distribution,
    'wipe': ?wipe,
  };

  Future<DistributionRow> package() => db.select(db.distributions).getSingle();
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
    final counting = _CountingPuller(api: server.api(), db: db);
    counting.start(
      interval: const Duration(milliseconds: 30),
      countryId: () => 'c1',
    );
    await Future<void>.delayed(const Duration(milliseconds: 150));
    counting.stop();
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
      puller = ChangesPuller(api: server.api(), db: db, clock: () => now);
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
