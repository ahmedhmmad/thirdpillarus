import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../security/wiper.dart';
import 'downloader.dart';
import 'manifest_verifier.dart';

/// What `GET /api/field/distributions/:id/changes` said.
class Changes {
  const Changes({
    required this.cursor,
    this.revokedHashes = const [],
    this.removedRecipientIds = const [],
    this.reversedRecipientIds = const [],
    this.collected = const [],
    this.status,
    this.lateUntil,
    this.wipe,
    this.wipeReason,
  });

  factory Changes.fromJson(Map<String, dynamic> j) {
    final distribution = j['distribution'];
    return Changes(
      cursor: j['cursor'] as String,
      revokedHashes: [
        for (final h in (j['revokedHashes'] as List? ?? const []))
          (h as String).toLowerCase(),
      ],
      removedRecipientIds: [
        for (final i in (j['removedRecipientIds'] as List? ?? const []))
          i as String,
      ],
      reversedRecipientIds: [
        for (final i in (j['reversedRecipientIds'] as List? ?? const []))
          i as String,
      ],
      collected: [
        for (final c in (j['collectedRecipientIds'] as List? ?? const []))
          CollectedChange(
            id: (c as Map<String, dynamic>)['id'] as String,
            at: c['at'] as String?,
            stationName: c['stationName'] as String? ?? '',
            staffName: c['staffName'] as String? ?? '',
          ),
      ],
      status: distribution is Map ? distribution['status'] as String? : null,
      lateUntil: distribution is Map
          ? distribution['lateUntil'] as String?
          : null,
      wipe: j['wipe'] as String?,
      wipeReason: j['wipeReason'] as String?,
    );
  }

  final String cursor;
  final List<String> revokedHashes;
  final List<String> removedRecipientIds;

  /// Recipients whose collection was reversed on the server: they are waiting again (older servers never send this).
  final List<String> reversedRecipientIds;
  final List<CollectedChange> collected;
  final String? status;
  final String? lateUntil;

  /// `distribution` or `all`.
  final String? wipe;

  /// Why a `distribution` wipe: `closed` or `lockdown`. Null from a server that does not say (then the status decides).
  final String? wipeReason;
}

class CollectedChange {
  const CollectedChange({
    required this.id,
    this.at,
    this.stationName = '',
    this.staffName = '',
  });
  final String id;
  final String? at;
  final String stationName;
  final String staffName;
}

/// Asks the server for what changed in each downloaded distribution and applies it.
///
/// The server deliberately re-sends items stamped within the last 120 seconds below the cursor (feed overlap), so every
/// change here is applied as "make it so": revoking an already revoked hash, removing an already removed recipient or
/// marking an already collected one again changes nothing.
class ChangesPuller {
  ChangesPuller({
    required this.api,
    required this.db,
    required this.wiper,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final ApiClient api;
  final AppDatabase db;

  /// Deletes a distribution the server says to wipe (when plan call 17 lets it).
  final Wiper wiper;
  final DateTime Function() _clock;

  /// Runs before each pull round with the country (the downloader's retry of unacknowledged `complete` calls).
  Future<void> Function(String countryId)? beforePull;

  /// Runs once before a lockdown wipe, to send what the phone still holds if it can (set by the app to the queue flush).
  Future<void> Function()? beforeLockdownWipe;

  /// Runs after each round that reached the server, so the answer's `Date` (the server's clock) can be used (the 14-day wipe).
  Future<void> Function()? afterPull;

  /// Goes up by one each time a pull changed what the phone holds (a revoked card, a removed or collected family, a
  /// distribution's status), never for a feed that only repeats what is already applied. Screens listen to reload.
  final revision = ValueNotifier<int>(0);

  /// Told after each pull that asked the server: true when it answered (even with a refusal), false when it could not
  /// be reached. A round with nothing downloaded asks nobody, so it says nothing.
  void Function(bool reachable)? onReachable;

  Timer? _timer;
  bool _running = false;

  /// Pulls now and then every [interval] (the config's `changesIntervalSeconds`) until [stop]. A tick that finds the
  /// phone offline does nothing and the next one tries again. A pull still running makes the next tick wait.
  void start({
    required Duration interval,
    required String? Function() countryId,
  }) {
    stop();
    Future<void> tick() async {
      final country = countryId();
      if (country == null) return;
      await pullAll(country);
    }

    unawaited(tick());
    _timer = Timer.periodic(interval, (_) => unawaited(tick()));
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  /// Pulls every activated distribution. Returns false when the server could not be reached (offline).
  Future<bool> pullAll(String countryId) async {
    if (_running) return true;
    _running = true;
    try {
      try {
        await beforePull?.call(countryId);
      } on Object {
        // A failed retry must not stop the pull.
      }
      final rows = await (db.select(
        db.distributions,
      )..where((t) => t.activatedAt.isNotNull())).get();
      for (final row in rows) {
        try {
          await pull(row, countryId);
          onReachable?.call(true);
        } on ApiUnreachable {
          onReachable?.call(false);
          return false;
        } on ApiError catch (e) {
          onReachable?.call(true);
          // A cursor the server does not know (it was made by another server version): forget it, so the next pull starts from
          // the package again instead of asking with the same cursor forever. What the feed repeats is applied idempotently.
          if (e.code == 'invalid_cursor') {
            await (db.update(db.distributions)
                  ..where((t) => t.packageId.equals(row.packageId)))
                .write(const DistributionsCompanion(cursor: Value(null)));
          }
          // The refusal (a revoked phone, an update) is on the signals the screen at the root watches; the others
          // wait for the next tick.
          continue;
        } on FormatException {
          continue;
        } on TypeError {
          // An answer that is not the changes feed (a proxy page, a newer server): skip it, never stop the timer.
          continue;
        } on FileSystemException {
          // A wipe that could not delete a receipt file keeps its rows and is tried again at the next pull.
          continue;
        }
      }
      try {
        await afterPull?.call();
      } on Object {
        // The retention check must never stop the timer; it runs again with the next pull.
      }
      return true;
    } finally {
      _running = false;
    }
  }

  /// One distribution: ask since its cursor, apply, remember the new cursor.
  Future<void> pull(DistributionRow row, String countryId) async {
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest == null) return;
    final since = row.cursor == null
        ? ''
        : '?since=${Uri.encodeQueryComponent(row.cursor!)}';
    final body = await api.get(
      '/api/field/distributions/${manifest.distributionId}/changes$since',
      headers: {'x-country-id': row.countryId ?? countryId},
      timeout: ApiClient.backgroundTimeout,
    ) as Map<String, dynamic>;
    await apply(row.packageId, Changes.fromJson(body));
  }

  /// Applies [changes] to the package [packageId] in one transaction. Safe to run twice with the same changes.
  Future<void> apply(String packageId, Changes changes) async {
    final wiped = await _wipeIfDue(packageId, changes);
    if (wiped) {
      revision.value++;
      return;
    }
    final changed = await _apply(packageId, changes);
    if (changed) revision.value++;
  }

  /// The feed's `wipe: 'distribution'` (plan call 17), by its `wipeReason`:
  ///  - `closed` (closed or cancelled): wiped only when this phone has nothing of it unsent (every queue item taken, every
  ///    receipt file uploaded). Otherwise it stays (its status and cursor are stored as usual) and [Wiper.settledClosed]
  ///    deletes it once the queue is sent.
  ///  - `lockdown`: the phone tries one flush if it is online, then wipes at once; whatever could not be sent is left as
  ///    `lost` stubs on the queue screen.
  /// A server that gives no reason is read by the status: not closed or cancelled means a lockdown.
  /// Returns whether the distribution was deleted.
  Future<bool> _wipeIfDue(String packageId, Changes changes) async {
    if (changes.wipe != 'distribution') return false;
    final row = await (db.select(
      db.distributions,
    )..where((t) => t.packageId.equals(packageId))).getSingleOrNull();
    if (row == null) return false;
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest == null) return false;
    final lockdown = switch (changes.wipeReason) {
      'lockdown' => true,
      'closed' => false,
      _ =>
        changes.status != null &&
            changes.status != 'closed' &&
            changes.status != 'cancelled',
    };
    if (lockdown) {
      try {
        await beforeLockdownWipe?.call();
      } on Object {
        // Nothing sent is reported as lost below; the wipe goes ahead.
      }
    } else if (!await wiper.isSettled(manifest.distributionId)) {
      return false;
    }
    await wiper.distribution(manifest.distributionId);
    return true;
  }

  /// Returns whether anything other than the cursor changed.
  Future<bool> _apply(String packageId, Changes changes) =>
      db.transaction(() async {
        var changed = false;
        final row = await (db.select(
          db.distributions,
        )..where((t) => t.packageId.equals(packageId))).getSingleOrNull();
        if (row == null) return false;

        if (changes.wipe == 'all') {
          for (final d in await db.select(db.distributions).get()) {
            final m = PackageManifest.tryParse(jsonDecode(d.manifestJson));
            if (m != null) await deleteDistributionData(db, m.distributionId);
          }
          return true;
        }

        if (changes.revokedHashes.isNotEmpty) {
          final fresh =
              await (db.select(db.tokenHashes)..where(
                    (t) =>
                        t.hash.isIn(changes.revokedHashes) &
                        t.recipientId.isInQuery(_recipientsOf(packageId)) &
                        t.revoked.equals(false),
                  ))
                  .get();
          if (fresh.isNotEmpty) changed = true;
          await (db.update(db.tokenHashes)..where(
                (t) =>
                    t.hash.isIn(changes.revokedHashes) &
                    t.recipientId.isInQuery(_recipientsOf(packageId)),
              ))
              .write(const TokenHashesCompanion(revoked: Value(true)));
        }
        for (final id in changes.removedRecipientIds) {
          if (await _setRecipient(packageId, id, (data) {
            data['status'] = 'removed';
          })) {
            changed = true;
          }
        }
        // Reversals first: a corrected collection may follow in the same answer. Idempotent (only a collected family goes back to
        // waiting), and never over a handover this phone still holds unsent for the same family.
        if (changes.reversedRecipientIds.isNotEmpty) {
          final unsent = await _unsentRecipients();
          for (final id in changes.reversedRecipientIds) {
            if (unsent.contains(id)) continue;
            if (await _setRecipient(packageId, id, (data) {
              if (data['status'] != 'collected') return;
              data['status'] = 'waiting';
              data.remove('collectedAt');
              data.remove('collectedStation');
              data.remove('collectedBy');
            })) {
              changed = true;
            }
          }
        }
        for (final c in changes.collected) {
          if (await _setRecipient(packageId, c.id, (data) {
            // A removed recipient stays removed; a collection that arrives twice leaves the same marks.
            if (data['status'] == 'removed') return;
            data['status'] = 'collected';
            data['collectedAt'] = c.at;
            data['collectedStation'] = c.stationName;
            data['collectedBy'] = c.staffName;
          })) {
            changed = true;
          }
        }

        var header = row.headerJson;
        if (changes.status != null) {
          final h = jsonDecode(row.headerJson) as Map<String, dynamic>;
          h['status'] = changes.status;
          if (changes.lateUntil != null) {
            h['lateUntil'] = changes.lateUntil;
          } else {
            h.remove('lateUntil');
          }
          header = jsonEncode(h);
          if (header != row.headerJson) changed = true;
        }
        await (db.update(
          db.distributions,
        )..where((t) => t.packageId.equals(packageId))).write(
          DistributionsCompanion(
            headerJson: Value(header),
            cursor: Value(changes.cursor),
            lastPulledAt: Value(_clock()),
          ),
        );
        return changed;
      });

  JoinedSelectStatement<HasResultSet, dynamic> _recipientsOf(
    String packageId,
  ) => db.selectOnly(db.recipients)
    ..addColumns([db.recipients.id])
    ..where(db.recipients.packageId.equals(packageId));

  /// The recipients of handovers still waiting in the queue on this phone.
  Future<Set<String>> _unsentRecipients() async {
    final ids = <String>{};
    final waiting = await (db.select(
      db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.waiting))).get();
    for (final r in waiting) {
      try {
        final payload = jsonDecode(r.payloadJson) as Map<String, dynamic>;
        final id = (payload['collection'] as Map?)?['recipientId'];
        if (id is String) ids.add(id);
      } on Object {
        continue;
      }
    }
    return ids;
  }

  Future<bool> _setRecipient(
    String packageId,
    String id,
    void Function(Map<String, dynamic> data) change,
  ) async {
    final r =
        await (db.select(db.recipients)
              ..where((t) => t.id.equals(id) & t.packageId.equals(packageId)))
            .getSingleOrNull();
    if (r == null) return false;
    final data = jsonDecode(r.dataJson) as Map<String, dynamic>;
    final before = jsonEncode(data);
    change(data);
    final after = jsonEncode(data);
    if (after == before) return false;
    await (db.update(db.recipients)..where((t) => t.id.equals(id))).write(
      RecipientsCompanion(dataJson: Value(after)),
    );
    return true;
  }
}
