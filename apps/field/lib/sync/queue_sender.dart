import 'dart:async';
import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../handover/receipt.dart' show intakeFilePrefix;
import '../security/wiper.dart' show medicalNoticeKey;
import '../util/uuid.dart';
import 'file_uploader.dart';
import 'queue_entry.dart';

/// What [QueueSender] needs of the file uploader (a fake in tests).
abstract interface class UploadRun {
  /// Uploads the files of handovers or, with [registrations], only those of registrations. [pause] is asked before each file:
  /// true ends the run there.
  Future<UploadResult> flush({
    bool registrations = false,
    bool Function()? pause,
  });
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
///
/// Registrations of families never hold a handover back. They go after the handovers and their files, each alone in its batch, with
/// a backoff of their own, and as soon as something new is to be sent the next one waits until that is gone.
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
  int _registrationFailures = 0;

  /// The timer fired while a flush was running.
  bool _retryDue = false;

  /// Whether a flush is running now.
  bool get running => _current != null;
  Future<FlushResult>? _current;
  bool _dirty = false;
  bool _forced = false;
  bool _disposed = false;

  /// The batch that got no answer: its id and the rows in it, sent again first and under the same id.
  ({String id, List<int> rows})? _retry;

  /// The registrations that got no answer (queue row -> batch id), the one that has waited longest first. They go again under the
  /// same id, behind the others, so one the server cannot take never holds the others back.
  final _unanswered = <int, String>{};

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
    _unanswered.clear();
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
    final registrations = _RegistrationRun();
    FlushResult result;
    bool stopped;
    do {
      _dirty = false;
      _retryDue = false;
      final force = _forced;
      _forced = false;
      (result, stopped) = await _once(registrations, force: force);
    } while (_dirty && (!stopped || _retryDue));
    // Nothing is awaited from here on: a flush asked for now must not find this one still running.
    if (registrations.trouble) {
      if (_timer == null) _retryAfter(_registrationFailures);
      _registrationFailures++;
    } else if (registrations.tried) {
      _registrationFailures = 0;
    }
    return result;
  }

  /// Marks every waiting row that holds nothing the server could read (nothing this app sends, or no ids) as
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

  /// Also whether the handovers met trouble, after which only the timer starts another round.
  Future<(FlushResult, bool)> _once(
    _RegistrationRun registrations, {
    bool force = false,
  }) async {
    final scope = recovery;
    if (scope == null) await rejectUnreadable();
    if (!force && !_isOnline()) return (const FlushResult(), false);
    final session = scope == null ? await db.currentSession() : null;
    if (session == null && scope == null) return (const FlushResult(), false);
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
    final intakes = mine.where((e) => e.isIntake).toList();
    mine.removeWhere((e) => e.isIntake);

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
        final counts = await _post(deviceId, batch.id, batch.items);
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
        if (_noAnswer(e)) {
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

    final reached = !network && error == null;
    if (reached && files != null) {
      final up = await files!.flush();
      if (up.networkError) network = true;
    }
    // Before the registrations: the retry of a handover does not wait for them.
    _settle(network || failed > 0);
    if (reached) {
      try {
        final counts = await _sendIntakes(registrations, intakes, deviceId);
        sent += counts.$1;
        rejected += counts.$2;
        failed += counts.$3;
      } on Object {
        registrations.unreached = true; // tried again with the backoff; the handovers of this flush are done
      }
    }
    final result = FlushResult(
      sent: sent,
      rejected: rejected,
      failed: failed,
      heldBack: heldBack,
      networkError: network || registrations.unreached,
      error: error ?? registrations.error,
    );
    final changed =
        sent + rejected + failed > 0 ||
        result.networkError != lastResult?.networkError ||
        result.error?.code != lastResult?.error?.code;
    lastResult = result;
    if (changed) _changed();
    return (result, network || error != null);
  }

  /// A server that is down or busy (5xx), a request that timed out in front of it (408) or a rate limit (429) is not a refusal
  /// of the batch: it is sent again, under the same id, with the backoff.
  static bool _noAnswer(ApiError e) =>
      e.status >= 500 || e.status == 408 || e.status == 429;

  Future<(int, int, int)> _post(
    String deviceId,
    String batchId,
    List<QueueEntry> items,
  ) async {
    final body = await api.post(
      '/api/field/sync',
      bearer: recovery?.token,
      body: {
        'batchId': batchId,
        'deviceId': deviceId,
        'items': [for (final e in items) e.toSyncItem()],
      },
      timeout: ApiClient.backgroundTimeout,
      saysOffline: !items.first.isIntake,
    ) as Map<String, dynamic>;
    onReachable?.call(true);
    return _apply(items, body);
  }

  /// Sends [intakes], each alone, and then the files of those the server has. It stops when another flush was asked for (the round
  /// after this one sends the handovers first) and tries nothing twice in one [run]. Returns (taken, refused, failed on the server).
  Future<(int, int, int)> _sendIntakes(
    _RegistrationRun run,
    List<QueueEntry> intakes,
    String deviceId,
  ) async {
    var taken = 0;
    var refused = 0;
    var failed = 0;
    if (run.unreached || run.error != null) return (0, 0, 0);
    final filesReady =
        files != null &&
        await (db.select(db.files)
                  ..where(
                    (t) =>
                        t.kind.like('$intakeFilePrefix%') &
                        t.status.equalsValue(FileStatus.ready),
                  )
                  ..limit(1))
                .getSingleOrNull() !=
            null;
    if (intakes.isEmpty && !filesReady) return (0, 0, 0);
    run.tried = true;
    final again = [..._unanswered.keys];
    final inTurn = [
      for (final e in intakes)
        if (!_unanswered.containsKey(e.id)) e,
      for (final id in again)
        for (final e in intakes)
          if (e.id == id) e,
    ];
    for (final listed in inTurn) {
      if (_dirty) return (taken, refused, failed);
      if (run.failed.contains(listed.id)) continue;
      // It may have been deleted (a wipe) since the queue was read.
      final row = await (db.select(
        db.queueItems,
      )..where((t) => t.id.equals(listed.id))).getSingleOrNull();
      if (row == null || row.status != QueueStatus.waiting) continue;
      final e = QueueEntry.fromRow(row);
      final batchId = _unanswered.remove(e.id) ?? _newBatchId();
      try {
        final counts = await _post(deviceId, batchId, [e]);
        taken += counts.$1;
        refused += counts.$2;
        failed += counts.$3;
        if (counts.$3 > 0) run.failed.add(e.id);
        continue;
      } on ApiUnreachable {
        // Not told as offline: it may be this one that is too large for the line, and handovers do not go offline for it.
        run.unreached = true;
      } on TypeError {
        run.unreached = true;
      } on ApiError catch (x) {
        if (x.status < 500) onReachable?.call(true);
        if (const {400, 413, 422}.contains(x.status)) {
          // The server cannot read this one, or it is too large: only this one is refused.
          await _refuse(e);
          refused++;
          continue;
        }
        if (_noAnswer(x)) {
          run.unreached = true;
        } else {
          run.error = x;
        }
      }
      _unanswered[e.id] = batchId;
      break;
    }
    if (_dirty || files == null) return (taken, refused, failed);
    // Also after a registration without an answer: it must not hold back the photos of the others.
    final up = await files!.flush(registrations: true, pause: () => _dirty);
    if (up.networkError) run.unreached = true;
    return (taken, refused, failed);
  }

  Future<void> _refuse(QueueEntry e) =>
      (db.update(db.queueItems)..where((t) => t.id.equals(e.id))).write(
        QueueItemsCompanion(
          status: const Value(QueueStatus.rejected),
          attempts: Value(e.row.attempts + 1),
          resultJson: Value(
            jsonEncode({'result': 'rejected', 'error': 'sync_item_invalid'}),
          ),
        ),
      );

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
                if (ok && e.isIntake)
                  'acceptedAt': _clock().toUtc().toIso8601String(),
              }),
            ),
            payloadJson: ok && e.isIntake
                ? Value(e.sentIntakeJson)
                : const Value.absent(),
          ),
        );
        if (ok && e.isIntake) {
          // The server has the family: the answers leave the phone, and the files may go up. After a refusal both stay as they are,
          // for whoever opens the registration again.
          await (db.delete(
            db.intakeDrafts,
          )..where((t) => t.id.equals(e.itemId!))).go();
          await (db.delete(
            db.meta,
          )..where((t) => t.key.equals(medicalNoticeKey(e.itemId!)))).go();
          await (db.update(db.files)..where(
                (t) =>
                    t.collectionId.equals(e.itemId!) &
                    t.status.equalsValue(FileStatus.pendingHandover),
              ))
              .write(const FilesCompanion(status: Value(FileStatus.ready)));
        }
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
    _retryAfter(_failures++);
  }

  void _retryAfter(int failures) {
    if (_disposed) return;
    final delay = failures < backoff.length ? backoff[failures] : backoffLong;
    retryAt = _clock().add(delay);
    _timer = _schedule(delay, () {
      _timer = null;
      if (_disposed) return;
      _retryDue = running;
      // Whatever goes wrong, what was not sent is still in the queue.
      flush(force: true).ignore();
    });
  }

  void _changed() {
    if (!_disposed) revision.value++;
  }
}

/// What one [QueueSender.flush] has learnt about the registrations: after trouble none is tried again before the next flush.
class _RegistrationRun {
  bool tried = false;

  /// No answer (or a 5xx), or something on this phone went wrong.
  bool unreached = false;

  /// A refusal that is not about the registration itself.
  ApiError? error;

  /// The queue rows the server had a fault with.
  final failed = <int>{};

  bool get trouble => unreached || failed.isNotEmpty;
}
