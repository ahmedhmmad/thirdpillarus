import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void createV7Packages(void Function(String) execute) {
  execute(
    'CREATE TABLE distributions (package_id TEXT PRIMARY KEY, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, activated_at INTEGER, completed_at INTEGER, last_pulled_at INTEGER, cursor TEXT)',
  );
}

/// The tables an upgrade from [version] alters, as that version had them.
void createVersion(void Function(String) execute, int version) {
  String since(int v, String column) => version >= v ? ', $column' : '';
  execute(
    'CREATE TABLE people (id TEXT NOT NULL, recipient_id TEXT NOT NULL, name TEXT NOT NULL, thumbnail BLOB NULL, PRIMARY KEY (id${version >= 2 ? ', recipient_id' : ''}))',
  );
  execute(
    'CREATE TABLE token_hashes (hash TEXT NOT NULL, recipient_id TEXT NOT NULL, kind TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, distribution_id TEXT NOT NULL, PRIMARY KEY (hash${version >= 2 ? ', recipient_id' : ''}))',
  );
  execute(
    'CREATE TABLE distributions (package_id TEXT NOT NULL PRIMARY KEY, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, activated_at INTEGER NULL${since(3, 'completed_at INTEGER NULL')}, last_pulled_at INTEGER NULL, cursor TEXT NULL)',
  );
  execute(
    "CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', attempts INTEGER NOT NULL DEFAULT 0, owner_user_id TEXT NOT NULL${since(5, 'result_json TEXT NULL')}, created_at INTEGER NOT NULL DEFAULT 0)",
  );
  execute(
    "CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL${since(4, "owner_user_id TEXT NOT NULL DEFAULT ''")}${since(4, 'attempts INTEGER NOT NULL DEFAULT 0')}${since(5, "country_id TEXT NOT NULL DEFAULT ''")}${since(5, 'last_error TEXT NULL')}${since(6, "distribution_id TEXT NOT NULL DEFAULT ''")})",
  );
  execute(
    "CREATE TABLE session (user_id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL${since(2, 'country_id TEXT NULL')}${since(5, 'country_code TEXT NULL')}${since(5, "lead_country_ids TEXT NOT NULL DEFAULT ''")}${since(7, "countries_json TEXT NOT NULL DEFAULT ''")})",
  );
  if (version >= 7) {
    execute(
      'CREATE TABLE meta ("key" TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL)',
    );
  }
  execute('PRAGMA user_version = $version');
}

/// The draft's database as it is on the test phone (version 8), with one handover waiting and one file of it.
void createV8(void Function(String) execute) {
  for (final sql in const [
    'CREATE TABLE distributions (country_id TEXT NULL, package_id TEXT NOT NULL, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, activated_at INTEGER NULL, completed_at INTEGER NULL, last_pulled_at INTEGER NULL, cursor TEXT NULL, PRIMARY KEY (package_id))',
    'CREATE TABLE chunks (package_id TEXT NOT NULL, "index" INTEGER NOT NULL, sha256 TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY (package_id, "index"))',
    'CREATE TABLE recipients (id TEXT NOT NULL, package_id TEXT NOT NULL, station_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY (id))',
    'CREATE TABLE token_hashes (hash TEXT NOT NULL, recipient_id TEXT NOT NULL, kind TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)), distribution_id TEXT NOT NULL, PRIMARY KEY (hash, recipient_id))',
    'CREATE TABLE people (id TEXT NOT NULL, recipient_id TEXT NOT NULL, name TEXT NOT NULL, thumbnail BLOB NULL, PRIMARY KEY (id, recipient_id))',
    "CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', attempts INTEGER NOT NULL DEFAULT 0, owner_user_id TEXT NOT NULL, result_json TEXT NULL, created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', CURRENT_TIMESTAMP) AS INTEGER)))",
    "CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, owner_user_id TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0, country_id TEXT NOT NULL DEFAULT '', distribution_id TEXT NOT NULL DEFAULT '', last_error TEXT NULL)",
    "CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, country_code TEXT NULL, lead_country_ids TEXT NOT NULL DEFAULT '', countries_json TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id))",
    'CREATE TABLE meta ("key" TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY ("key"))',
    "INSERT INTO queue (payload_json, owner_user_id, attempts) VALUES ('{\"type\":\"collection\"}', 'u1', 2)",
    "INSERT INTO files (collection_id, kind, path, sha256, size, status, owner_user_id, country_id, distribution_id) VALUES ('c1', 'signature', 'receipts/c1/signature.png', 'aa', 10, 'pendingHandover', 'u1', 'co1', 'd1')",
    "INSERT INTO meta VALUES ('last_user_id', 'u1')",
    'PRAGMA user_version = 8',
  ]) {
    execute(sql);
  }
}

void main() {
  test('version 8 keeps the queue and its files, and gets the table of unanswered attempts (version 9)', () async {
    final db = AppDatabase(
      NativeDatabase.memory(setup: (raw) => createV8(raw.execute)),
    );
    addTearDown(db.close);

    final q = (await db.select(db.queueItems).get()).single;
    expect(q.payloadJson, '{"type":"collection"}');
    expect(q.status, QueueStatus.waiting);
    expect(q.attempts, 2);
    final f = (await db.select(db.files).get()).single;
    expect(f.status, FileStatus.pendingHandover);
    expect(f.distributionId, 'd1');
    expect(await db.lastUserId(), 'u1');

    expect(await db.openAttempts('u1'), isEmpty);
    await db
        .into(db.attempts)
        .insert(
          AttemptsCompanion.insert(
            collectionId: 'c2',
            distributionId: 'd1',
            recipientId: 'r1',
            ownerUserId: 'u1',
            countryId: 'co1',
            bodyJson: '{}',
            createdAt: DateTime.utc(2026, 7, 9),
          ),
        );
    expect((await db.openAttempts('u1')).single.toServer, isFalse);
  });

  test('9 to 10 keeps queue, files, attempts and session rows', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          createV8(raw.execute);
          for (final sql in const [
            'CREATE TABLE handover_attempts (collection_id TEXT NOT NULL, distribution_id TEXT NOT NULL, recipient_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, country_id TEXT NOT NULL, body_json TEXT NOT NULL, station_name TEXT NULL, staff_name TEXT NULL, to_server INTEGER NOT NULL DEFAULT 0, to_hub INTEGER NOT NULL DEFAULT 0, answered INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (collection_id))',
            "ALTER TABLE distributions ADD COLUMN reversed_seen TEXT NOT NULL DEFAULT ''",
            "INSERT INTO handover_attempts (collection_id, distribution_id, recipient_id, owner_user_id, country_id, body_json, created_at) VALUES ('c2', 'd1', 'r1', 'u1', 'co1', '{}', 1)",
            "INSERT INTO session (user_id, name, token, country_id, country_code, countries_json) VALUES ('u1', 'Sami', 'tok', 'co1', 'GZ', '[]')",
            'PRAGMA user_version = 9',
          ]) {
            raw.execute(sql);
          }
        },
      ),
    );
    addTearDown(db.close);

    final q = (await db.select(db.queueItems).get()).single;
    expect(
      (q.payloadJson, q.status, q.attempts, q.ownerUserId),
      ('{"type":"collection"}', QueueStatus.waiting, 2, 'u1'),
    );
    final f = (await db.select(db.files).get()).single;
    expect((f.collectionId, f.status), ('c1', FileStatus.pendingHandover));
    expect((await db.openAttempts('u1')).single.collectionId, 'c2');
    final s = (await db.currentSession())!;
    expect((s.name, s.token, s.countryCode), ('Sami', 'tok', 'GZ'));
    expect(s.intakeCountryIds, '');
    expect(s.distributionCountryIds, isNull, reason: 'not known');
    expect(await db.select(db.intakeKits).get(), isEmpty);
    expect(await db.select(db.intakeDrafts).get(), isEmpty);
  });

  test('every earlier version keeps its queue and files, and ends with the tables of version 10', () async {
    for (var version = 1; version < 8; version++) {
      final db = AppDatabase(
        NativeDatabase.memory(
          setup: (raw) {
            createVersion(raw.execute, version);
            raw.execute(
              "INSERT INTO queue (payload_json, owner_user_id) VALUES ('{\"type\":\"collection\"}', 'u1')",
            );
            raw.execute(
              "INSERT INTO files (collection_id, kind, path, sha256, size, status) VALUES ('c1', 'signature', 'receipts/c1/signature.png', 'aa', 10, 'pendingHandover')",
            );
          },
        ),
      );
      final q = (await db.select(db.queueItems).get()).single;
      expect(
        (q.payloadJson, q.status, q.ownerUserId),
        ('{"type":"collection"}', QueueStatus.waiting, 'u1'),
        reason: 'from version $version',
      );
      expect(
        (await db.select(db.files).get()).single.status,
        FileStatus.pendingHandover,
        reason: 'from version $version',
      );
      expect(
        await db.openAttempts('u1'),
        isEmpty,
        reason: 'from version $version',
      );
      expect(
        [
          ...await db.select(db.intakeKits).get(),
          ...await db.select(db.intakeDrafts).get(),
        ],
        isEmpty,
        reason: 'from version $version',
      );
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 't',
        intakeCountryIds: const ['co1'],
        distributionCountryIds: const [],
      );
      expect((await db.currentSession())!.intakeCountryIds, 'co1');
      await db.close();
    }
  });

  test('version 7 preserves packages without guessing their country', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          createV7Packages(raw.execute);
          raw.execute(
            "CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, country_code TEXT NULL, lead_country_ids TEXT NOT NULL DEFAULT '', countries_json TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id))",
          );
          raw.execute(
            "INSERT INTO distributions (package_id,header_json,manifest_json) VALUES ('p','{}','{}')",
          );
          raw.execute('PRAGMA user_version = 7');
        },
      ),
    );
    addTearDown(db.close);
    final row = await db.select(db.distributions).getSingle();
    expect(row.packageId, 'p');
    expect(row.countryId, isNull);
  });

  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  test('version 1 data survives the upgrade, and a person or token can then sit in two recipients', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          raw.execute(
            'CREATE TABLE people (id TEXT NOT NULL, recipient_id TEXT NOT NULL, name TEXT NOT NULL, thumbnail BLOB NULL, PRIMARY KEY (id))',
          );
          raw.execute(
            'CREATE INDEX people_by_recipient ON people (recipient_id)',
          );
          raw.execute(
            'CREATE TABLE token_hashes (hash TEXT NOT NULL, recipient_id TEXT NOT NULL, kind TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)), distribution_id TEXT NOT NULL, PRIMARY KEY (hash))',
          );
          raw.execute(
            'CREATE INDEX token_hashes_by_recipient ON token_hashes (recipient_id)',
          );
          raw.execute(
            'CREATE TABLE distributions (package_id TEXT NOT NULL, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, activated_at INTEGER NULL, last_pulled_at INTEGER NULL, cursor TEXT NULL, PRIMARY KEY (package_id))',
          );
          raw.execute(
            'CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, PRIMARY KEY (user_id))',
          );
          raw.execute(
            'CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL)',
          );
          raw.execute(
            'CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'waiting\', attempts INTEGER NOT NULL DEFAULT 0, owner_user_id TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (strftime(\'%s\', CURRENT_TIMESTAMP)))',
          );
          raw.execute("INSERT INTO people VALUES ('p1', 'r1', 'Amal', NULL)");
          raw.execute(
            "INSERT INTO token_hashes VALUES ('h1', 'r1', 'family', 1, 'd1')",
          );
          raw.execute("INSERT INTO session VALUES ('u1', 'Sami', 'tok', NULL)");
          raw.execute('PRAGMA user_version = 1');
        },
      ),
    );
    addTearDown(db.close);

    expect((await db.select(db.people).getSingle()).name, 'Amal');
    expect((await db.select(db.tokenHashes).getSingle()).revoked, isTrue);
    expect(
      await db.select(db.distributions).get(),
      isEmpty,
    ); // the new completed_at column is readable
    final session = await db.currentSession();
    expect(session!.name, 'Sami');
    expect(session.countryId, isNull);

    await db.customStatement(
      "INSERT INTO people (id, recipient_id, name) VALUES ('p1', 'r2', 'Amal')",
    );
    await db.customStatement(
      "INSERT INTO token_hashes (hash, recipient_id, kind, distribution_id) VALUES ('h1', 'r2', 'family', 'd2')",
    );
    expect(await db.select(db.people).get(), hasLength(2));
    expect(await db.select(db.tokenHashes).get(), hasLength(2));

    final indexes =
        (await db
                .customSelect(
                  "SELECT name FROM sqlite_master WHERE type = 'index'",
                )
                .get())
            .map((r) => r.read<String>('name'));
    expect(
      indexes,
      containsAll(['people_by_recipient', 'token_hashes_by_recipient']),
    );
  });

  test('version 3 files keep their rows and get an owner and an attempt count (version 4)', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          raw.execute(
            'CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL)',
          );
          raw.execute(
            'CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'waiting\', attempts INTEGER NOT NULL DEFAULT 0, owner_user_id TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (strftime(\'%s\', CURRENT_TIMESTAMP)))',
          );
          raw.execute(
            'CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, PRIMARY KEY (user_id))',
          );
          raw.execute(
            "INSERT INTO files (collection_id, kind, path, sha256, size, status) VALUES ('c1', 'signature', 'receipts/c1/signature.png', '${'a' * 64}', 10, 'ready')",
          );
          createV7Packages(raw.execute);
          raw.execute('PRAGMA user_version = 3');
        },
      ),
    );
    addTearDown(db.close);

    final f = (await db.select(db.files).get()).single;
    expect(f.collectionId, 'c1');
    expect(f.status, FileStatus.ready);
    expect(f.ownerUserId, '');
    expect(f.attempts, 0);
  });

  test('version 4 queue, files and session get the new columns (version 5)', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          raw.execute(
            'CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'waiting\', attempts INTEGER NOT NULL DEFAULT 0, owner_user_id TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (strftime(\'%s\', CURRENT_TIMESTAMP)))',
          );
          raw.execute(
            'CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, owner_user_id TEXT NOT NULL DEFAULT \'\', attempts INTEGER NOT NULL DEFAULT 0)',
          );
          raw.execute(
            'CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, PRIMARY KEY (user_id))',
          );
          raw.execute(
            "INSERT INTO queue (payload_json, owner_user_id) VALUES ('{}', 'u1')",
          );
          raw.execute(
            "INSERT INTO files (collection_id, kind, path, sha256, size, status, owner_user_id) VALUES ('c1', 'signature', 'receipts/c1/signature.png', '${'a' * 64}', 10, 'pendingHandover', 'u1')",
          );
          raw.execute(
            "INSERT INTO session VALUES ('u1', 'Sami', 'tok', NULL, 'c1')",
          );
          createV7Packages(raw.execute);
          raw.execute('PRAGMA user_version = 4');
        },
      ),
    );
    addTearDown(db.close);

    final q = (await db.select(db.queueItems).get()).single;
    expect(q.status, QueueStatus.waiting);
    expect(q.resultJson, isNull);
    final f = (await db.select(db.files).get()).single;
    expect(f.status, FileStatus.pendingHandover);
    expect(f.ownerUserId, 'u1');
    expect(f.countryId, '');
    expect(f.lastError, isNull);
    final s = (await db.currentSession())!;
    expect(s.countryId, 'c1');
    expect(s.countryCode, isNull);
    expect(s.leadCountryIds, '');
  });

  test('version 5 files get the distribution they belong to (version 6)', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          raw.execute(
            'CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, collection_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, owner_user_id TEXT NOT NULL DEFAULT \'\', attempts INTEGER NOT NULL DEFAULT 0, country_id TEXT NOT NULL DEFAULT \'\', last_error TEXT NULL)',
          );
          raw.execute(
            "CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, country_code TEXT NULL, lead_country_ids TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id))",
          );
          raw.execute(
            "INSERT INTO files (collection_id, kind, path, sha256, size, status, owner_user_id) VALUES ('c1', 'signature', 'receipts/c1/signature.png', '${'a' * 64}', 10, 'uploaded', 'u1')",
          );
          createV7Packages(raw.execute);
          raw.execute('PRAGMA user_version = 5');
        },
      ),
    );
    addTearDown(db.close);

    final f = (await db.select(db.files).get()).single;
    expect(f.collectionId, 'c1');
    expect(f.status, FileStatus.uploaded);
    expect(f.distributionId, '');
  });

  test('version 6 data survives (version 7): the session keeps its row and gets a country list, and a meta table exists', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          raw.execute(
            "CREATE TABLE session (user_id TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, last_online_contact INTEGER NULL, country_id TEXT NULL, country_code TEXT NULL, lead_country_ids TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id))",
          );
          raw.execute(
            "INSERT INTO session (user_id, name, token, country_id) VALUES ('u1', 'Sami', 'tok', 'c1')",
          );
          createV7Packages(raw.execute);
          raw.execute('PRAGMA user_version = 6');
        },
      ),
    );
    addTearDown(db.close);

    final s = (await db.currentSession())!;
    expect(s.name, 'Sami');
    expect(s.countryId, 'c1');
    expect(s.countriesJson, '');
    expect(await db.lastUserId(), isNull);
    await db.setLastUserId('u1');
    await db.setLastUserId('u2');
    expect(await db.lastUserId(), 'u2');
    await db.setSessionCountry('c2', 'EG');
    expect((await db.currentSession())!.countryCode, 'EG');
  });
}
