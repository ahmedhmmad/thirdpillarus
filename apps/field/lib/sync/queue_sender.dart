import 'dart:async';
import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../util/uuid.dart';
import 'file_uploader.dart';
import 'queue_entry.dart';

/// What [QueueSender] needs of the file uploader (a fake in tests).
abstract interface class UploadRun {
  Future<UploadResult> flush();
}

/// What one [QueueSender.flush] did.
class FlushResult {
  const FlushResult({
    this.sent = 0,
    this.rejected = 0,
    this.failed = 0,
    this.heldBack = 0,
    this.networkError = false,
    this.error,
  });

  /// Items the server took (accepted, replay or duplicate) and items it refused.
  final int sent;
  final int rejected;

  /// Items the server had a fault with and saved nothing of: they wait and are sent again after a pause.
  final int failed;

  /// Waiting items of another user that this user may not send (call 10): not sent, said on the queue screen.
  final int heldBack;

  /// No answer (or a 5xx): the same batch is sent again after a pause.
  final bool networkError;

  /// A refusal of the whole batch (a phone the server does not know, an unreadable body...): nothing is retried by itself.
  final ApiError? error;
}

/// Sends the queue of handovers and scan denials to `POST /api/field/sync`, in batches of up to [batchSize], and applies
/// the server's answer to each item. Network trouble keeps the items, resends the same batch under the same `batchId`
/// and backs off 5 s, 15 s, 60 s, then every 5 minutes.
class QueueSender {
  QueueSender({
    required this.db,
    required this.api,
    DateTime Function()? clock,
    this.files,
    this.recovery,
    bool Function()? isOnline,
    Timer Function(Duration, void Function())? schedule,
    this.onReachable,
    String Function()? newBatchId,
  }) : _clock = clock ?? DateTime.now,
       _isOnline = isOnline ?? (() => true),
       _schedule = schedule ?? ((d, f) => Timer(d, f)),
       _newBatchId = newBatchId ?? uuidV4;

  /// The server takes at most this many items in one request.
  static const batchSize = 100;

  /// The pauses after the first, second and third failure in a row; every later one waits [backoffLong].
  static const backoff = [
    Duration(seconds: 5),
    Duration(seconds: 15),
    Duration(seconds: 60),
  ];
  static const backoffLong = Duration(minutes: 5);

  final AppDatabase db;
  final ApiClient api;
  final DateTime Function() _clock;
  final bool Function() _isOnline;
  final Timer Function(Duration, void Function()) _schedule;
  final String Function() _newBatchId;

  /// Runs after each send, so files of handovers just accepted go up in the same round.
  final UploadRun? files;
  final ({String owner, String token, Set<String> ids})? recovery;

  /// Told whether the server answered (true) or could not be reached (false).
  final void Function(bool reachable)? onReachable;

  /// Goes up whenever the queue changed, so screens read it again.
  final revision = ValueNotifier<int>(0);

  /// What the last flush did (the queue screen says when it could not reach the server, or was refused).
  FlushResult? lastResult;

  /// When the next automatic retry is due, or null.
  DateTime? retryAt;

  Timer? _timer;
  int _failures = 0;

  /// Whether a flush is running now.
  bool get running => _current != null;
  Future<FlushResult>? _current;
  bool _dirty = false;
  bool _forced = false;
  bool _disposed = false;

  /// The batch that got no answer: its id and the rows in it, sent again first and under the same id.
  ({String id, List<int> rows})? _retry;

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
    revision.dispose();
  }

  /// Drops the pending automatic retry (after a wipe there is nothing left to retry).
  void cancelRetry() {
    _timer?.cancel();
    _timer = null;
    retryAt = null;
    _retry = null;
  }

  /// Sends what waits, now. A flush asked for while one runs makes that one go round again once it is done.
  ///
  /// [force] sends even when the phone believes it is offline: that belief is only the last answer the app saw and can be
  /// stale. A retry the backoff timer fires is forced for that reason (the send itself finds out), and so is the last send
  /// before a wipe (what cannot be sent then is lost).
  Future<FlushResult> flush({bool force = false}) {
    if (force) _forced = true;
    final running = _current;
    if (running != null) {
      _dirty = true;
      return running;
    }
    return _current = _run().whenComplete(() {
      _forced = false;
      _current = null;
    });
  }

  Future<FlushResult> _run() async {
    FlushResult result;
    do {
      _dirty = false;
      final force = _forced;
      _forced = false;
      result = await _once(force: force);
    } while (_dirty && !result.networkError && result.error == null);
    return result;
  }

  /// Marks every waiting row that holds nothing the server could read (not a handover or a denial, or no ids) as
  /// rejected with `item_unreadable`, whoever owns it: it could never be sent, so left waiting it would keep the queue
  /// from ever being empty. The queue screen shows it. Returns how many.
  Future<int> rejectUnreadable() async {
    var n = 0;
    final waiting = await (db.select(
      db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.waiting))).get();
    for (final r in waiting) {
      if (QueueEntry.fromRow(r).toSyncItem() != null) continue;
      await (db.update(db.queueItems)..where((t) => t.id.equals(r.id))).write(
        QueueItemsCompanion(
          status: const Value(QueueStatus.rejected),
          resultJson: Value(
            jsonEncode({'result': 'rejected', 'error': 'item_unreadable'}),
          ),
        ),
      );
      n++;
    }
    if (n > 0) _changed();
    return n;
  }

  Future<FlushResult> _once({bool force = false}) async {
    final scope = recovery;
    if (scope == null) await rejectUnreadable();
    if (!force && !_isOnline()) return const FlushResult();
    final session = scope == null ? await db.currentSession() : null;
    if (session == null && scope == null) return const FlushResult();
    final user = session == null ? null : Session.fromRow(session);

    final waiting = [
      for (final r
          in await (db.select(db.queueItems)
                ..where((t) => t.status.equalsValue(QueueStatus.waiting))
                ..orderBy([(t) => OrderingTerm.asc(t.id)]))
              .get())
        QueueEntry.fromRow(r),
    ];
    final mine = waiting
        .where(
          (e) => scope == null
              ? e.mayBeSentBy(user!)
              : e.ownerUserId == scope.owner &&
                    !e.payload.containsKey('relay') &&
                    scope.ids.contains(e.itemId) &&
                    e.toSyncItem() != null,
        )
        .toList();
    final heldBack = waiting.length - mine.length;

    final batches = <({String id, List<QueueEntry> items})>[];
    final retry = _retry;
    var rest = mine;
    if (retry != null) {
      final again = [
        for (final e in mine)
          if (retry.rows.contains(e.id)) e,
      ];
      if (again.isNotEmpty) batches.add((id: retry.id, items: again));
      rest = [
        for (final e in mine)
          if (!retry.rows.contains(e.id)) e,
      ];
      _retry = null;
    }
    for (var i = 0; i < rest.length; i += batchSize) {
      batches.add((
        id: _newBatchId(),
        items: rest.sublist(i, (i + batchSize).clamp(0, rest.length)),
      ));
    }

    var sent = 0;
    var rejected = 0;
    var failed = 0;
    var network = false;
    ApiError? error;
    final deviceId = await api.deviceId();
    for (final batch in batches) {
      try {
        final body = await api.post(
          '/api/field/sync',
          bearer: scope?.token,
          body: {
            'batchId': batch.id,
            'deviceId': deviceId,
            'items': [for (final e in batch.items) e.toSyncItem()],
          },
          timeout: ApiClient.backgroundTimeout,
        ) as Map<String, dynamic>;
        onReachable?.call(true);
        final counts = await _apply(batch.items, body);
        sent += counts.$1;
        rejected += counts.$2;
        failed += counts.$3;
      } on ApiUnreachable {
        onReachable?.call(false);
        _retry = (id: batch.id, rows: [for (final i in batch.items) i.id]);
        network = true;
        break;
      } on ApiError catch (e) {
        onReachable?.call(e.status < 500);
        // A server that is down or busy (5xx), a request that timed out in front of it (408) or a rate limit (429) is not a refusal
        // of the batch: it is sent again, under the same id, with the backoff.
        if (e.status >= 500 || e.status == 408 || e.status == 429) {
          _retry = (id: batch.id, rows: [for (final i in batch.items) i.id]);
          network = true;
        } else {
          error = e;
        }
        break;
      } on TypeError {
        // An answer that is not a sync result (a proxy page): the items stay; nothing is lost, the batch is tried again.
        _retry = (id: batch.id, rows: [for (final i in batch.items) i.id]);
        network = true;
        break;
      }
    }

    if (!network && error == null && files != null) {
      final up = await files!.flush();
      if (up.networkError) network = true;
    }
    _settle(network || failed > 0);
    final result = FlushResult(
      sent: sent,
      rejected: rejected,
      failed: failed,
      heldBack: heldBack,
      networkError: network,
      error: error,
    );
    final changed =
        sent + rejected + failed > 0 ||
        result.networkError != lastResult?.networkError ||
        result.error?.code != lastResult?.error?.code;
    lastResult = result;
    if (changed) _changed();
    return result;
  }

  /// Applies each item's answer. Returns (taken, refused, failed on the server).
  Future<(int, int, int)> _apply(
    List<QueueEntry> items,
    Map<String, dynamic> body,
  ) async {
    final answers = <String, Map<String, dynamic>>{};
    for (final a in (body['items'] as List? ?? const [])) {
      if (a is Map<String, dynamic> && a['id'] is String) {
        answers[a['id'] as String] = a;
      }
    }
    var taken = 0;
    var refused = 0;
    var failed = 0;
    for (final e in items) {
      final a = answers[e.itemId];
      if (a == null) continue;
      final status = a['status'];
      final ok =
          status == 'accepted' || status == 'replay' || status == 'duplicate';
      if (status == 'retry') {
        // The item and its files stay as they are; the queue screen says why it still waits.
        await (db.update(db.queueItems)..where((t) => t.id.equals(e.id))).write(
          QueueItemsCompanion(
            attempts: Value(e.row.attempts + 1),
            resultJson: Value(
              jsonEncode({
                'result': status,
                'error': ?a['error'],
                'params': ?a['params'],
              }),
            ),
          ),
        );
        failed++;
        continue;
      }
      if (!ok && status != 'rejected') continue;
      await db.transaction(() async {
        await (db.update(db.queueItems)..where((t) => t.id.equals(e.id))).write(
          QueueItemsCompanion(
            status: Value(ok ? QueueStatus.sent : QueueStatus.rejected),
            attempts: Value(e.row.attempts + 1),
            resultJson: Value(
              jsonEncode({
                'result': status,
                'error': ?a['error'],
                'params': ?a['params'],
                'flags': ?a['flags'],
              }),
            ),
          ),
        );
        if (e.isCollection) {
          // The server holds the handover: its files may go up. If it refused it, they must never go up (they stay, flagged,
          // for a resend after the cause is fixed).
          await (db.update(db.files)..where(
                (t) =>
                    t.collectionId.equals(e.itemId!) &
                    t.status.isIn([
                      FileStatus.pendingHandover.name,
                      FileStatus.unconfirmed.name,
                    ]),
              ))
              .write(
                FilesCompanion(
                  status: Value(ok ? FileStatus.ready : FileStatus.rejected),
                ),
              );
        }
      });
      ok ? taken++ : refused++;
    }
    return (taken, refused, failed);
  }

  /// A rejected item goes back to waiting, with its files, after whoever had to fix the cause did (a distribution
  /// reopened, a permission given). The same UUID is sent again; the server answers by it.
  Future<void> resend(int id) async {
    final e = QueueEntry.fromRow(
      await (db.select(
        db.queueItems,
      )..where((t) => t.id.equals(id))).getSingle(),
    );
    await db.transaction(() async {
      await (db.update(db.queueItems)..where((t) => t.id.equals(id))).write(
        const QueueItemsCompanion(
          status: Value(QueueStatus.waiting),
          resultJson: Value(null),
        ),
      );
      if (e.isCollection && e.itemId != null) {
        // Files the server refused for who sent them are asked about again too (the cause may have been fixed).
        await (db.update(db.files)..where(
              (t) =>
                  t.collectionId.equals(e.itemId!) &
                  t.status.equalsValue(FileStatus.blocked),
            ))
            .write(
              const FilesCompanion(
                status: Value(FileStatus.ready),
                lastError: Value(null),
              ),
            );
        await (db.update(db.files)..where(
              (t) =>
                  t.collectionId.equals(e.itemId!) &
                  t.status.equalsValue(FileStatus.rejected),
            ))
            .write(
              const FilesCompanion(
                status: Value(FileStatus.pendingHandover),
                lastError: Value(null),
              ),
            );
      }
    });
    _changed();
  }

  void _settle(bool network) {
    _timer?.cancel();
    _timer = null;
    retryAt = null;
    if (!network) {
      _failures = 0;
      return;
    }
    final delay = _failures < backoff.length ? backoff[_failures] : backoffLong;
    _failures++;
    if (_disposed) return;
    retryAt = _clock().add(delay);
    _timer = _schedule(delay, () {
      _timer = null;
      if (!_disposed) unawaited(flush(force: true));
    });
  }

  void _changed() {
    if (!_disposed) revision.value++;
  }
}
