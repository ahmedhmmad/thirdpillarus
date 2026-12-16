import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/data/key_store.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

Future<int> count(AppDatabase db, String table) async =>
    (await db.customSelect('SELECT count(*) AS n FROM $table').getSingle())
        .read<int>('n');

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late Wiper wiper;
  late DateTime phoneNow;
  late List<http.Request> posts;
  var changed = 0;

  setUp(() async {
    h = ScanHarness();
    phoneNow = DateTime.utc(2026, 12, 21, 9);
    posts = [];
    changed = 0;
    await signInAs(h.db);
    h.handler = (r) async {
      if (r.url.path == '/api/field/devices/wiped') posts.add(r);
      return http.Response('{"ok":true}', 200);
    };
    wiper = Wiper(
      db: h.db,
      filesDir: () async => h.filesRoot,
      keys: KeyStore(),
      api: h.api,
      clock: () => phoneNow,
      onChanged: () => changed++,
    );
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima')],
    );
  });
  tearDown(() => h.close());

  File receipt(int n) =>
      File('${h.filesRoot.path}/receipts/${uuid(n)}/signature.png');

  group('one distribution', () {
    test('deletes its rows, its receipt files (rows and bytes) and its sent items; another distribution stays', () async {
      await h.seed(
        distribution: otherDId,
        recipients: [recipientJson(id: 'r2', name: 'Layla', ref: 'TP-2')],
      );
      final sent = await queueHandover(h.db, n: 1);
      await h.db.setQueueStatus(sent, QueueStatus.sent);
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(1),
        status: FileStatus.uploaded,
        distribution: dId,
      );
      // An online handover: no queue row, only its file.
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(2),
        status: FileStatus.uploaded,
        distribution: dId,
      );
      await queueHandover(h.db, n: 3, distribution: otherDId);
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(3),
        status: FileStatus.pendingHandover,
        distribution: otherDId,
      );

      final lost = await wiper.distribution(dId);

      expect(lost, 0);
      expect(receipt(1).existsSync(), isFalse);
      expect(receipt(2).existsSync(), isFalse);
      expect(
        Directory('${h.filesRoot.path}/receipts/${uuid(1)}').existsSync(),
        isFalse,
      );
      expect(receipt(3).existsSync(), isTrue);
      expect(await count(h.db, 'recipients'), 1);
      expect(await count(h.db, 'distributions'), 1);
      expect(await count(h.db, 'files'), 1);
      expect(await count(h.db, 'queue'), 1, reason: 'the sent one is gone');
      expect(changed, 1);
    });

    test('unsent items become lost stubs with nothing of the family', () async {
      final waiting = await queueHandover(h.db, n: 1);
      final refused = await queueHandover(h.db, n: 2);
      await h.db.setQueueStatus(refused, QueueStatus.rejected);
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(1),
        status: FileStatus.pendingHandover,
        distribution: dId,
      );

      expect(await wiper.distribution(dId), 2);

      for (final id in [waiting, refused]) {
        final row = await queueRow(h.db, id);
        expect(row.status, QueueStatus.lost);
        final payload = jsonDecode(row.payloadJson) as Map<String, dynamic>;
        expect(payload['distributionId'], dId);
        expect(payload['stationName'], 'Hall A');
        expect(row.payloadJson, isNot(contains('r1')));
        expect(row.payloadJson, isNot(contains('collectedByPersonId')));
      }
      expect(receipt(1).existsSync(), isFalse);
      expect(await count(h.db, 'files'), 0);
      // A second wipe keeps the stubs.
      expect(await wiper.distribution(dId), 0);
      expect(await count(h.db, 'queue'), 2);
    });

    test(
      'settled: waiting or refused items, or a file not uploaded, keep it',
      () async {
        expect(await wiper.isSettled(dId), isTrue);
        final id = await queueHandover(h.db, n: 1);
        expect(await wiper.isSettled(dId), isFalse);
        await h.db.setQueueStatus(id, QueueStatus.rejected);
        expect(await wiper.isSettled(dId), isFalse);
        await h.db.setQueueStatus(id, QueueStatus.sent);
        expect(await wiper.isSettled(dId), isTrue);
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(1),
          status: FileStatus.ready,
          distribution: dId,
        );
        expect(await wiper.isSettled(dId), isFalse);
        // Files of rows from before schema 6 are found through their handover.
        await (h.db.update(h.db.files))
            .write(const FilesCompanion(status: Value(FileStatus.uploaded)));
        expect(await wiper.isSettled(dId), isTrue);
      },
    );

    test('settledClosed deletes a closed distribution once nothing is open, and only then', () async {
      await h.db.customStatement(
        "UPDATE distributions SET header_json = replace(header_json, '\"scheduled\"', '\"closed\"')",
      );
      final id = await queueHandover(h.db, n: 1);
      expect(await wiper.settledClosed(), 0);
      expect(await count(h.db, 'distributions'), 1);
      await h.db.setQueueStatus(id, QueueStatus.sent);
      expect(await wiper.settledClosed(), 1);
      expect(await count(h.db, 'distributions'), 0);
    });
  });

  group('14 days after the date (header date 2026-12-20)', () {
    test('by the phone clock: 13 days keeps it, 14 days wipes it, waiting items or not', () async {
      final id = await queueHandover(h.db, n: 1);
      phoneNow = DateTime.utc(2027, 1, 2, 12); // 13 days
      expect(await wiper.wipeExpired(), 0);
      expect(await count(h.db, 'distributions'), 1);

      phoneNow = DateTime.utc(2027, 1, 3, 1); // 14 days
      expect(await wiper.wipeExpired(), 1, reason: 'one unsent item lost');
      expect(await count(h.db, 'distributions'), 0);
      expect((await queueRow(h.db, id)).status, QueueStatus.lost);
    });

    test('a phone clock set a year back: the server date from the last contact still wipes it', () async {
      await queueHandover(h.db, n: 1);
      phoneNow = DateTime.utc(2025, 12, 21);
      expect(await wiper.wipeExpired(now: phoneNow), 0);
      expect(await count(h.db, 'distributions'), 1);

      final lost = await wiper.wipeExpired(
        now: phoneNow,
        serverDate: DateTime.utc(2027, 1, 4, 8),
      );
      expect(lost, 1);
      expect(await count(h.db, 'distributions'), 0);
    });

    test('a server date that is not 14 days on keeps it', () async {
      expect(
        await wiper.expired(
          now: DateTime.utc(2025, 12, 21),
          serverDate: DateTime.utc(2027, 1, 2, 23),
        ),
        isEmpty,
      );
    });
  });

  group('everything', () {
    Future<void> fill() async {
      await h.db.saveSession(
        userId: 'u1',
        name: 'Amina',
        token: 'tok-u1',
        lastOnlineContact: phoneNow,
        countryId: 'c1',
      );
      await queueHandover(h.db, n: 1);
      final sent = await queueHandover(h.db, n: 2);
      await h.db.setQueueStatus(sent, QueueStatus.sent);
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(1),
        status: FileStatus.pendingHandover,
        distribution: dId,
      );
    }

    test('deletes every row, the receipts, the session and the database key; keeps the device id', () async {
      final store = KeyStore();
      final oldKey = await store.databaseKey();
      await const FlutterSecureStorage().write(
        key: 'bms_field_device_id',
        value: 'dev-1',
      );
      await fill();
      String? rekeyedTo;
      wiper = Wiper(
        db: h.db,
        filesDir: () async => h.filesRoot,
        keys: store,
        api: h.api,
        rekey: (k) async => rekeyedTo = k,
      );

      final report = await wiper.all(reason: WipeReason.signOut);

      expect(report.lost, 1);
      for (final t in [
        'distributions',
        'chunks',
        'recipients',
        'token_hashes',
        'people',
        'queue',
        'files',
        'session',
      ]) {
        expect(await count(h.db, t), 0, reason: t);
      }
      expect(Directory('${h.filesRoot.path}/receipts').existsSync(), isFalse);
      final newKey = await store.databaseKey();
      expect(newKey, isNot(oldKey));
      expect(rekeyedTo, newKey);
      expect(
        await const FlutterSecureStorage().read(key: 'bms_field_database_key'),
        newKey,
      );
      expect(
        await const FlutterSecureStorage().read(key: 'bms_field_device_id'),
        'dev-1',
      );
      expect(posts, isEmpty, reason: 'a sign-out is not a wipe order');
      expect(report.confirmed, isFalse);
    });

    test('a failed re-encryption leaves the old key', () async {
      final store = KeyStore();
      final oldKey = await store.databaseKey();
      wiper = Wiper(
        db: h.db,
        filesDir: () async => h.filesRoot,
        keys: store,
        rekey: (k) async => throw StateError('disk full'),
      );
      await expectLater(
        wiper.all(reason: WipeReason.signOut),
        throwsA(isA<StateError>()),
      );
      expect(await KeyStore().databaseKey(), oldKey);
    });

    test('a revoked or ordered phone tells the server afterwards, with the session token it had', () async {
      await fill();
      final report = await wiper.all(reason: WipeReason.deviceRevoked);
      expect(report.confirmed, isTrue);
      expect(posts, hasLength(1));
      expect(posts.single.headers['Authorization'], 'Bearer tok-u1');
      expect(posts.single.headers['X-Device-Id'], isNotEmpty);
      expect(await count(h.db, 'session'), 0);
    });

    test(
      'offline, the wipe still happens and says the server was not told',
      () async {
        await fill();
        h.offline = true;
        final report = await wiper.all(reason: WipeReason.deviceWipe);
        expect(report.confirmed, isFalse);
        expect(await count(h.db, 'queue'), 0);
      },
    );

    test('unsent counts waiting, refused and files not uploaded', () async {
      await fill();
      final refused = await queueHandover(h.db, n: 3);
      await h.db.setQueueStatus(refused, QueueStatus.rejected);
      final u = await wiper.unsent();
      expect((u.waiting, u.rejected, u.files), (1, 1, 1));
      expect(u.total, 3);
      expect(u.canSend, isTrue);
    });
  });
}
