import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void createV7Packages(void Function(String) execute) {
  execute(
    'CREATE TABLE distributions (package_id TEXT PRIMARY KEY, header_json TEXT NOT NULL, manifest_json TEXT NOT NULL, activated_at INTEGER, completed_at INTEGER, last_pulled_at INTEGER, cursor TEXT)',
  );
}

void main() {
  test('version 7 preserves packages without guessing their country', () async {
    final db = AppDatabase(
      NativeDatabase.memory(
        setup: (raw) {
          createV7Packages(raw.execute);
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
