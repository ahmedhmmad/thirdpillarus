import 'dart:io';

import 'package:drift/drift.dart';
import 'package:drift/native.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'key_store.dart';
import 'tables.dart';

export 'tables.dart' show FileStatus, QueueStatus;

part 'db.g.dart';

@DriftDatabase(
  tables: [
    Distributions,
    Chunks,
    Recipients,
    TokenHashes,
    People,
    QueueItems,
    Files,
    Sessions,
    Meta,
  ],
)
class AppDatabase extends _$AppDatabase {
  AppDatabase(super.executor);

  @override
  int get schemaVersion => 8;

  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (m) => m.createAll(),
    onUpgrade: (m, from, to) async {
      if (from < 2) {
        // Version 2: a person or a family token may sit in more than one downloaded distribution (the keys now include
        // the recipient), and the session remembers the country whose distributions are listed.
        await m.alterTable(TableMigration(people));
        await m.alterTable(TableMigration(tokenHashes));
        await m.addColumn(sessions, sessions.countryId);
      }
      if (from < 3) {
        // Version 3: the phone remembers whether the server has been told a package is complete.
        await m.addColumn(distributions, distributions.completedAt);
      }
      if (from < 4) {
        // Version 4: a receipt file remembers who made its handover and how often an upload was tried.
        await m.addColumn(files, files.ownerUserId);
        await m.addColumn(files, files.attempts);
      }
      if (from < 5) {
        // Version 5: the queue keeps the server's answer per item, a file its country and last refusal, and the session
        // the country's code and where this user is a Country Manager.
        await m.addColumn(queueItems, queueItems.resultJson);
        await m.addColumn(files, files.countryId);
        await m.addColumn(files, files.lastError);
        await m.addColumn(sessions, sessions.countryCode);
        await m.addColumn(sessions, sessions.leadCountryIds);
      }
      if (from < 6) {
        // Version 6: a receipt file knows its distribution, so a wipe of the distribution removes its files too.
        await m.addColumn(files, files.distributionId);
      }
      if (from < 7) {
        // Version 7: the phone remembers who was signed in last (so another person never sees the first one's downloaded
        // lists), and the session keeps the countries a person may choose between.
        await m.createTable(meta);
        await m.addColumn(sessions, sessions.countriesJson);
      }
      if (from < 8) {
        await m.addColumn(distributions, distributions.countryId);
      }
    },
  );

  // Queue

  Future<int> enqueue({
    required String payloadJson,
    required String ownerUserId,
  }) => into(queueItems).insert(
    QueueItemsCompanion.insert(
      payloadJson: payloadJson,
      ownerUserId: ownerUserId,
    ),
  );

  Future<List<QueueRow>> queueFor(String ownerUserId, {QueueStatus? status}) {
    final q = select(queueItems)
      ..where((t) => t.ownerUserId.equals(ownerUserId));
    if (status != null) q.where((t) => t.status.equalsValue(status));
    q.orderBy([(t) => OrderingTerm.asc(t.id)]);
    return q.get();
  }

  Future<void> setQueueStatus(int id, QueueStatus status) =>
      (update(queueItems)..where((t) => t.id.equals(id))).write(
        QueueItemsCompanion(status: Value(status)),
      );

  Future<void> recordAttempt(int id) => customUpdate(
    'UPDATE queue SET attempts = attempts + 1 WHERE id = ?',
    variables: [Variable.withInt(id)],
    updates: {queueItems},
  );

  // Session

  Future<SessionRow?> currentSession() => select(sessions).getSingleOrNull();

  /// Replaces whatever session was there: the phone holds one signed-in user at a time.
  Future<void> saveSession({
    required String userId,
    required String name,
    required String token,
    DateTime? lastOnlineContact,
    String? countryId,
    String? countryCode,
    List<String> leadCountryIds = const [],
    String countriesJson = '',
  }) => transaction(() async {
    await delete(sessions).go();
    await into(sessions).insert(
      SessionsCompanion.insert(
        userId: userId,
        name: name,
        token: token,
        lastOnlineContact: Value(lastOnlineContact),
        countryId: Value(countryId),
        countryCode: Value(countryCode),
        leadCountryIds: Value(leadCountryIds.join(',')),
        countriesJson: Value(countriesJson),
      ),
    );
  });

  Future<void> clearSession() => delete(sessions).go();

  /// Switches the country whose distributions are listed, for the person already signed in.
  Future<void> setSessionCountry(String countryId, String? countryCode) =>
      update(sessions).write(
        SessionsCompanion(
          countryId: Value(countryId),
          countryCode: Value(countryCode),
        ),
      );

  // Meta

  /// A released certificate must not be usable again after process death or
  /// a package refresh that races the release acknowledgement.
  Future<bool> hubRetired(String distribution, String fingerprint) async =>
      await (select(meta)..where(
            (t) => t.key.equals('retired_hub_${distribution}_$fingerprint'),
          ))
          .getSingleOrNull() !=
      null;

  Future<void> retireHub(String distribution, String fingerprint) async {
    await into(meta).insertOnConflictUpdate(
      MetaCompanion.insert(
        key: 'retired_hub_${distribution}_$fingerprint',
        value: '1',
      ),
    );
  }

  static const _lastUserKey = 'last_user_id';

  /// Who was signed in last on this phone, or null when nobody was (or the phone was wiped).
  Future<String?> lastUserId() async => (await (select(
    meta,
  )..where((t) => t.key.equals(_lastUserKey))).getSingleOrNull())?.value;

  Future<void> setLastUserId(String userId) => into(meta)
      .insertOnConflictUpdate(
        MetaCompanion.insert(key: _lastUserKey, value: userId),
      );
}

/// Opens the encrypted database in app storage (or [file]) with the key from [keyStore].
///
/// With [requireCipher] (the default) it throws unless SQLCipher is really the library in use: without it `PRAGMA key`
/// does nothing and the data would be written in the clear. Only host tests on a machine without SQLCipher turn it off.
Future<AppDatabase> openDatabase({
  KeyStore? keyStore,
  File? file,
  bool requireCipher = true,
}) async {
  file ??= File(
    p.join((await getApplicationSupportDirectory()).path, 'bms_field.db'),
  );
  final target = file;
  return (keyStore ?? KeyStore()).openRecovering((key) async {
    final db = AppDatabase(
      NativeDatabase(
        target,
        setup: (raw) {
          final cipher = raw.select('PRAGMA cipher_version');
          if (cipher.isEmpty) {
            if (requireCipher) {
              raw.close();
              throw StateError(
                'SQLCipher is not loaded, so the database would not be encrypted. Refusing to open it.',
              );
            }
            return;
          }
          raw.execute("PRAGMA key = \"x'$key'\";");
        },
      ),
    );
    try {
      // Touch the file now so a wrong key fails here, not on the first screen.
      await db.customSelect('SELECT count(*) AS n FROM sqlite_master').get();
    } on Object {
      await db.close();
      rethrow;
    }
    return db;
  });
}
