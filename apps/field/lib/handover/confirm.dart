import 'dart:convert';
import 'dart:io';

import 'attachments.dart';

import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart';
import 'package:path/path.dart' as p;

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../scan/classify.dart';
import '../scan/distribution_info.dart';
import '../util/uuid.dart';
import 'handover_request.dart';
import 'photo.dart';
import 'receipt.dart';

/// What [Confirm.run] did. The receipt screen shows the matching text; only [HandoverSaved] leaves it.
sealed class ConfirmOutcome {
  const ConfirmOutcome();
}

/// The handover is recorded: on the server ([online]) or in the queue on this phone, to be sent later. Either way the
/// recipient is marked collected on this phone and the receipt files wait for their upload (Task 16).
class HandoverSaved extends ConfirmOutcome {
  const HandoverSaved({
    required this.collectionId,
    required this.online,
    required this.collectedAt,
  });
  final String collectionId;
  final bool online;
  final DateTime collectedAt;
}

/// The family already collected (the server said 409 `already_collected`, or this phone knows it). Nothing was handed
/// over or queued. Any of the three may be empty when it is not known.
class AlreadyCollected extends ConfirmOutcome {
  const AlreadyCollected({this.at, this.stationName, this.staffName});
  final String? at;
  final String? stationName;
  final String? staffName;
}

/// A held-trust distribution (plan call 2) got no answer in time: it never falls back to offline, nothing was queued,
/// and the screen stays so the staff member can try again with [collectionId] (the same UUID, in case the server did
/// write the handover after all).
class HeldTrustNeedsConnection extends ConfirmOutcome {
  const HeldTrustNeedsConnection(this.collectionId);
  final String collectionId;
}

/// A cash handover without a receipt (signature, thumbprint or paper). Nothing was sent or queued.
class ReceiptRequired extends ConfirmOutcome {
  const ReceiptRequired();
}

/// A receipt file the server would not take (over 2 MB or empty). Nothing was sent or queued.
class ReceiptFileInvalid extends ConfirmOutcome {
  const ReceiptFileInvalid();
}

/// The server answered with a refusal that is not "already collected" (the distribution closed, a station that is not
/// on it, a collector who is not in the household...). Nothing was handed over or queued.
class HandoverRefused extends ConfirmOutcome {
  const HandoverRefused(this.error);
  final ApiError error;
}

/// The handover could not be written on this phone (storage full, database error). Nothing was sent.
class HandoverNotSaved extends ConfirmOutcome {
  const HandoverNotSaved();
}

/// Confirms one handover, online or offline (plan calls 2, 7, 8 and 14).
///
/// 1. It makes the collection UUID (the idempotency key everywhere) and writes the receipt files to the app's private
///    storage (never the gallery).
/// 2. It posts `POST /api/distributions/:id/collections` with `mode: 'online'`. The API client gives up after the
///    config's `onlineTimeoutMs`.
/// 3. With no answer in time (or a 5xx, or a refused token or old version, all of which only mean "not now") it saves
///    the same handover, same UUID, as a `collection` queue item with `mode: 'offline'`. The server may well have
///    written the first attempt after the phone gave up; the batch then comes back `replay`, which is success, and no
///    second collection is made (Review Focus 1).
/// 4. A held-trust distribution never takes step 3: it answers [HeldTrustNeedsConnection] and queues nothing.
class Confirm {
  Confirm({
    required this.db,
    required this.api,
    required this.filesDir,
    DateTime Function()? clock,
    String Function()? newId,
    this.onReachable,
    this.onRecorded,
    this.hub,
    Set<String>? inFlight,
  }) : inFlight = inFlight ?? <String>{},
       _clock = clock ?? DateTime.now,
       _newId = newId ?? uuidV4;

  final AppDatabase db;
  final ApiClient api;

  /// The app's private files directory (app support); receipt files go in `receipts/<collection id>/`.
  final Future<Directory> Function() filesDir;
  final DateTime Function() _clock;
  final String Function() _newId;

  /// Told whether the server answered (the mode banner).
  final void Function(bool reachable)? onReachable;

  /// The collection ids whose POST may still be in flight. The uploader leaves their `unconfirmed` rows alone: the server
  /// may not have the handover yet, and a presign now would say `file_not_expected` and delete a receipt it is about to need.
  final Set<String> inFlight;

  /// Told after every handover that was recorded, online or queued: the queue is sent at once if the phone can.
  final void Function()? onRecorded;
  final Future<Map<String, dynamic>?> Function(
    HandoverRequest,
    Map<String, Object?>,
  )?
  hub;

  /// [collectionId] is passed again when the same handover is retried after [HeldTrustNeedsConnection].
  Future<ConfirmOutcome> run(
    HandoverRequest request,
    Receipt? receipt, {
    Uint8List? document,
    Uint8List? familyPhoto,
    String? collectionId,
    Future<String?> Function()? approve,
  }) async {
    final id = collectionId ?? _newId();
    inFlight.add(id);
    final ConfirmOutcome outcome;
    try {
      outcome = await _run(request, receipt, id, approve, [
        if (document != null) ReceiptFile('document', document),
        if (familyPhoto != null) ReceiptFile('family_photo', familyPhoto),
      ]);
    } finally {
      inFlight.remove(id);
    }
    if (outcome is HandoverSaved) onRecorded?.call();
    return outcome;
  }

  Future<ConfirmOutcome> _run(
    HandoverRequest request,
    Receipt? receipt,
    String id,
    Future<String?> Function()? approve,
    List<ReceiptFile> attachments,
  ) async {
    final cash = request.recipient.items.any((i) => i.kind == 'cash');
    if (cash && receipt == null) return const ReceiptRequired();
    final files = [...?receipt?.files, ...attachments];
    for (final f in files) {
      if (f.bytes.isEmpty || f.bytes.length > maxReceiptFileBytes) {
        return const ReceiptFileInvalid();
      }
    }

    final local = await ScanFacts.factsForRecipient(
      db,
      request.distributionId,
      request.recipient.id,
    );
    if (local != null && local.status == 'collected') {
      return AlreadyCollected(
        at: local.collectedAt,
        stationName: local.collectedStation,
        staffName: local.collectedBy,
      );
    }

    final collectedAt = _clock();
    final deviceId = await api.deviceId();
    final stored = <_Stored>[];
    // An earlier attempt under this UUID that was never resolved (held trust, no answer) has rows and files the server
    // may need. This attempt then writes to its own folder and touches the earlier ones only once its own rows are
    // recorded; if it fails it removes only what it created.
    final earlier = await (db.select(
      db.files,
    )..where((t) => t.collectionId.equals(id))).get();
    final folder = earlier.isEmpty
        ? ''
        : 'try-${_clock().microsecondsSinceEpoch}';
    try {
      stored.addAll(await _write(id, files, folder));
      // The file rows are durable BEFORE the POST (unconfirmed): whatever happens after the request leaves, a crash
      // included, the files of a handover the server may hold are on record and can be uploaded or cleaned up later.
      await _recordFiles(
        stored,
        id,
        request.ownerUserId,
        request.countryId,
        request.distributionId,
      );
      for (final old in earlier) {
        if (stored.every((n) => n.path != old.path)) {
          await _deleteFile(old.path);
        }
      }
    } on Object {
      if (earlier.isEmpty) {
        await _discard(id);
      } else {
        await _deleteFolder(id, folder);
      }
      return const HandoverNotSaved();
    }

    final collection = <String, Object?>{
      'id': id,
      'recipientId': request.recipient.id,
      'stationId': ?request.stationId,
      'method': request.method,
      'mode': 'offline',
      'deviceTime': collectedAt.toUtc().toIso8601String(),
      'collectedByPersonId': request.collectedByPersonId,
      'identityChecked': true,
      'otherStationReason': ?request.otherStationReason,
      'receipt': ?receipt?.kind,
      if (stored.isNotEmpty)
        'files': [
          for (final s in stored)
            {'kind': s.kind, 'sha256': s.sha256, 'size': s.size},
        ],
      'tokenHash': ?request.tokenHash,
      'eligibilityId':
          ?(request.recipient.eligibilityId ??
          await _eligibilityOf(request.recipient.id)),
      'deviceId': deviceId,
    };

    try {
      await api.post(
        '/api/distributions/${request.distributionId}/collections',
        body: {...collection, 'mode': 'online'},
        headers: {'x-country-id': request.countryId},
        idempotencyKey: id,
      );
      onReachable?.call(true);
    } on ApiError catch (e) {
      onReachable?.call(true);
      if (e.code == 'already_collected') {
        await _discard(
          id,
        ); // a definite answer: this UUID does not exist on the server
        final at = e.params['at'] as String?;
        final station = e.params['stationName'] as String?;
        final staff = e.params['staffName'] as String?;
        await _markCollected(request.recipient.id, at, station, staff);
        return AlreadyCollected(at: at, stationName: station, staffName: staff);
      }
      if (!_noAnswer(e)) {
        await _discard(id); // refused: the server did not write it
        return HandoverRefused(e);
      }
      return _offline(request, collection, stored, id, collectedAt, e, approve);
    } on ApiUnreachable {
      onReachable?.call(false);
      return _offline(
        request,
        collection,
        stored,
        id,
        collectedAt,
        null,
        approve,
      );
    }

    // The server has the handover. Its file rows turn `ready`, and the family is marked collected here. If the two together
    // fail, each is tried on its own; a row that still cannot be flipped stays unconfirmed, which the uploader resolves
    // (presign answers, or 409 file_not_expected). Nothing is lost silently.
    final at = collectedAt.toUtc().toIso8601String();
    try {
      await db.transaction(() async {
        await _setFileStatus(id, FileStatus.ready);
        await _markCollected(
          request.recipient.id,
          at,
          request.stationName,
          request.staffName,
        );
      });
    } on Object {
      try {
        await _setFileStatus(id, FileStatus.ready);
      } on Object {
        // stays unconfirmed
      }
      try {
        await _markCollected(
          request.recipient.id,
          at,
          request.stationName,
          request.staffName,
        );
      } on Object {
        // the changes feed marks the family collected on its next pull
      }
    }
    return HandoverSaved(
      collectionId: id,
      online: true,
      collectedAt: collectedAt,
    );
  }

  /// "Not now" answers: a 5xx or proxy page, a refused token (the queue survives signing in again) or an app that is
  /// too old (the sync stays open for it). Anything else is the server deciding.
  bool _noAnswer(ApiError e) =>
      e.status >= 500 || e.status == 401 || e.status == 426;

  Future<ConfirmOutcome> _offline(
    HandoverRequest request,
    Map<String, Object?> collection,
    List<_Stored> stored,
    String id,
    DateTime collectedAt,
    ApiError? error,
    Future<String?> Function()? approve,
  ) async {
    if (request.heldTrust &&
        (await DistributionInfo.load(db, request.distributionId))?.heldReview !=
            true) {
      // Not discarded: the server may have written this UUID after the phone stopped waiting, and its declared files
      // would then be needed. They stay on disk and as unconfirmed rows until a definite answer (a retry with the same
      // UUID, a refusal, or the uploader's presign saying file_not_expected).
      return error != null && !(error.status >= 500)
          ? HandoverRefused(error)
          : HeldTrustNeedsConnection(id);
    }
    if (request.stationId != null &&
        request.stationId != request.recipient.stationId) {
      final active = await DistributionInfo.activePackage(
        db,
        request.distributionId,
      );
      if (active == null) {
        return const HandoverRefused(
          ApiError(code: 'pin_missing', status: 403),
        );
      }
      final metadata = jsonDecode(active.manifestJson) as Map;
      if (metadata['fieldPolicy']?['supervisorPinRequired'] == true) {
        try {
          final supervisor = await approve?.call();
          if (supervisor == null) {
            return const HandoverRefused(
              ApiError(code: 'pin_denied', status: 403),
            );
          }
          collection['supervisorId'] = supervisor;
        } on ApiError catch (e) {
          return HandoverRefused(e);
        }
      }
    }
    final decision = await hub?.call(request, collection);
    if (decision != null) {
      if (decision['id'] == id && decision['status'] == 'already_collected') {
        final at = decision['at'] as String?;
        final staff = decision['staff'] as String?;
        await _discard(id);
        await _markCollected(request.recipient.id, at, null, staff);
        return AlreadyCollected(at: at, staffName: staff);
      }
      if (decision['id'] != id ||
          !const {'accepted', 'replay'}.contains(decision['status'])) {
        // The original API call may still finish. Leave its receipt unconfirmed.
        return const HandoverRefused(
          ApiError(code: 'hub_unavailable', status: 409),
        );
      }
    }
    try {
      await db.transaction(() async {
        // Exactly the SyncItem of `packages/shared/src/schemas/field.ts`: `collection` is a CollectionInput. The names for
        // "collected at X by Y" on the scan screen sit beside it, not inside it (`ScanFacts` reads either).
        await db.enqueue(
          ownerUserId: request.ownerUserId,
          payloadJson: jsonEncode({
            'type': 'collection',
            'distributionId': request.distributionId,
            'collection': collection,
            'stationName': request.stationName,
            'staffName': request.staffName,
            // Display only (the sender drops them): whose queue this is and which country a Country Manager must be of.
            'ownerName': request.staffName,
            'countryId': request.countryId,
            'countryCode': request.countryCode,
          }),
        );
        await _setFileStatus(id, FileStatus.pendingHandover);
        await _markCollected(
          request.recipient.id,
          collectedAt.toUtc().toIso8601String(),
          request.stationName,
          request.staffName,
        );
      });
    } on Object {
      // The server may still hold it (an answer after the timeout): files and unconfirmed rows stay.
      return const HandoverNotSaved();
    }
    return HandoverSaved(
      collectionId: id,
      online: false,
      collectedAt: collectedAt,
    );
  }

  // Files

  Future<List<_Stored>> _write(
    String id,
    List<ReceiptFile> files,
    String folder,
  ) async {
    if (files.isEmpty) return const [];
    final root = await filesDir();
    final out = <_Stored>[];
    for (final f in files) {
      final rel = p.posix.join(
        'receipts',
        id,
        folder,
        '${f.kind}.${f.extension}',
      );
      final file = File(p.join(root.path, rel));
      await file.parent.create(recursive: true);
      await file.writeAsBytes(
        isAttachment(f.kind) ? await sealAttachment(db, rel, f.bytes) : f.bytes,
        flush: true,
      );
      out.add(
        _Stored(
          kind: f.kind,
          path: rel,
          sha256: sha256.convert(f.bytes).toString(),
          size: f.bytes.length,
        ),
      );
    }
    return out;
  }

  Future<void> _deleteFile(String rel) async {
    try {
      final f = File(p.join((await filesDir()).path, rel));
      if (await f.exists()) await f.delete();
    } on Object {
      // the folder is private; a stray file is harmless
    }
  }

  Future<void> _deleteFolder(String id, String folder) async {
    try {
      final d = Directory(
        p.join((await filesDir()).path, 'receipts', id, folder),
      );
      if (await d.exists()) await d.delete(recursive: true);
    } on Object {
      // as above
    }
  }

  /// Drops the file rows of [id] (a definite answer: the server has no such handover).
  Future<void> _forgetFiles(String id) =>
      (db.delete(db.files)..where((t) => t.collectionId.equals(id))).go();

  Future<void> _setFileStatus(String id, FileStatus status) =>
      (db.update(db.files)..where((t) => t.collectionId.equals(id))).write(
        FilesCompanion(status: Value(status)),
      );

  /// Writes the rows as unconfirmed, replacing those of an earlier try with the same UUID.
  Future<void> _recordFiles(
    List<_Stored> stored,
    String id,
    String owner,
    String country,
    String distribution,
  ) => db.transaction(() async {
    await _forgetFiles(id);
    await _insertFiles(
      stored,
      id,
      owner,
      country,
      distribution,
      FileStatus.unconfirmed,
    );
  });

  Future<void> _discard(String id) async {
    await _forgetFiles(id);
    try {
      final dir = Directory(p.join((await filesDir()).path, 'receipts', id));
      if (await dir.exists()) await dir.delete(recursive: true);
    } on Object {
      // Nothing to clean up that matters: the folder is private and named by an id nothing refers to.
    }
  }

  Future<void> _insertFiles(
    List<_Stored> stored,
    String id,
    String owner,
    String country,
    String distribution,
    FileStatus status,
  ) async {
    for (final s in stored) {
      await db
          .into(db.files)
          .insert(
            FilesCompanion.insert(
              collectionId: id,
              kind: s.kind,
              path: s.path,
              sha256: s.sha256,
              size: s.size,
              status: status,
              ownerUserId: Value(owner),
              countryId: Value(country),
              distributionId: Value(distribution),
            ),
          );
    }
  }

  // The recipient on this phone

  /// The same four fields the changes puller writes for a family collected elsewhere, so the scan screen reads one shape.
  Future<void> _markCollected(
    String recipientId,
    String? at,
    String? station,
    String? staff,
  ) async {
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
    if (row == null) return;
    final data = jsonDecode(row.dataJson) as Map<String, dynamic>;
    if (data['status'] == 'removed') return;
    data['status'] = 'collected';
    if (at != null && at.isNotEmpty) data['collectedAt'] = at;
    if (station != null && station.isNotEmpty) {
      data['collectedStation'] = station;
    }
    if (staff != null && staff.isNotEmpty) data['collectedBy'] = staff;
    await (db.update(db.recipients)..where((t) => t.id.equals(recipientId)))
        .write(RecipientsCompanion(dataJson: Value(jsonEncode(data))));
  }

  Future<String?> _eligibilityOf(String recipientId) async {
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
    if (row == null) return null;
    return (jsonDecode(row.dataJson) as Map<String, dynamic>)['eligibilityId']
        as String?;
  }
}

class _Stored {
  const _Stored({
    required this.kind,
    required this.path,
    required this.sha256,
    required this.size,
  });
  final String kind;
  final String path;
  final String sha256;
  final int size;
}
