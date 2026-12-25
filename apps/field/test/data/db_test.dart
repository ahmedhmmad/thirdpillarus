import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/data/key_store.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqlite3/sqlite3.dart' as sqlite;

/// The encryption tests need a SQLCipher build. The pubspec hook selects it everywhere except Windows (see the
/// comment there); Linux CI has it. Without it those tests skip with this reason, never pass silently.
final bool cipherLoaded = sqlite.sqlite3
    .openInMemory()
    .select('PRAGMA cipher_version')
    .isNotEmpty;
const noCipher =
    'SQLCipher is not loaded on this host (Windows uses plain SQLite); the CI job runs this test.';

void main() {
  setUpAll(
    () => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true,
  ); // reopening the same file is the point

  late Directory dir;
  late KeyStore keys;

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    keys = KeyStore();
    dir = Directory.systemTemp.createTempSync('bms_field_db');
  });
  tearDown(() => dir.deleteSync(recursive: true));

  File dbFile() => File('${dir.path}/bms.db');

  test(
    'in CI SQLCipher must be loaded, so the encryption tests cannot skip there',
    () {
      if (Platform.environment['CI'] == 'true') {
        expect(cipherLoaded, isTrue, reason: noCipher);
      }
    },
  );

  test(
    'the key is made once: the same across two reads, different after reset',
    () async {
      final first = await keys.databaseKey();
      expect(first, matches(RegExp(r'^[0-9a-f]{64}$')));
      expect(await KeyStore().databaseKey(), first);
      await keys.reset();
      expect(await keys.databaseKey(), isNot(first));
    },
  );

  test(
    'opening without SQLCipher is refused, never a silent plain database',
    () async {
      if (cipherLoaded) return;
      await expectLater(
        openDatabase(keyStore: keys, file: dbFile()),
        throwsA(isA<StateError>()),
      );
    },
  );

  test('the database file cannot be read without the key', () async {
    final db = await openDatabase(keyStore: keys, file: dbFile());
    await db.enqueue(
      payloadJson: '{"secret":"family card 1"}',
      ownerUserId: 'u1',
    );
    await db.close();

    final raw = sqlite.sqlite3.open(dbFile().path);
    addTearDown(raw.close);
    expect(
      () => raw.select('SELECT count(*) FROM sqlite_master'),
      throwsA(isA<sqlite.SqliteException>()),
    );
    expect(
      String.fromCharCodes(dbFile().readAsBytesSync()),
      isNot(contains('family card 1')),
    );

    // And with a wrong key.
    await keys.reset();
    await expectLater(
      openDatabase(keyStore: keys, file: dbFile()),
      throwsA(anything),
    );
  }, skip: cipherLoaded ? false : noCipher);

  test('SQLCipher reports its version when it is loaded', () {
    final raw = sqlite.sqlite3.openInMemory();
    addTearDown(raw.close);
    expect(raw.select('PRAGMA cipher_version'), isNotEmpty);
  }, skip: cipherLoaded ? false : noCipher);

  group('on any SQLite', () {
    Future<AppDatabase> open() => openDatabase(
      keyStore: keys,
      file: dbFile(),
      requireCipher: cipherLoaded,
    );

    test(
      'the queue keeps its items across a close and reopen, per owner',
      () async {
        var db = await open();
        final a = await db.enqueue(
          payloadJson: '{"kind":"collection"}',
          ownerUserId: 'u1',
        );
        await db.enqueue(payloadJson: '{"kind":"denial"}', ownerUserId: 'u2');
        await db.close();

        db = await open();
        addTearDown(db.close);
        final mine = await db.queueFor('u1');
        expect(mine, hasLength(1));
        expect(mine.single.id, a);
        expect(mine.single.status, QueueStatus.waiting);
        expect(mine.single.attempts, 0);
        expect(await db.queueFor('u2'), hasLength(1));
      },
    );

    test(
      'a queue item moves waiting -> sent or rejected and counts attempts',
      () async {
        final db = await open();
        addTearDown(db.close);
        final id = await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
        await db.recordAttempt(id);
        await db.recordAttempt(id);
        await db.setQueueStatus(id, QueueStatus.rejected);
        final item = (await db.queueFor('u1')).single;
        expect(item.attempts, 2);
        expect(item.status, QueueStatus.rejected);
        expect(await db.queueFor('u1', status: QueueStatus.waiting), isEmpty);
      },
    );

    test('the session is one row: saved, replaced, cleared', () async {
      final db = await open();
      addTearDown(db.close);
      expect(await db.currentSession(), isNull);
      await db.saveSession(
        userId: 'u1',
        name: 'Mona',
        token: 't1',
        lastOnlineContact: DateTime.utc(2026, 12, 1),
      );
      await db.saveSession(
        userId: 'u2',
        name: 'Sami',
        token: 't2',
        lastOnlineContact: DateTime.utc(2026, 12, 2),
      );
      final s = (await db.currentSession())!;
      expect((s.userId, s.name, s.token), ('u2', 'Sami', 't2'));
      await db.clearSession();
      expect(await db.currentSession(), isNull);
    });

    test(
      'the token of an ended session is kept until the next completed sign-in',
      () async {
        final db = await open();
        addTearDown(db.close);
        expect(await db.keptToken(), isNull);
        await db.saveSession(userId: 'u1', name: 'Mona', token: 't1');
        await db.endSession();
        expect(await db.currentSession(), isNull);
        expect(await db.keptToken(), (userId: 'u1', token: 't1'));

        // With no session there is nothing newer to keep.
        await db.endSession();
        expect(await db.keptToken(), (userId: 'u1', token: 't1'));

        await db.keepToken('u2', 't2');
        expect(await db.keptToken(), (userId: 'u2', token: 't2'));

        await db.saveSession(userId: 'u2', name: 'Sami', token: 't3');
        expect(await db.keptToken(), isNull);
      },
    );

    test('every table of the plan exists', () async {
      final db = await open();
      addTearDown(db.close);
      final rows = await db
          .customSelect("SELECT name FROM sqlite_master WHERE type = 'table'")
          .get();
      expect(
        rows.map((r) => r.read<String>('name')),
        containsAll([
          'distributions',
          'chunks',
          'recipients',
          'token_hashes',
          'people',
          'queue',
          'files',
          'session',
          'intake_kits',
          'intake_drafts',
        ]),
      );
    });
  });
}
