import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:path/path.dart' as p;

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../data/key_store.dart';
import '../sync/downloader.dart';
import '../sync/manifest_verifier.dart';
import '../sync/queue_entry.dart';

/// Why everything on the phone is being deleted.
enum WipeReason {
  /// The person signed out (the queue was sent first, or they chose to delete what could not be sent).
  signOut,

  /// The server said the phone was removed from field work (403 `device_revoked`).
  deviceRevoked,

  /// An administrator ordered the phone wiped (410 `device_wipe`).
  deviceWipe,
}

/// What [Wiper.all] did.
class WipeReport {
  const WipeReport({this.lost = 0, this.confirmed = false});

  /// Handovers and denials that were still unsent and were deleted with everything else.
  final int lost;

  /// Whether the server has been told (`POST /api/field/devices/wiped`). Only asked for an order or a revoke.
  final bool confirmed;
}

/// What on this phone has not reached the server yet.
class Unsent {
  const Unsent({this.waiting = 0, this.rejected = 0, this.files = 0});

  /// Queue items still waiting to be sent.
  final int waiting;

  /// Queue items the server refused.
  final int rejected;

  /// Receipt files not uploaded (waiting for their handover, for their turn, or refused).
  final int files;

  int get total => waiting + rejected + files;

  /// Something a send can still carry (not a refusal).
  bool get canSend => waiting + files > 0;
}

/// Deletes what plan call 17 says is to be deleted: a distribution's rows and receipt files (closed and fully synced; 14
/// days after its date; a lockdown), or everything (sign-out, a revoked phone, a wipe order).
///
/// Whatever is deleted unsent is never silent: a distribution wipe leaves a `lost` stub per item for the queue screen
/// (see [QueueStatus.lost]); [all] reports how many it deleted.
class Wiper {
  Wiper({
    required this.db,
    required this.filesDir,
    KeyStore? keys,
    this.api,
    this.rekey,
    DateTime Function()? clock,
    this.onChanged,
  }) : keys = keys ?? KeyStore(),
       _clock = clock ?? DateTime.now;

  /// Plan call 17: a distribution is deleted this many days after its date, synced or not.
  static const retentionDays = 14;

  final AppDatabase db;
  final Future<Directory> Function() filesDir;
  final KeyStore keys;
  final ApiClient? api;

  /// Re-encrypts the open database under a new key (`PRAGMA rekey`), so the old key opens nothing. Null on a host test.
  final Future<void> Function(String newKey)? rekey;
  final DateTime Function() _clock;

  /// Told after anything was deleted, so screens read again.
  void Function()? onChanged;

  // ---- one distribution

  /// The distribution's date, from its package header (`YYYY-MM-DD`), or null.
  static DateTime? _dateOf(String headerJson) {
    try {
      final h = jsonDecode(headerJson);
      final d = h is Map ? h['date'] : null;
      if (d is! String) return null;
      final p = DateTime.parse(d);
      return DateTime.utc(p.year, p.month, p.day);
    } on Object {
      return null;
    }
  }

  static String? _statusOf(String headerJson) {
    try {
      final h = jsonDecode(headerJson);
      return h is Map ? h['status'] as String? : null;
    } on Object {
      return null;
    }
  }

  /// distribution id -> (package header JSON) for every package on the phone.
  Future<Map<String, String>> _packages() async {
    final out = <String, String>{};
    for (final row in await db.select(db.distributions).get()) {
      final m = PackageManifest.tryParse(jsonDecode(row.manifestJson));
      if (m != null) out[m.distributionId] = row.headerJson;
    }
    return out;
  }

  Future<List<QueueEntry>> _queueOf(String distributionId) async => [
    for (final r in await db.select(db.queueItems).get())
      if (QueueEntry.fromRow(r).distributionId == distributionId)
        QueueEntry.fromRow(r),
  ];

  /// The file rows of a distribution: by their own distribution, or (rows from before schema 6) by the queue row of
  /// their handover.
  Future<List<StoredFile>> _filesOf(
    String distributionId,
    List<QueueEntry> queue,
  ) async {
    final collections = {
      for (final e in queue)
        if (e.itemId != null) e.itemId!,
    };
    return [
      for (final f in await db.select(db.files).get())
        if (f.distributionId == distributionId ||
            (f.distributionId.isEmpty && collections.contains(f.collectionId)))
          f,
    ];
  }

  /// "Closed and fully synced": every queue item of this distribution was taken by the server (none waiting, none
  /// refused) and every receipt file of it is uploaded. A refused item or file keeps the distribution on the phone (until
  /// the 14 days) so a person can still see and fix it.
  Future<bool> isSettled(String distributionId) async {
    final queue = await _queueOf(distributionId);
    final open = queue.any(
      (e) =>
          e.status == QueueStatus.waiting || e.status == QueueStatus.rejected,
    );
    if (open) return false;
    final files = await _filesOf(distributionId, queue);
    return files.every((f) => f.status == FileStatus.uploaded);
  }

  /// Deletes a distribution now: its rows, its receipt files (rows and bytes) and its sent queue items. Items still
  /// waiting or refused become `lost` stubs, so the queue screen says they were deleted unsent. Returns how many.
  Future<int> distribution(String distributionId) async {
    final queue = await _queueOf(distributionId);
    final files = await _filesOf(distributionId, queue);
    final collections = {
      for (final e in queue)
        if (e.itemId != null) e.itemId!,
      for (final f in files) f.collectionId,
    };
    // Bytes first: if one cannot be deleted this throws and the rows stay, so the next try finds it again.
    for (final id in collections) {
      await _deleteReceipts(id);
    }
    var lost = 0;
    await db.transaction(() async {
      for (final e in queue) {
        if (e.status == QueueStatus.lost) continue;
        if (e.status == QueueStatus.sent) {
          await (db.delete(
            db.queueItems,
          )..where((t) => t.id.equals(e.id))).go();
        } else {
          await (db.update(
            db.queueItems,
          )..where((t) => t.id.equals(e.id))).write(
            QueueItemsCompanion(
              status: const Value(QueueStatus.lost),
              payloadJson: Value(jsonEncode(_stub(e))),
              resultJson: Value(
                jsonEncode({'result': 'lost', 'error': 'wipe_unsent'}),
              ),
            ),
          );
          lost++;
        }
      }
      await (db.delete(
        db.files,
      )..where((t) => t.id.isIn([for (final f in files) f.id]))).go();
      await deleteDistributionData(db, distributionId);
    });
    onChanged?.call();
    return lost;
  }

  /// What is kept of an item deleted unsent: that it existed, when, where and whose; nothing of the family.
  Map<String, Object?> _stub(QueueEntry e) => {
    'type': e.type,
    'distributionId': e.distributionId,
    (e.isCollection ? 'collection' : 'denial'): {
      'id': e.itemId,
      'deviceTime': e.deviceTime,
    },
    'stationName': e.stationName,
    'ownerName': e.ownerName,
    'countryId': e.countryId,
    'countryCode': e.countryCode,
  };

  Future<void> _deleteReceipts(String collectionId) async {
    final dir = Directory(
      p.join((await filesDir()).path, 'receipts', collectionId),
    );
    if (await dir.exists()) await dir.delete(recursive: true);
  }

  /// Deletes every closed or cancelled distribution on the phone that is settled (the queue was sent and the files
  /// uploaded since the server last said it was closed). Returns how many were deleted.
  Future<int> settledClosed() async {
    var n = 0;
    for (final e in (await _packages()).entries) {
      final status = _statusOf(e.value);
      if (status != 'closed' && status != 'cancelled') continue;
      if (!await isSettled(e.key)) continue;
      await distribution(e.key);
      n++;
    }
    return n;
  }

  // ---- 14 days

  /// The distributions whose date is 14 or more days behind the phone's clock ([now]) or the server's date
  /// ([serverDate], from its last answer; the phone's clock may be wrong).
  Future<List<String>> expired({DateTime? now, DateTime? serverDate}) async {
    final phone = (now ?? _clock()).toLocal();
    final phoneDay = DateTime.utc(phone.year, phone.month, phone.day);
    final server = serverDate?.toUtc();
    final serverDay = server == null
        ? null
        : DateTime.utc(server.year, server.month, server.day);
    final out = <String>[];
    for (final e in (await _packages()).entries) {
      final date = _dateOf(e.value);
      if (date == null) continue;
      final due = date.add(const Duration(days: retentionDays));
      if (!phoneDay.isBefore(due) ||
          (serverDay != null && !serverDay.isBefore(due))) {
        out.add(e.key);
      }
    }
    return out;
  }

  /// Deletes the [expired] distributions, synced or not. Returns the items lost unsent.
  Future<int> wipeExpired({DateTime? now, DateTime? serverDate}) async {
    var lost = 0;
    for (final id in await expired(now: now, serverDate: serverDate)) {
      lost += await distribution(id);
    }
    return lost;
  }

  // ---- everything

  /// What has not reached the server: the sign-out question.
  Future<Unsent> unsent() async {
    final queue = await db.select(db.queueItems).get();
    final files = await db.select(db.files).get();
    return Unsent(
      waiting: queue.where((r) => r.status == QueueStatus.waiting).length,
      rejected: queue.where((r) => r.status == QueueStatus.rejected).length,
      files: files.where((f) => f.status != FileStatus.uploaded).length,
    );
  }

  /// Deletes everything on the phone: all rows, every receipt file, the session and the database key. Unsent items go
  /// too (the count is in the report); callers send first. The device id is kept: it is who this phone is to the server,
  /// and a revoked phone must not become a new one. For a revoke or an order the server is then told, with the token the
  /// session had (no answer: [WipeReport.confirmed] is false and the next sign-in says it).
  Future<WipeReport> all({required WipeReason reason}) async {
    final token = (await db.currentSession())?.token;
    final unsent = await this.unsent();
    Object? failure;
    StackTrace? trace;
    try {
      final dir = Directory(p.join((await filesDir()).path, 'receipts'));
      if (await dir.exists()) await dir.delete(recursive: true);
      await db.transaction(() async {
        for (final t in db.allTables) {
          await db.delete(t).go();
        }
      });
      await db.customStatement('VACUUM');
      await keys.rotate(rekey);
    } on Object catch (e, s) {
      failure = e;
      trace = s;
    }
    onChanged?.call();

    // The server is told even when a step above failed: what the phone could delete it did, and the order is answered.
    var confirmed = false;
    if (reason != WipeReason.signOut && token != null && api != null) {
      try {
        await api!.post('/api/field/devices/wiped', bearer: token);
        confirmed = true;
      } on ApiUnreachable {
        // Told the next time the phone signs in while online.
      } on ApiError {
        // The server did not take it (not registered, another user's phone): nothing more this phone can do.
      }
    }
    if (failure != null) Error.throwWithStackTrace(failure, trace!);
    return WipeReport(
      lost: unsent.waiting + unsent.rejected,
      confirmed: confirmed,
    );
  }
}
