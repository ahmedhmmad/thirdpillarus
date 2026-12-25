import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../handover/attachments.dart';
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
/// While the handover is still in [Attempts] "does not" only means "not yet": the next Save sends it again, or the hub
/// phone sends it when it has internet. The files stay and are asked about on a later flush.
///
/// Receipt bytes stay with the recording user on the original phone.
///
/// The photos and signatures of registrations go the same way over their own routes, and only when asked for by
/// [flush]: those of handovers never wait for them.
class FileUploader implements UploadRun {
  FileUploader({
    required this.db,
    required this.api,
    required this.filesDir,
    this.recovery,
    this.onReachable,
    DateTime Function()? clock,
    Set<String>? inFlight,
    this.graceMargin = const Duration(seconds: 30),
  }) : _clock = clock ?? DateTime.now,
       inFlight = inFlight ?? <String>{};

  final DateTime Function() _clock;

  /// Collection ids whose online POST may still be running (Confirm's set): their `unconfirmed` rows are left alone.
  final Set<String> inFlight;

  /// An `unconfirmed` row is asked about only once it is older than the online timeout plus this: a POST that is still
  /// running (or a held-trust one that got no answer) has had time to land by then. Age is the file's own write time.
  final Duration graceMargin;

  final AppDatabase db;
  final ({String owner, String token, Set<String> ids})? recovery;
  final ApiClient api;
  final Future<Directory> Function() filesDir;
  final void Function(bool reachable)? onReachable;

  /// Goes up whenever a file row changed.
  final revision = ValueNotifier<int>(0);

  final _current = <bool, Future<UploadResult>>{};

  @override
  Future<UploadResult> flush({
    bool registrations = false,
    bool Function()? pause,
  }) => _current[registrations] ??= _run(registrations, pause).whenComplete(() {
    _current.remove(registrations);
  });

  Future<UploadResult> _run(bool registrations, bool Function()? pause) async {
    final scope = recovery;
    final owner = scope?.owner ?? (await db.currentSession())?.userId;
    if (owner == null) return const UploadResult();
    final rows =
        await (db.select(db.files)
              ..where(
                (t) => t.status.isIn([
                  FileStatus.ready.name,
                  FileStatus.unconfirmed.name,
                ]),
              )
              ..where((t) {
                final ofRegistration = t.kind.like('$intakeFilePrefix%');
                return registrations ? ofRegistration : ofRegistration.not();
              })
              ..orderBy([
                // One that keeps failing goes behind the others, so it cannot hold them back for good.
                if (registrations) (t) => OrderingTerm.asc(t.attempts),
                (t) => OrderingTerm.asc(t.id),
              ]))
            .get();
    var uploaded = 0;
    var refused = 0;
    var network = false;
    for (final row in rows) {
      if (pause?.call() ?? false) break;
      final mine =
          row.ownerUserId == owner &&
          (scope == null || scope.ids.contains(row.collectionId));
      if (!mine || !await _settled(row)) continue;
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

  /// Asks again about files the server refused for who is sending (see [FileStatus.blocked]).
  Future<void> unblock({String? collectionId}) async {
    final q = db.update(db.files)
      ..where((t) => t.status.equalsValue(FileStatus.blocked));
    final scope = recovery;
    if (scope != null) {
      q.where(
        (t) =>
            t.ownerUserId.equals(scope.owner) & t.collectionId.isIn(scope.ids),
      );
    }
    if (collectionId != null) {
      q.where((t) => t.collectionId.equals(collectionId));
    }
    await q.write(
      const FilesCompanion(
        status: Value(FileStatus.ready),
        lastError: Value(null),
      ),
    );
    revision.value++;
  }

  /// False while an `unconfirmed` row may still be about to be confirmed by its own POST.
  Future<bool> _settled(StoredFile row) async {
    if (row.status != FileStatus.unconfirmed) return true;
    if (inFlight.contains(row.collectionId)) return false;
    final file = await _file(row);
    final DateTime written;
    try {
      written = await file.lastModified();
    } on FileSystemException {
      return true; // nothing to wait for: the row resolves as a lost file
    }
    return _clock().difference(written) > api.timeout + graceMargin;
  }

  Future<File> _file(StoredFile row) async =>
      File(p.join((await filesDir()).path, row.path));

  Future<_Step> _one(StoredFile start) async {
    var row = start;
    var recomputed = false;
    final registration = row.kind.startsWith(intakeFilePrefix);
    final route = registration ? '/api/field/intake/files' : '/api/field/files';
    final file = registration
        ? {'fileId': row.kind.substring(intakeFilePrefix.length)}
        : {'collectionId': row.collectionId, 'kind': row.kind};
    final contentType = ReceiptFile.contentTypeOf(row.kind, path: row.path);
    final headers = row.countryId.isEmpty
        ? null
        : {'x-country-id': row.countryId};
    while (true) {
      await db.customUpdate(
        'UPDATE files SET attempts = attempts + 1 WHERE id = ?',
        variables: [Variable.withInt(row.id)],
        updates: {db.files},
      );
      final stored = await _file(row);
      final Uint8List bytes;
      try {
        bytes = await openReceiptFile(
          db,
          row.kind,
          row.path,
          await stored.readAsBytes(),
        );
      } on Object {
        await _set(row.id, FileStatus.rejected, error: 'file_lost');
        return _Step.refused;
      }

      try {
        final presigned = await api.post(
          '$route/presign',
          bearer: recovery?.token,
          body: {
            ...file,
            'sha256': row.sha256,
            'size': row.size,
            'contentType': contentType,
          },
          headers: headers,
          timeout: ApiClient.backgroundTimeout,
          saysOffline: !registration,
        ) as Map<String, dynamic>;
        onReachable?.call(true);
        // The server holds the handover: an unconfirmed row is settled.
        if (row.status == FileStatus.unconfirmed) {
          await _set(row.id, FileStatus.ready);
          row = row.copyWith(status: FileStatus.ready);
          await _forgetAnswered(row.collectionId);
        }
        await api.putBytes(
          presigned['url'] as String,
          bytes,
          contentType: contentType,
        );
        await api.post(
          '$route/complete',
          bearer: recovery?.token,
          body: file,
          headers: headers,
          timeout: ApiClient.backgroundTimeout,
          saysOffline: !registration,
        );
        await _done(row, stored);
        return _Step.uploaded;
      } on ApiUnreachable {
        if (!registration) onReachable?.call(false);
        return _Step.network;
      } on TypeError {
        return _Step.network;
      } on ApiError catch (e) {
        switch (e.code) {
          case 'file_already_uploaded':
            await _done(row, stored);
            return _Step.uploaded;
          case 'file_not_expected':
            final attempt = await db.attempt(row.collectionId);
            if (attempt != null && (!attempt.answered || attempt.toHub)) {
              await _set(row.id, FileStatus.unconfirmed);
              return _Step.next;
            }
            if (row.status == FileStatus.unconfirmed) {
              // The server never heard of the handover: nothing to send, and the bytes have no use.
              await (db.delete(
                db.files,
              )..where((t) => t.id.equals(row.id))).go();
              await _forgetAnswered(row.collectionId);
              await _remove(stored);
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
            // The token or the app version: the root screen takes over, nothing more can be sent this round. A refused
            // phone (revoked, wiped, unknown) likewise.
            if (e.status == 401 ||
                e.status == 426 ||
                const {
                  'device_revoked',
                  'device_wipe',
                  'device_not_registered',
                }.contains(e.code)) {
              return _Step.stop;
            }
            // Someone else's handover (queue_owner_only), a revoked permission...: this file is blocked with the reason,
            // and the next one goes on. It is asked again only after a resend, a sign-in or Send now.
            await _set(row.id, FileStatus.blocked, error: e.code);
            return _Step.next;
        }
      }
    }
  }

  /// An attempt that staff already had an answer for was kept only for its files; the server has now said what becomes of
  /// them. One without an answer stays: staff still have to finish it.
  Future<void> _forgetAnswered(String collectionId) =>
      (db.delete(db.attempts)..where(
            (t) =>
                t.collectionId.equals(collectionId) & t.answered.equals(true),
          ))
          .go();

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
