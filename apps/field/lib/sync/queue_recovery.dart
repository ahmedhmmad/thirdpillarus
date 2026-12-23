import 'dart:io';

import '../api/client.dart';
import '../data/db.dart';
import 'file_uploader.dart';
import 'queue_entry.dart';
import 'queue_sender.dart';

/// What [QueueRecovery.send] did.
class RecoveryOutcome {
  const RecoveryOutcome({this.ok = false, this.sent = false, this.open = 0});

  /// Everything that can be sent this way is with the server.
  final bool ok;

  /// Something was sent.
  final bool sent;

  /// Saves of this person without an answer: only the next Save for that family settles them, so they stay.
  final int open;
}

/// A foreground attempt with a short-lived bearer. No session row, package
/// access, personal details, background retries or ordinary sign-in hooks.
class QueueRecovery {
  QueueRecovery(this.db, this.api, this.filesDir);
  final AppDatabase db;
  final ApiClient api;
  final Future<Directory> Function() filesDir;

  Future<Map<String, Set<String>>> _pending() async {
    final ids = <String, Set<String>>{};
    for (final row in await (db.select(
      db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.waiting))).get()) {
      final entry = QueueEntry.fromRow(row);
      if (entry.payload.containsKey('relay') || entry.toSyncItem() == null) {
        continue;
      }
      (ids[row.ownerUserId] ??= {}).add(entry.itemId!);
    }
    for (final row
        in await (db.select(db.files)..where(
              (t) => t.status.isIn([
                FileStatus.ready.name,
                FileStatus.unconfirmed.name,
                FileStatus.blocked.name,
              ]),
            ))
            .get()) {
      (ids[row.ownerUserId] ??= {}).add(row.collectionId);
    }
    return ids;
  }

  Future<bool> hasPending() async => (await _pending()).isNotEmpty;

  Future<RecoveryOutcome> send(String idToken) async {
    final pending = await _pending();
    final ids = pending.values.expand((v) => v).take(1000).toSet();
    if (ids.isEmpty) return const RecoveryOutcome();
    final result = await api.post(
      '/api/auth/queue-exchange',
      auth: false,
      body: {
        'deviceId': await api.deviceId(),
        'idToken': idToken,
        'itemIds': ids.toList(),
      },
      timeout: ApiClient.backgroundTimeout,
    ) as Map;
    final token = result['token'] as String;
    try {
      final owner = result['userId'] as String;
      final own = pending[owner]?.intersection(ids);
      if (own == null || own.isEmpty) return const RecoveryOutcome();
      final scope = (owner: owner, token: token, ids: own);
      final files = FileUploader(
        db: db,
        api: api,
        filesDir: filesDir,
        recovery: scope,
      );
      final queue = QueueSender(
        db: db,
        api: api,
        files: files,
        recovery: scope,
      );
      try {
        await files.unblock();
        final sent = await queue.flush(force: true);
        final left = (await _pending())[owner] ?? const <String>{};
        final open = {
          for (final a in await db.openAttempts(owner)) a.collectionId,
        };
        return RecoveryOutcome(
          ok:
              sent.error == null &&
              !sent.networkError &&
              sent.rejected == 0 &&
              left.difference(open).isEmpty,
          sent: own.difference(left).isNotEmpty,
          open: open.length,
        );
      } finally {
        queue.dispose();
        files.revision.dispose();
      }
    } finally {
      try {
        await api.post('/api/auth/logout', bearer: token);
      } on Object {
        // A dropped logout cannot extend the server's absolute ten-minute limit.
      }
    }
  }
}
