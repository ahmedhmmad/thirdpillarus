import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import '../api/client.dart';
import '../api/errors.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../handover/receipt.dart';
import 'queue_sender.dart';

/// What one [FileUploader.flush] did.
class UploadResult {
  const UploadResult({
    this.uploaded = 0,
    this.refused = 0,
    this.networkError = false,
  });

  final int uploaded;

  /// Files the server refused for good (`file_mismatch` twice, `file_not_expected` of a handover it holds...).
  final int refused;

  /// No answer, a cut PUT or a 5xx: the same files go again, from the presign, on the next flush.
  final bool networkError;
}

/// Uploads the receipt files of handovers the server holds (call 8): presign, PUT, complete. Files are at most 2 MB, so a
/// cut upload starts again from the presign; the server's answers decide the rest.
///
/// Rows it takes: `ready`, and `unconfirmed` (written before a handover was posted and never settled: a held-trust
/// handover without an answer, the app stopped, the bookkeeping failed). For an `unconfirmed` row the presign is the
/// question "does the server hold the handover?": success means it does (upload it); 409 `file_not_expected` means it does
/// not (the row and the bytes are deleted); 409 `file_already_uploaded` means it does and has the file (done).
///
/// Whose files: the signed-in user's own, or those of a country where the user is a Country Manager (the server's
/// `queue_owner_only`). Another user's rows are neither uploaded nor resolved.
class FileUploader implements UploadRun {
  FileUploader({
    required this.db,
    required this.api,
    required this.filesDir,
    this.onReachable,
  });

  final AppDatabase db;
  final ApiClient api;
  final Future<Directory> Function() filesDir;
  final void Function(bool reachable)? onReachable;

  /// Goes up whenever a file row changed.
  final revision = ValueNotifier<int>(0);

  Future<UploadResult>? _current;

  @override
  Future<UploadResult> flush() =>
      _current ??= _run().whenComplete(() => _current = null);

  Future<UploadResult> _run() async {
    final s = await db.currentSession();
    if (s == null) return const UploadResult();
    final user = Session.fromRow(s);
    final rows =
        await (db.select(db.files)
              ..where(
                (t) => t.status.isIn([
                  FileStatus.ready.name,
                  FileStatus.unconfirmed.name,
                ]),
              )
              ..orderBy([(t) => OrderingTerm.asc(t.id)]))
            .get();
    var uploaded = 0;
    var refused = 0;
    var network = false;
    for (final row in rows) {
      final mine =
          row.ownerUserId == user.userId ||
          (row.countryId.isNotEmpty &&
              user.leadCountryIds.contains(row.countryId));
      if (!mine) continue;
      final step = await _one(row);
      if (step == _Step.uploaded) uploaded++;
      if (step == _Step.refused) refused++;
      if (step == _Step.network) {
        network = true;
        break;
      }
      if (step == _Step.stop) break;
    }
    if (uploaded + refused > 0) revision.value++;
    return UploadResult(
      uploaded: uploaded,
      refused: refused,
      networkError: network,
    );
  }

  Future<File> _file(StoredFile row) async =>
      File(p.join((await filesDir()).path, row.path));

  Future<_Step> _one(StoredFile start) async {
    var row = start;
    var recomputed = false;
    final headers = row.countryId.isEmpty
        ? null
        : {'x-country-id': row.countryId};
    while (true) {
      await db.customUpdate(
        'UPDATE files SET attempts = attempts + 1 WHERE id = ?',
        variables: [Variable.withInt(row.id)],
        updates: {db.files},
      );
      final file = await _file(row);
      final Uint8List bytes;
      try {
        bytes = await file.readAsBytes();
      } on FileSystemException {
        await _set(row.id, FileStatus.rejected, error: 'file_lost');
        return _Step.refused;
      }

      try {
        final presigned = await api.post(
          '/api/field/files/presign',
          body: {
            'collectionId': row.collectionId,
            'kind': row.kind,
            'sha256': row.sha256,
            'size': row.size,
            'contentType': ReceiptFile.contentTypeOf(row.kind),
          },
          headers: headers,
        ) as Map<String, dynamic>;
        onReachable?.call(true);
        // The server holds the handover: an unconfirmed row is settled.
        if (row.status == FileStatus.unconfirmed) {
          await _set(row.id, FileStatus.ready);
          row = row.copyWith(status: FileStatus.ready);
        }
        await api.putBytes(
          presigned['url'] as String,
          bytes,
          contentType: ReceiptFile.contentTypeOf(row.kind),
        );
        await api.post(
          '/api/field/files/complete',
          body: {'collectionId': row.collectionId, 'kind': row.kind},
          headers: headers,
        );
        await _done(row, file);
        return _Step.uploaded;
      } on ApiUnreachable {
        onReachable?.call(false);
        return _Step.network;
      } on TypeError {
        return _Step.network;
      } on ApiError catch (e) {
        switch (e.code) {
          case 'file_already_uploaded':
            await _done(row, file);
            return _Step.uploaded;
          case 'file_not_expected':
            if (row.status == FileStatus.unconfirmed) {
              // The server never heard of the handover: nothing to send, and the bytes have no use.
              await (db.delete(
                db.files,
              )..where((t) => t.id.equals(row.id))).go();
              await _remove(file);
              revision.value++;
              return _Step.next;
            }
            await _set(row.id, FileStatus.rejected, error: e.code);
            return _Step.refused;
          case 'file_mismatch':
            if (!recomputed) {
              recomputed = true;
              final hash = crypto.sha256.convert(bytes).toString();
              if (hash != row.sha256 || bytes.length != row.size) {
                // The bytes on disk are not what the row says: say it right once, and ask again.
                await (db.update(
                  db.files,
                )..where((t) => t.id.equals(row.id))).write(
                  FilesCompanion(
                    sha256: Value(hash),
                    size: Value(bytes.length),
                  ),
                );
                row = row.copyWith(sha256: hash, size: bytes.length);
                continue;
              }
            }
            await _set(row.id, FileStatus.rejected, error: e.code);
            return _Step.refused;
          default:
            if (e.status >= 500) return _Step.network;
            // Someone else's handover (queue_owner_only), a permission, an old app, a revoked phone: the file stays as it is
            // and the refusal is kept for the queue screen. Nothing more can be done in this round.
            await (db.update(db.files)..where((t) => t.id.equals(row.id)))
                .write(FilesCompanion(lastError: Value(e.code)));
            revision.value++;
            return e.status == 401 || e.status == 426 || e.status == 403
                ? _Step.stop
                : _Step.next;
        }
      }
    }
  }

  Future<void> _set(int id, FileStatus status, {String? error}) async {
    await (db.update(db.files)..where((t) => t.id.equals(id))).write(
      FilesCompanion(status: Value(status), lastError: Value(error)),
    );
    revision.value++;
  }

  /// Uploaded: the server has the bytes, so the phone does not need them.
  Future<void> _done(StoredFile row, File file) async {
    await _set(row.id, FileStatus.uploaded);
    await _remove(file);
  }

  Future<void> _remove(File file) async {
    try {
      if (await file.exists()) await file.delete();
      final dir = file.parent;
      if (await dir.exists() && (await dir.list().isEmpty)) await dir.delete();
    } on FileSystemException {
      // The row says what matters; a leftover private file is harmless.
    }
  }
}

enum _Step { uploaded, refused, next, network, stop }
