import 'dart:convert';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/l10n/app_localizations_en.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/fake_server.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late FakeServer server;
  late Downloader downloader;
  final header = {
    'id': distId,
    'title': 'Winter aid',
    'date': '2026-12-20',
    'status': 'scheduled',
  };

  setUp(() {
    db = AppDatabase(NativeDatabase.memory());
    server = FakeServer();
    downloader = Downloader(
      api: server.api(),
      db: db,
      publicKey: server.publicKey,
      clock: () => DateTime.utc(2026, 12, 20, 9),
    );
  });
  tearDown(() => db.close());

  Future<void> run({DownloadProgress? onProgress}) => downloader.download(
    distId,
    countryId: 'c1',
    header: header,
    onProgress: onProgress,
  );

  Future<int> count(String table) async =>
      (await db.customSelect('SELECT count(*) AS n FROM $table').getSingle())
          .read<int>('n');

  test(
    'activation keeps the signed roster after removing raw chunks',
    () async {
      final first =
          jsonDecode(utf8.decode(server.bodies.first)) as Map<String, dynamic>;
      first['hubApprovals'] = [
        {'deviceId': 'scanner', 'supervisorId': 'lead'},
      ];
      first['hubStaff'] = [
        {'id': 'worker', 'name': 'Worker'},
      ];
      final hub = {
        'deviceId': '00000000-0000-4000-8000-000000000002',
        'fingerprint': 'a' * 64,
      };
      first['hub'] = hub;
      first['hubState'] = 'ready';
      first['attachments'] = true;
      first['heldReview'] = true;
      first['assistanceProgramId'] = '00000000-0000-4000-8000-000000000009';
      first['supervisors'] = [
        {'id': 'lead', 'name': 'Manager'},
      ];
      first['fieldPolicy'] = {
        'hubRequired': true,
        'supervisorPinRequired': false,
      };
      server.bodies[0] = utf8.encode(jsonEncode(first));
      await run();
      final row = await db.select(db.distributions).getSingle();
      expect(jsonDecode(row.manifestJson)['hubStaff'], {'worker': 'Worker'});
      expect(jsonDecode(row.manifestJson)['hub'], hub);
      expect(jsonDecode(row.manifestJson)['hubState'], 'ready');
      expect(jsonDecode(row.manifestJson)['attachments'], true);
      expect(jsonDecode(row.manifestJson)['heldReview'], true);
      expect(
        jsonDecode(row.manifestJson)['assistanceProgramId'],
        first['assistanceProgramId'],
      );
      expect(jsonDecode(row.manifestJson)['supervisors'], {'lead': 'Manager'});
      expect(jsonDecode(row.manifestJson)['hubApprovals'], [
        {'deviceId': 'scanner', 'supervisorId': 'lead'},
      ]);
      expect(jsonDecode(row.manifestJson)['fieldPolicy'], first['fieldPolicy']);
      expect(await count('chunks'), 0);
    },
  );

  test('a download cut after chunk 7 of 10 and restarted fetches only chunks 8 to 10', () async {
    server.cutAfter = 7;
    await expectLater(run(), throwsA(isA<ApiUnreachable>()));
    expect(server.requested, [0, 1, 2, 3, 4, 5, 6]);
    expect(await count('chunks'), 7);

    server.cutAfter = null;
    server.requested.clear();
    server.headersSeen.clear();
    final seen = <(int, int)>[];
    // The user switched countries while the download was interrupted.
    await downloader.download(
      distId,
      countryId: 'c2',
      header: header,
      onProgress: (d, t) => seen.add((d, t)),
    );
    expect(server.headersSeen, isNotEmpty);
    expect(server.headersSeen.every((h) => h['x-country-id'] == 'c1'), isTrue);

    expect(server.requested, [7, 8, 9]);
    expect(
      server.packagePosts,
      1,
      reason: 'the verified manifest is reused, no new package is asked for',
    );
    expect(seen.first, (7, 10));
    expect(seen.last, (10, 10));
    expect(server.completes, 1);
    expect(await count('recipients'), 20);
    expect(await count('token_hashes'), 20);
    expect(await count('people'), 20);
    final row = await db.select(db.distributions).getSingle();
    expect(row.countryId, 'c1');
    expect(row.activatedAt, isNotNull);
    expect(await count('chunks'), 0, reason: 'unpacked chunks are not kept');
  });

  test('every request names the country', () async {
    await run();
    expect(server.headersSeen, isNotEmpty);
    expect(server.headersSeen.every((h) => h['x-country-id'] == 'c1'), isTrue);
  });

  test(
    'a chunk with a wrong hash is fetched again and then accepted',
    () async {
      server.wrongHash[3] = 1;
      await run();
      expect(server.requested.where((i) => i == 3).length, 2);
      expect(
        (await db.select(db.distributions).getSingle()).activatedAt,
        isNotNull,
      );
    },
  );

  test('a chunk that stays wrong stops after the tries with the chunks before it kept, and a later try resumes at it', () async {
    server.wrongHash[4] = 99;
    await expectLater(
      run(),
      throwsA(isA<ChunkCorrupt>().having((e) => e.index, 'index', 4)),
    );
    expect(
      server.requested.where((i) => i == 4).length,
      1 + Downloader.hashRetries,
    );
    expect(await count('chunks'), 4);
    expect((await db.select(db.distributions).getSingle()).activatedAt, isNull);
    expect(await count('recipients'), 0);

    server.wrongHash.clear();
    server.requested.clear();
    await run();
    expect(server.requested, [4, 5, 6, 7, 8, 9]);
    expect(server.packagePosts, 1);
  });

  test('the chunk is stored and hashed as the exact bytes served, not as decoded and encoded again', () async {
    server.cutAfter = 1;
    await expectLater(run(), throwsA(isA<ApiUnreachable>()));
    final stored = await db.select(db.chunks).getSingle();
    expect(stored.body, server.bodies[0]);
    // Decoding and encoding this chunk again would change its bytes, so it could not match the manifest hash.
    expect(
      sha(utf8.encode(jsonEncode(jsonDecode(utf8.decode(server.bodies[0]))))),
      isNot(sha(server.bodies[0])),
    );
  });

  test('a manifest with a bad signature is discarded: nothing is stored and the message says it could not be verified', () async {
    server.badSignature = true;
    await expectLater(run(), throwsA(isA<ManifestNotVerified>()));
    expect(server.requested, isEmpty);
    expect(await count('distributions'), 0);
    expect(await count('chunks'), 0);
    expect(
      AppLocalizationsEn().field_download_notVerified,
      contains('could not be verified'),
    );
  });

  test('a manifest signed by another key, or for another distribution, is discarded', () async {
    final other = Downloader(
      api: server.api(),
      db: db,
      publicKey: FakeServer().publicKey,
    );
    await expectLater(
      other.download(distId, countryId: 'c1', header: header),
      throwsA(isA<ManifestNotVerified>()),
    );
    expect(await count('distributions'), 0);

    server.answerAs = '44444444-4444-4444-8444-444444444444';
    await expectLater(run(), throwsA(isA<ManifestNotVerified>()));
    expect(await count('distributions'), 0);
  });

  test('the distribution is not usable before activation, and is once every chunk is in', () async {
    server.cutAfter = 9;
    await expectLater(run(), throwsA(isA<ApiUnreachable>()));
    final cut = await db.select(db.distributions).getSingle();
    expect(cut.activatedAt, isNull);
    expect(
      await count('recipients'),
      0,
      reason: 'nothing is unpacked before activation',
    );
    expect(
      await latestDistributionEnd(db),
      isNull,
      reason: 'a package still downloading opens nothing offline',
    );

    server.cutAfter = null;
    await run();
    expect(await count('recipients'), 20);
    expect(await latestDistributionEnd(db), DateTime(2026, 12, 21));
  });

  test('a chunk that matches its hash but is not a package chunk activates nothing', () async {
    server.bodies[5] = utf8
        .encode('{"index": 5, "recipients": "none"}')
        .buffer
        .asUint8List();
    await expectLater(
      run(),
      throwsA(isA<ChunkCorrupt>().having((e) => e.index, 'index', 5)),
    );
    expect(await count('recipients'), 0);
    // nothing is activated, and the unreadable package is gone (see the next test)
    expect(await count('distributions'), 0);
  });

  test('a malformed chunk drops the whole package, so the next download starts clean and can succeed', () async {
    final good = server.bodies[5];
    server.bodies[5] = utf8
        .encode('{"index": 5, "recipients": "none"}')
        .buffer
        .asUint8List();
    await expectLater(run(), throwsA(isA<ChunkCorrupt>()));
    expect(await count('distributions'), 0);
    expect(await count('chunks'), 0);
    // the server repaired it: a fresh package is asked for (not the cut one resumed) and activates
    server.bodies[5] = good;
    await run();
    expect(server.packagePosts, 2);
    expect(await count('recipients'), 20);
    expect(
      (await db.select(db.distributions).getSingle()).activatedAt,
      isNotNull,
    );
  });

  test('downloading again replaces the earlier package and never touches the queue of handovers', () async {
    await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
    await run();
    final first = await db.select(db.distributions).getSingle();
    server.packageId = '55555555-5555-4555-8555-555555555555';
    await run();
    final rows = await db.select(db.distributions).get();
    expect(rows.map((r) => r.packageId), [server.packageId]);
    expect(rows.single.packageId, isNot(first.packageId));
    expect(await count('recipients'), 20);
    expect(await count('queue'), 1);
  });

  test('a package the server no longer has is dropped so the next try asks for a new one', () async {
    server.cutAfter = 3;
    await expectLater(run(), throwsA(isA<ApiUnreachable>()));
    server.cutAfter = null;
    server.chunkError = 'package_expired';
    await expectLater(run(), throwsA(isA<ApiError>()));
    expect(await count('distributions'), 0);
    expect(await count('chunks'), 0);
    server.chunkError = null;
    await run();
    expect(server.packagePosts, 2);
  });

  test(
    'two calls for the same distribution at once share one download',
    () async {
      await Future.wait([run(), run()]);
      expect(server.packagePosts, 1);
    },
  );

  group('telling the server the package is complete', () {
    Future<DistributionRow> row() => db.select(db.distributions).getSingle();

    test('offline after activation: the download still succeeds, the package is Ready, and a later try clears the marker', () async {
      server.completeOffline = true;
      await run();
      expect((await row()).activatedAt, isNotNull);
      expect(
        (await row()).completedAt,
        isNull,
        reason: 'the server has not heard yet',
      );
      expect(server.completes, 0);

      await downloader.completePending('c1');
      expect((await row()).completedAt, isNull, reason: 'still offline');

      server.completeOffline = false;
      server.headersSeen.clear();
      await downloader.completePending('c2');
      expect(server.headersSeen.single['x-country-id'], 'c1');
      expect(server.completes, 1);
      expect((await row()).completedAt, isNotNull);

      await downloader.completePending('c1');
      expect(server.completes, 1, reason: 'nothing left to tell');
    });

    test('completePending stops at the first package that gets no answer, instead of trying every one', () async {
      server.completeOffline = true;
      await run();
      final first = await row();
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: 'other-package',
              headerJson: first.headerJson,
              manifestJson: first.manifestJson.replaceFirst(
                first.packageId,
                'other-package',
              ),
              activatedAt: Value(first.activatedAt),
            ),
          );
      server.completeAttempts = 0;
      await downloader.completePending('c1');
      expect(server.completeAttempts, 1);
    });

    test('complete waits only the short online timeout: a slow server leaves it for the next try, and does not hold the pull', () async {
      final api = server.api()..timeout = const Duration(milliseconds: 30);
      final slow = Downloader(
        api: api,
        db: db,
        publicKey: server.publicKey,
        clock: () => DateTime.utc(2026, 12, 20, 9),
      );
      server.completeOffline = true;
      await run();
      server.completeOffline = false;
      server.completeDelay = const Duration(milliseconds: 300);
      await slow.completePending('c1');
      expect((await row()).completedAt, isNull);
    });

    test('a refusal after activation is not a failure of the download: no error, Ready, retried later', () async {
      server.completeError = ('internal_error', 500);
      await run(); // does not throw
      expect((await row()).activatedAt, isNotNull);
      expect((await row()).completedAt, isNull);

      server.completeError = null;
      await downloader.completePending('c1');
      expect((await row()).completedAt, isNotNull);
    });

    test('an expired or unknown package at complete time ends the retries; the package stays Ready until it is out of date', () async {
      server.completeError = ('package_expired', 409);
      await run();
      expect((await row()).activatedAt, isNotNull);
      expect(
        (await row()).completedAt,
        isNotNull,
        reason: 'it can never be completed, so it is not asked again',
      );
    });

    test('a package activated but never completed (app killed) is told on the next round', () async {
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: server.packageId,
              headerJson: '{}',
              manifestJson: jsonEncode(server.manifest().toJson()),
              activatedAt: Value(DateTime.utc(2026, 12, 20, 9)),
            ),
          );
      await downloader.completePending('c1');
      expect(server.completes, 1);
      expect((await row()).completedAt, isNotNull);
    });
  });
}
