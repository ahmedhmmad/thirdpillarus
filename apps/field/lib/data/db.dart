import 'dart:convert';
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
    Attempts,
    Files,
    IntakeKits,
    IntakeDrafts,
    Sessions,
    Meta,
  ],
)
class AppDatabase extends _$AppDatabase {
  AppDatabase(super.executor);

  @override
  int get schemaVersion => 10;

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
      if (from < 9) {
        // Version 9: a handover without an answer keeps its UUID, body and files until there is one, and a package
        // remembers which reversals it has applied.
        await m.createTable(attempts);
        await m.addColumn(distributions, distributions.reversedSeen);
      }
      if (from < 10) {
        // Version 10: families are registered on the phone, and the session knows which countries are for what.
        await m.createTable(intakeKits);
        await m.createTable(intakeDrafts);
        await m.addColumn(sessions, sessions.intakeCountryIds);
        await m.addColumn(sessions, sessions.distributionCountryIds);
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

  // Handovers without an answer

  /// The handovers of [ownerUserId] still without an answer, oldest first; only those of one family with [recipientId].
  Future<List<AttemptRow>> openAttempts(
    String ownerUserId, {
    String? distributionId,
    String? recipientId,
  }) {
    final q = select(attempts)
      ..where(
        (t) => t.ownerUserId.equals(ownerUserId) & t.answered.equals(false),
      );
    if (distributionId != null) {
      q.where((t) => t.distributionId.equals(distributionId));
    }
    if (recipientId != null) q.where((t) => t.recipientId.equals(recipientId));
    q.orderBy([(t) => OrderingTerm.asc(t.createdAt)]);
    return q.get();
  }

  Future<AttemptRow?> attempt(String collectionId) => (select(
    attempts,
  )..where((t) => t.collectionId.equals(collectionId))).getSingleOrNull();

  Future<void> deleteAttempt(String collectionId) => (delete(
    attempts,
  )..where((t) => t.collectionId.equals(collectionId))).go();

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
    List<String> intakeCountryIds = const [],
    List<String>? distributionCountryIds,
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
        intakeCountryIds: Value(intakeCountryIds.join(',')),
        distributionCountryIds: Value(distributionCountryIds?.join(',')),
      ),
    );
    await _deleteMeta(_endedSessionKey);
  });

  Future<void> clearSession() => delete(sessions).go();

  static const _endedSessionKey = 'ended_session';

  /// Keeps [token] when there is no session for it: if this phone is revoked or ordered wiped, it is what the phone still
  /// hears that with, sends its queue with and confirms with. It opens nothing on the phone.
  Future<void> keepToken(String userId, String token) => _setMeta(
    _endedSessionKey,
    jsonEncode({'userId': userId, 'token': token}),
  );

  Future<({String userId, String token})?> keptToken() async {
    final value = await _metaValue(_endedSessionKey);
    if (value == null) return null;
    final kept = jsonDecode(value) as Map<String, dynamic>;
    return (userId: kept['userId'] as String, token: kept['token'] as String);
  }

  /// The server ended the session: it goes, and its token is kept (see [keepToken]).
  Future<void> endSession() => transaction(() async {
    final session = await currentSession();
    if (session == null) return;
    await keepToken(session.userId, session.token);
    await clearSession();
  });

  /// Switches the country whose distributions are listed, for the person already signed in.
  Future<void> setSessionCountry(String countryId, String? countryCode) =>
      update(sessions).write(
        SessionsCompanion(
          countryId: Value(countryId),
          countryCode: Value(countryCode),
        ),
      );

  // Registrations

  /// Whether [userId] has a registration form on this phone, for any country.
  Future<bool> hasIntakeKit(String userId) async => (await (select(
    intakeKits,
  )..where((t) => t.ownerUserId.equals(userId))).get()).isNotEmpty;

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

  Future<String?> _metaValue(String key) async => (await (select(
    meta,
  )..where((t) => t.key.equals(key))).getSingleOrNull())?.value;

  Future<void> _setMeta(String key, String value) =>
      into(meta)
          .insertOnConflictUpdate(MetaCompanion.insert(key: key, value: value));

  Future<void> _deleteMeta(String key) =>
      (delete(meta)..where((t) => t.key.equals(key))).go();

  /// The supervisor who approved working without the hub for [distribution] on this phone, until the hub or the server
  /// answers again.
  Future<String?> hubBypass(String distribution) =>
      _metaValue('hub_bypass_$distribution');

  Future<void> setHubBypass(String distribution, String supervisor) =>
      _setMeta('hub_bypass_$distribution', supervisor);

  /// Without [distribution]: of every distribution (the server answered).
  Future<void> clearHubBypass([String? distribution]) =>
      (delete(meta)..where(
            (t) => distribution == null
                ? t.key.like('hub_bypass_%')
                : t.key.equals('hub_bypass_$distribution'),
          ))
          .go();

  /// This phone gave the hub handovers of [distribution] that the server may not have yet, so the hub is asked first.
  Future<bool> hubUsed(String distribution) async =>
      await _metaValue('hub_used_$distribution') != null;

  Future<void> setHubUsed(String distribution, {required bool used}) => used
      ? _setMeta('hub_used_$distribution', '1')
      : _deleteMeta('hub_used_$distribution');

  /// The distribution this phone is meant to host. It outlives the app, so a hub that stopped with it is noticed.
  Future<String?> hubHosting() => _metaValue('hub_hosting');

  Future<void> setHubHosting(String? distribution) => distribution == null
      ? _deleteMeta('hub_hosting')
      : _setMeta('hub_hosting', distribution);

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
