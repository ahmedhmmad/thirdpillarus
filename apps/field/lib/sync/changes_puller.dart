import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../scan/classify.dart';
import '../security/wiper.dart';
import 'downloader.dart';
import 'manifest_verifier.dart';
import 'queue_entry.dart';

/// What `GET /api/field/distributions/:id/changes` said.
class Changes {
  const Changes({
    required this.cursor,
    this.revokedHashes = const [],
    this.removedRecipientIds = const [],
    this.reversals = const [],
    this.collected = const [],
    this.status,
    this.lateUntil,
    this.edited = const {},
    this.wipe,
    this.wipeReason,
    this.namesHub = false,
    this.hub,
  });

  factory Changes.fromJson(Map<String, dynamic> j) {
    final distribution = j['distribution'];
    final named = {
      for (final r in (j['reversals'] as List? ?? const []))
        if (r case {'id': final String id, 'reversalId': final String reversal})
          id: Reversal(
            id: id,
            reversalId: reversal,
            at: DateTime.tryParse('${r['at']}'),
          ),
    };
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
      reversals: [
        for (final i in (j['reversedRecipientIds'] as List? ?? const []))
          named.remove(i as String) ?? Reversal(id: i),
        ...named.values,
      ],
      collected: [
        for (final c in (j['collectedRecipientIds'] as List? ?? const []))
          CollectedChange(
            id: (c as Map<String, dynamic>)['id'] as String,
            at: c['at'] as String?,
            stationName: c['stationName'] as String? ?? '',
            staffName: c['staffName'] as String? ?? '',
            collectionId: c['collectionId'] as String?,
          ),
      ],
      status: distribution is Map ? distribution['status'] as String? : null,
      lateUntil: distribution is Map
          ? distribution['lateUntil'] as String?
          : null,
      edited: {
        if (distribution is Map)
          for (final k in const ['title', 'date', 'location'])
            if (distribution[k] != null) k: distribution[k] as Object,
      },
      wipe: j['wipe'] as String?,
      wipeReason: j['wipeReason'] as String?,
      namesHub: j.containsKey('hub'),
      hub: switch (j['hub']) {
        {
          'deviceId': final String deviceId,
          'fingerprint': final String fingerprint,
        } =>
          (deviceId: deviceId, fingerprint: fingerprint),
        _ => null,
      },
    );
  }

  final String cursor;
  final List<String> revokedHashes;
  final List<String> removedRecipientIds;

  /// Recipients whose collection was reversed on the server: they are waiting again (older servers never send this).
  final List<Reversal> reversals;
  final List<CollectedChange> collected;
  final String? status;
  final String? lateUntil;

  /// The header fields that can be edited after the download (title, date, location). Empty from an older server.
  final Map<String, Object> edited;

  /// `distribution` or `all`.
  final String? wipe;

  /// Why a `distribution` wipe: `closed` or `lockdown`. Null from a server that does not say (then the status decides).
  final String? wipeReason;

  /// Whether the answer says who the hub is (every server that knows hubs does), and the hub to use now: null when no
  /// phone can host, or this person is not on the staff list.
  final bool namesHub;
  final ({String deviceId, String fingerprint})? hub;
}

/// The newest reversal of one family that has no collection standing on the server.
class Reversal {
  const Reversal({required this.id, this.reversalId, this.at});

  /// The recipient.
  final String id;

  /// Tells a second reversal of the same family from the first one listed again. Null from an older server.
  final String? reversalId;
  final DateTime? at;

  String get key => reversalId == null ? id : '$id:$reversalId';
}

class CollectedChange {
  const CollectedChange({
    required this.id,
    this.at,
    this.stationName = '',
    this.staffName = '',
    this.collectionId,
  });
  final String id;
  final String? at;
  final String stationName;
  final String staffName;

  /// The recorded handover's UUID, so a phone recognises its own. Null from a server that does not send it.
  final String? collectionId;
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

  /// Asks for the registration kits, whether or not a list is on the phone; false when the server could not be reached.
  Future<bool> Function()? refreshKits;

  /// The same with the token of a sign-in that is over (see [pullLocked]).
  Future<void> Function(String token)? refreshLockedKits;

  /// Runs after each round that reached the server, so the answer's `Date` (the server's clock) can be used (the 14-day wipe).
  Future<void> Function()? afterPull;

  /// Goes up by one each time a pull changed what the phone holds (a revoked card, a removed or collected family, a
  /// distribution's status), never for a feed that only repeats what is already applied. Screens listen to reload.
  final revision = ValueNotifier<int>(0);

  /// Told after each pull that asked the server: true when it answered (even with a refusal), false when it could not
  /// be reached or failed (a 5xx). A round with nothing downloaded asks nobody, so it says nothing.
  void Function(bool reachable)? onReachable;

  /// Told what the feed said about a distribution, before it is applied (the hosting phone stops when it must).
  Future<void> Function(String distributionId, Changes changes)? onFeed;

  bool _running = false;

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
          onReachable?.call(e.status < 500);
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
        // The lists were pulled: what follows them does not wait for the registrations.
        if (await refreshKits?.call() == false && rows.isEmpty) return false;
      } on Object {
        // Asked again with the next pull.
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

  /// The sign-in of [token] is over and a country of this person is locked: asks about every list with a known country,
  /// downloads cut short included, and about the registrations, and deletes what the server says to delete. Nothing is
  /// recorded as a pull for such a token, and only an answer that names a wipe deletes anything. Not a pull round: it may
  /// run during one.
  Future<void> pullLocked(String token) async {
    final rows = await (db.select(
      db.distributions,
    )..where((t) => t.countryId.isNotNull())).get();
    for (final row in rows) {
      try {
        await pull(row, row.countryId!, bearer: token);
      } on ApiUnreachable {
        return;
      } on Object {
        // Refused (another country, or unlocked meanwhile), an answer that cannot be read, or a file that could not be
        // deleted: the list stays, and is asked about again with the next check.
        continue;
      }
    }
    await refreshLockedKits?.call(token);
  }

  /// One distribution: ask since its cursor, apply, remember the new cursor. [bearer]: ask with this token, quietly.
  Future<void> pull(
    DistributionRow row,
    String countryId, {
    String? bearer,
  }) async {
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest == null) return;
    final known = await _sentCollections();
    final since = row.cursor == null
        ? ''
        : '?since=${Uri.encodeQueryComponent(row.cursor!)}';
    final body = await api.get(
      '/api/field/distributions/${manifest.distributionId}/changes$since',
      headers: {'x-country-id': row.countryId ?? countryId},
      timeout: ApiClient.backgroundTimeout,
      bearer: bearer,
      quiet: bearer != null,
    ) as Map<String, dynamic>;
    final changes = Changes.fromJson(body);
    await onFeed?.call(manifest.distributionId, changes);
    await apply(row.packageId, changes, known: known);
  }

  /// Applies [changes] to the package [packageId] in one transaction. Safe to run twice with the same changes.
  /// [known]: the handovers of this phone that the server had confirmed before it was asked for [changes].
  Future<void> apply(
    String packageId,
    Changes changes, {
    Set<String> known = const {},
  }) async {
    final wiped = await _wipeIfDue(packageId, changes);
    if (wiped) {
      revision.value++;
      return;
    }
    final changed = await _apply(packageId, changes, known);
    if (changed) revision.value++;
  }

  /// The feed's `wipe: 'distribution'` (plan call 17), by its `wipeReason`:
  ///  - `closed` (closed or cancelled): wiped only when this phone has nothing of it unsent (every queue item taken, every
  ///    receipt file uploaded). Otherwise it stays (its status and cursor are stored as usual) and [Wiper.settledClosed]
  ///    deletes it once the queue is sent.
  ///  - `lockdown`: the phone tries one flush, then wipes at once; whatever could not be sent is left as
  ///    `lost` stubs on the queue screen. The downloads cut short in the same country go too: nobody asks about them.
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
    final country = row.countryId;
    if (lockdown && country != null) {
      await _deleteCutShort(country);
      try {
        await wiper.intakes(countryId: country);
      } on FileSystemException {
        // The answer about the registration kit says locked too: what is left is tried again there.
      }
    }
    return true;
  }

  /// Finished lists are left alone: the hub of this phone may be serving one, and it stops only for its own answer.
  Future<void> _deleteCutShort(String countryId) => db.transaction(() async {
    final cut =
        await (db.select(db.distributions)..where(
              (t) => t.countryId.equals(countryId) & t.activatedAt.isNull(),
            ))
            .get();
    final ids = [for (final r in cut) r.packageId];
    await (db.delete(db.chunks)..where((t) => t.packageId.isIn(ids))).go();
    await (db.delete(
      db.distributions,
    )..where((t) => t.packageId.isIn(ids))).go();
  });

  /// The manifest with a note when the list on this phone names another hub than the server does, so staff are told to
  /// download it again. A hub phone the server no longer counts keeps its own list: it stops only for another hub.
  String _hubNoted(String manifestJson, Changes changes, String? me) {
    if (!changes.namesHub) return manifestJson;
    final manifest = jsonDecode(manifestJson) as Map<String, dynamic>;
    final listed = manifest['hub'] as Map?;
    final now = changes.hub;
    final changed = now == null
        ? listed != null && listed['deviceId'] != me
        : listed?['fingerprint'] != now.fingerprint;
    if ((manifest['hubChanged'] == true) == changed) return manifestJson;
    changed ? manifest['hubChanged'] = true : manifest.remove('hubChanged');
    return jsonEncode(manifest);
  }

  /// Returns whether anything other than the cursor changed.
  Future<bool> _apply(
    String packageId,
    Changes changes,
    Set<String> known,
  ) async {
    final me = changes.namesHub ? await api.deviceId() : null;
    return _applyAs(packageId, changes, me, known);
  }

  Future<bool> _applyAs(
    String packageId,
    Changes changes,
    String? me,
    Set<String> known,
  ) => db.transaction(() async {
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
    // waiting), and never over a handover the server may not have yet (see [_newerHere]). The server lists its newest
    // reversals again and again: one already applied must not undo a collection made since.
    final seen = row.reversedSeen.split(',').toSet();
    final seenIds = {for (final s in seen) s.split(':').first};
    final reversed = [
      for (final r in changes.reversals)
        if (!(r.reversalId == null ? seenIds : seen).contains(
          r.reversalId == null ? r.id : r.key,
        ))
          r,
    ];
    // One with an id that was left alone is looked at again with the next answer: by then the server has the newer
    // handover and lists the family no more, or it has undone that one too.
    final later = <String>{};
    if (reversed.isNotEmpty) {
      final unsent = await _unsentRecipients();
      final corrected = {for (final c in changes.collected) c.id};
      final facts = await ScanFacts.factsForPackage(
        db,
        (jsonDecode(row.headerJson) as Map)['id'] as String? ?? '',
      );
      for (final r in reversed) {
        final id = r.id;
        if (unsent.contains(id) ||
            await _newerHere(
              r,
              facts[id],
              known,
              // Noted by an earlier version, which did not say what the server had confirmed.
              unsure: seen.contains(id),
            )) {
          if (r.reversalId != null) later.add(r.key);
          continue;
        }
        if (!corrected.contains(id) && await _markReversed(id)) {
          changed = true;
        }
        if (await _setRecipient(packageId, id, (data) {
          if (data['status'] != 'collected') return;
          data['status'] = 'waiting';
          data.remove('collectedAt');
          data.remove('collectedStation');
          data.remove('collectedBy');
          data.remove('collectionId');
          data.remove('heardHere');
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
        if (c.collectionId != null) data['collectionId'] = c.collectionId;
        data.remove('heardHere'); // the server has it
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
      h.addAll(changes.edited);
      header = jsonEncode(h);
      if (header != row.headerJson) changed = true;
    }
    final manifest = _hubNoted(row.manifestJson, changes, me);
    if (manifest != row.manifestJson) changed = true;
    await (db.update(
      db.distributions,
    )..where((t) => t.packageId.equals(packageId))).write(
      DistributionsCompanion(
        headerJson: Value(header),
        manifestJson: Value(manifest),
        cursor: Value(changes.cursor),
        reversedSeen: Value(
          [
            for (final r in changes.reversals)
              if (!later.contains(r.key)) r.key,
          ].join(','),
        ),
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

  /// Whether what this phone knows of the family is a collection made after [r] that the server had not heard of when it
  /// answered: this phone's own, or one the hub told it about. The clocks of the phones decide only when nothing else does.
  Future<bool> _newerHere(
    Reversal r,
    RecipientFacts? facts,
    Set<String> known, {
    required bool unsure,
  }) async {
    final at = r.at;
    if (at == null || facts?.status != 'collected') return false;
    if (known.contains(facts!.collectionId)) return false;
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(r.id))).getSingleOrNull();
    final data = row == null
        ? const <String, dynamic>{}
        : jsonDecode(row.dataJson) as Map<String, dynamic>;
    // Collected by the downloaded list or the feed: the server knows it.
    final fromServer =
        data['status'] == 'collected' && data['heardHere'] != true;
    if (fromServer && !unsure) return false;
    return DateTime.tryParse(facts.collectedAt ?? '')?.isAfter(at) ?? false;
  }

  /// The ids of the handovers of this phone that the server took.
  Future<Set<String>> _sentCollections() async => {
    for (final r in await (db.select(
      db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.sent))).get())
      if (QueueEntry.fromRow(r) case final e
          when e.isCollection && e.itemId != null)
        e.itemId!,
  };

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

  /// The handovers this phone sent for [recipientId] no longer count as collected (see [ScanFacts]): the server undid them.
  /// Returns whether there were any.
  Future<bool> _markReversed(String recipientId) async {
    var any = false;
    final sent = await (db.select(
      db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.sent))).get();
    for (final r in sent) {
      final entry = QueueEntry.fromRow(r);
      if (!entry.isCollection ||
          entry.recipientId != recipientId ||
          entry.reversed) {
        continue;
      }
      await (db.update(db.queueItems)..where((t) => t.id.equals(r.id))).write(
        QueueItemsCompanion(resultJson: Value(entry.reversedResultJson)),
      );
      any = true;
    }
    return any;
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
