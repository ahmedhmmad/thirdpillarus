import 'dart:convert';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/l10n/app_localizations_en.dart';
import 'package:bms_field/sync/downloader.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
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

  test('a download cut after chunk 7 of 10 and restarted fetches only chunks 8 to 10', () async {
    server.cutAfter = 7;
    await expectLater(run(), throwsA(isA<ApiUnreachable>()));
    expect(server.requested, [0, 1, 2, 3, 4, 5, 6]);
    expect(await count('chunks'), 7);

    server.cutAfter = null;
    server.requested.clear();
    final seen = <(int, int)>[];
    await run(onProgress: (d, t) => seen.add((d, t)));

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
    expect((await db.select(db.distributions).getSingle()).activatedAt, isNull);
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
}
