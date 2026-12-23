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
import '../scan/scan_denial.dart';
import '../sync/hub_decisions.dart';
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
/// and the screen stays so the staff member can try again. The next Save sends [collectionId] again (the same UUID, in
/// case the server did write the handover after all).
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
/// on it, a collector who is not in the household...), or the hub or the PIN step did not let the handover through.
/// Nothing was handed over or queued.
class HandoverRefused extends ConfirmOutcome {
  const HandoverRefused(this.error);
  final ApiError error;
}

/// The handover could not be written on this phone (storage full, database error). A handover that was already sent
/// stays an open attempt, so the next Save repeats it.
class HandoverNotSaved extends ConfirmOutcome {
  const HandoverNotSaved();
}

/// Confirms one handover, online or offline (plan calls 2, 7, 8 and 14).
///
/// 1. It makes the collection UUID (the idempotency key everywhere), writes the receipt files to the app's private
///    storage (never the gallery) and records the attempt with its exact body in [Attempts], all before anything is sent.
/// 2. It posts `POST /api/distributions/:id/collections` with `mode: 'online'`. The API client gives up after the
///    config's `onlineTimeoutMs`.
/// 3. With no answer in time (or a 5xx, or a refused token or old version, all of which only mean "not now") the hub is
///    asked, when the distribution has one, and the same handover, same UUID, is saved as a `collection` queue item with
///    `mode: 'offline'`. A hub that cannot be reached is worked around: at once where it is optional, else after a
///    supervisor approved it with their PIN. While the hub may hold handovers the server lacks, it is asked first. The server may well have written the first attempt after the phone gave up; the batch then comes
///    back `replay`, which is success, and no second collection is made (Review Focus 1).
/// 4. Held trust requires a signed review capability before offline queueing.
///
/// Until there is a definite answer (saved, refused for good, collected by someone else) the attempt stays, also when the
/// app was closed: the next [run] for that family sends the same UUID, body and files again.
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

  /// The distribution's hub; null in a build without one.
  final AskHub? hub;

  /// [receipt], [document] and [familyPhoto] are for a new handover; an attempt that is still without an answer is sent
  /// again with the receipt it was saved with. [approve] asks a supervisor for a handover at another station,
  /// [approveBypass] for working without the hub.
  Future<ConfirmOutcome> run(
    HandoverRequest request,
    Receipt? receipt, {
    Uint8List? document,
    Uint8List? familyPhoto,
    Future<String?> Function()? approve,
    Future<String?> Function()? approveBypass,
  }) async {
    final open = await openAttempt(db, request);
    final id = open?.collectionId ?? _newId();
    inFlight.add(id);
    final ConfirmOutcome outcome;
    try {
      outcome = await _run(
        request,
        receipt,
        open,
        id,
        (otherStation: approve, withoutHub: approveBypass),
        [
          if (document != null) ReceiptFile('document', document),
          if (familyPhoto != null) ReceiptFile('family_photo', familyPhoto),
        ],
      );
    } finally {
      inFlight.remove(id);
    }
    if (outcome is HandoverSaved) onRecorded?.call();
    return outcome;
  }

  /// The handover this person already tried to save for this family and has no answer for, or null.
  static Future<AttemptRow?> openAttempt(
    AppDatabase db,
    HandoverRequest request,
  ) async => (await db.openAttempts(
    request.ownerUserId,
    distributionId: request.distributionId,
    recipientId: request.recipient.id,
  )).firstOrNull;

  Future<ConfirmOutcome> _run(
    HandoverRequest request,
    Receipt? receipt,
    AttemptRow? open,
    String id,
    _Approvals approve,
    List<ReceiptFile> attachments,
  ) async {
    final local = await ScanFacts.factsForRecipient(
      db,
      request.distributionId,
      request.recipient.id,
    );
    AttemptRow attempt;
    if (open != null) {
      attempt = open;
      if (local?.status == 'collected' && local!.collectionId == id) {
        // The changes feed already said so: the server holds this very handover.
        return _saved(attempt);
      }
    } else {
      final cash = request.recipient.items.any((i) => i.kind == 'cash');
      if (cash && receipt == null) return const ReceiptRequired();
      final files = [...?receipt?.files, ...attachments];
      for (final f in files) {
        if (f.bytes.isEmpty || f.bytes.length > maxReceiptFileBytes) {
          return const ReceiptFileInvalid();
        }
      }
      Future<ConfirmOutcome> blocked(RecipientFacts by) async {
        try {
          await _logBlocked(request);
        } on Object {
          return const HandoverNotSaved();
        }
        return AlreadyCollected(
          at: by.collectedAt,
          stationName: by.collectedStation,
          staffName: by.collectedBy,
        );
      }

      if (local?.status == 'collected') return blocked(local!);
      try {
        attempt = await _begin(request, receipt, id, files);
      } on Object {
        await _discard(id);
        return const HandoverNotSaved();
      }
      // From here the attempt keeps the family for this phone: as the hub it refuses other phones (see HubReceiver). One it
      // took just before counts.
      final now = await ScanFacts.factsForRecipient(
        db,
        request.distributionId,
        request.recipient.id,
      );
      if (now?.status == 'collected') {
        await _over(attempt, server: false, hub: false);
        return blocked(now!);
      }
    }

    final collection = jsonDecode(attempt.bodyJson) as Map<String, dynamic>;
    HubDecision? asked;
    if (hub != null && await db.hubUsed(attempt.distributionId)) {
      // The hub may hold handovers the server has not got yet, so it is asked first. Only what it says about the family
      // counts: when it cannot be reached or cannot judge, the server decides.
      if (open == null) {
        attempt = attempt.copyWith(toServer: false);
        await _update(id, const AttemptsCompanion(toServer: Value(false)));
      }
      final out = await _offline(
        request,
        attempt,
        collection,
        null,
        approve,
        first: (decision) => asked = decision,
      );
      if (out != null) return out;
      await _update(id, const AttemptsCompanion(toServer: Value(true)));
      attempt = (await db.attempt(id)) ?? attempt.copyWith(toServer: true);
    }
    try {
      await api.post(
        '/api/distributions/${attempt.distributionId}/collections',
        body: {...collection, 'mode': 'online'}..remove('supervisorId'),
        headers: {'x-country-id': attempt.countryId},
        idempotencyKey: id,
      );
      onReachable?.call(true);
      await _serverAnswered();
    } on ApiError catch (e) {
      // Also after a 5xx: the queue is tried at once by [onRecorded], and that send reports a server that is down.
      onReachable?.call(true);
      if (!_noAnswer(e)) await _serverAnswered();
      if (e.code == 'already_collected') {
        final at = e.params['at'] as String?;
        final station = e.params['stationName'] as String?;
        final staff = e.params['staffName'] as String?;
        await _over(attempt, server: false, hub: attempt.toHub);
        await _markCollected(attempt.recipientId, at, station, staff);
        return AlreadyCollected(at: at, stationName: station, staffName: staff);
      }
      if (_noAnswer(e)) {
        return (await _offline(
          request,
          attempt,
          collection,
          e,
          approve,
          asked: asked,
        ))!;
      }
      // A first request that is refused was not written. A repeated one may have been the time before, unless the server
      // looked at the handover itself and not only at who is asking.
      if (open == null || !_beforeHandover(e)) {
        await _over(attempt, server: false, hub: attempt.toHub);
      }
      return HandoverRefused(e);
    } on ApiUnreachable {
      onReachable?.call(false);
      return (await _offline(
        request,
        attempt,
        collection,
        null,
        approve,
        asked: asked,
      ))!;
    }
    return _saved(attempt);
  }

  /// Writes the files, their rows and the attempt. They are durable BEFORE the first request: whatever happens after it
  /// leaves, a crash included, the same handover can be sent again and its files uploaded.
  Future<AttemptRow> _begin(
    HandoverRequest request,
    Receipt? receipt,
    String id,
    List<ReceiptFile> files,
  ) async {
    final now = _clock();
    final deviceId = await api.deviceId();
    // The hub and the server refuse a longer one, and by then the aid is given.
    final reason = request.otherStationReason;
    final short = reason != null && reason.length > 500
        ? reason.substring(0, 500)
        : reason;
    final stored = await _write(id, files);
    final attempt = AttemptRow(
      collectionId: id,
      distributionId: request.distributionId,
      recipientId: request.recipient.id,
      ownerUserId: request.ownerUserId,
      countryId: request.countryId,
      bodyJson: jsonEncode({
        'id': id,
        'recipientId': request.recipient.id,
        'stationId': ?request.stationId,
        'method': request.method,
        'mode': 'offline',
        'deviceTime': now.toUtc().toIso8601String(),
        'collectedByPersonId': request.collectedByPersonId,
        'identityChecked': true,
        'otherStationReason': ?short,
        'receipt': ?receipt?.kind,
        if (stored.isNotEmpty)
          'files': [
            for (final s in stored)
              {'kind': s.kind, 'sha256': s.sha256, 'size': s.size},
          ],
        'tokenHash': ?request.tokenHash,
        'eligibilityId':
            ?(request.recipient.eligibilityId ??
            (await _localData(request.recipient.id))?['eligibilityId']),
        'deviceId': deviceId,
      }),
      stationName: request.stationName,
      staffName: request.staffName,
      toServer: true, // the first request leaves next
      toHub: false,
      answered: false,
      createdAt: now,
    );
    await db.transaction(() async {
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
                status: FileStatus.unconfirmed,
                ownerUserId: Value(request.ownerUserId),
                countryId: Value(request.countryId),
                distributionId: Value(request.distributionId),
              ),
            );
      }
      await db.into(db.attempts).insert(attempt);
    });
    return attempt;
  }

  /// The server has the handover. Its file rows turn `ready`, the family is marked collected here and the attempt is over.
  /// If these together fail, each is tried on its own; a row that still cannot be flipped stays unconfirmed, which the
  /// uploader resolves (presign answers, or 409 file_not_expected). Nothing is lost silently.
  Future<ConfirmOutcome> _saved(AttemptRow attempt) async {
    final id = attempt.collectionId;
    final at = _timeOf(attempt);
    final steps = <Future<void> Function()>[
      () => _setFileStatus(id, FileStatus.ready),
      () => _markCollected(
        attempt.recipientId,
        at.toIso8601String(),
        attempt.stationName,
        attempt.staffName,
        id,
      ),
      () => db.deleteAttempt(id),
    ];
    try {
      await db.transaction(() async {
        for (final step in steps) {
          await step();
        }
      });
    } on Object {
      for (final step in steps) {
        try {
          await step();
        } on Object {
          // the uploader, the next changes pull or the next Save puts it right
        }
      }
    }
    return HandoverSaved(collectionId: id, online: true, collectedAt: at);
  }

  DateTime _timeOf(AttemptRow attempt) => DateTime.parse(
    (jsonDecode(attempt.bodyJson) as Map<String, dynamic>)['deviceTime']
        as String,
  );

  /// The server is back: an approval to work without the hub ends.
  Future<void> _serverAnswered() async {
    try {
      await db.clearHubBypass();
    } on Object {
      // It ends with the next answer; what the server said about this handover comes first.
    }
  }

  /// "Not now" answers: a 5xx or proxy page, a refused token (the queue survives signing in again) or an app that is
  /// too old (the sync stays open for it). Anything else is the server deciding.
  bool _noAnswer(ApiError e) =>
      e.status >= 500 || e.status == 401 || e.status == 426;

  /// Refusals given before the server looks at the handover: the person or phone may not ask now, or asked too often.
  bool _beforeHandover(ApiError e) =>
      const {403, 408, 410, 423, 429}.contains(e.status);

  /// No answer from the server. The attempt stays open on every way out of here that is not a definite answer.
  ///
  /// With [first] the hub is asked before the server: null means it did not decide, and its answer is given to [first],
  /// to be passed back as [asked] when the server does not answer either.
  Future<ConfirmOutcome?> _offline(
    HandoverRequest request,
    AttemptRow attempt,
    Map<String, dynamic> collection,
    ApiError? error,
    _Approvals approve, {
    void Function(HubDecision)? first,
    HubDecision? asked,
  }) async {
    final id = attempt.collectionId;
    if (request.heldTrust &&
        (await DistributionInfo.load(db, attempt.distributionId))?.heldReview !=
            true) {
      if (first != null) return null;
      return error != null && !(error.status >= 500)
          ? HandoverRefused(error)
          : HeldTrustNeedsConnection(id);
    }
    final station = collection['stationId'];
    if (station != null &&
        station != request.recipient.stationId &&
        collection['supervisorId'] == null) {
      final active = await DistributionInfo.activePackage(
        db,
        attempt.distributionId,
      );
      if (active == null) {
        return const HandoverRefused(
          ApiError(code: 'pin_missing', status: 403),
        );
      }
      final metadata = jsonDecode(active.manifestJson) as Map;
      if (metadata['fieldPolicy']?['supervisorPinRequired'] == true) {
        // The server needs no PIN for this, so it is asked before a supervisor is.
        if (first != null) return null;
        try {
          final supervisor = await approve.otherStation?.call();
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

    var held = attempt;
    HubDecision? decision = asked;
    final ask = hub;
    try {
      if (ask != null && decision == null) {
        // Before it is asked: if the app stops now, the hub may hold the handover. The approval is kept with it.
        await _update(
          id,
          AttemptsCompanion(
            bodyJson: Value(jsonEncode(collection)),
            toHub: const Value(true),
          ),
        );
        decision = await ask(request, collection);
        held = attempt.copyWith(
          toHub: switch (decision.status) {
            HubStatus.accepted || HubStatus.replay => true,
            HubStatus.alreadyCollected => false, // or it would say replay
            _ => attempt.toHub || decision.mayHold,
          },
        );
        if (!held.toHub) {
          await _update(id, const AttemptsCompanion(toHub: Value(false)));
        }
      }
      if (first != null && !(decision?.decided ?? false)) {
        if (decision != null) first(decision);
        return null;
      }
      String? bypass;
      switch (decision?.status) {
        case HubStatus.accepted || HubStatus.replay:
          if (decision!.collectionId != id) return _refusedHere(request, null);
        // "Already collected" that names this very handover is a success, like "accepted".
        case HubStatus.alreadyCollected when decision!.collectionId != id:
          return await _collectedElsewhere(request, held, decision);
        case HubStatus.refused || HubStatus.waiting:
          return _refusedHere(request, decision);
        case HubStatus.unreachable when decision!.required:
          try {
            bypass = await _bypass(attempt.distributionId, approve);
          } on ApiError catch (e) {
            return HandoverRefused(e);
          }
          if (bypass == null) return _refusedHere(request, null);
        default:
      }
      return await _saveHere(
        request,
        held,
        // Only what is queued says it: whoever may hold the handover already got it without.
        {...collection, 'hubBypassBy': ?bypass},
        decision,
      );
    } on Object {
      // The server may still hold it (an answer after the timeout): the attempt and its files stay.
      return const HandoverNotSaved();
    }
  }

  /// The supervisor who approved working without the hub: asked once per distribution, until the hub or the server
  /// answers again. Null: nobody did.
  Future<String?> _bypass(String distributionId, _Approvals approve) async {
    final before = await db.hubBypass(distributionId);
    if (before != null) return before;
    final String? supervisor;
    try {
      supervisor = await approve.withoutHub?.call();
    } on ApiError catch (e) {
      if (e.code != 'pin_missing') rethrow;
      throw const ApiError(code: 'hub_no_pin', status: 403);
    }
    if (supervisor != null) await db.setHubBypass(distributionId, supervisor);
    return supervisor;
  }

  /// Queues the handover on this phone. When this phone is the hub, the same check decides as for a relayed one; without
  /// a hub, a family that turned out collected since staff opened it (the changes feed) is not queued a second time.
  Future<ConfirmOutcome> _saveHere(
    HandoverRequest request,
    AttemptRow attempt,
    Map<String, dynamic> collection,
    HubDecision? decision,
  ) async {
    final id = attempt.collectionId;
    Future<void> persist() async {
      // Exactly the SyncItem of `packages/shared/src/schemas/field.ts`: `collection` is a CollectionInput. The names for
      // "collected at X by Y" on the scan screen sit beside it, not inside it (`ScanFacts` reads either).
      await db.enqueue(
        ownerUserId: attempt.ownerUserId,
        payloadJson: jsonEncode({
          'type': 'collection',
          'distributionId': attempt.distributionId,
          'collection': collection,
          'stationName': attempt.stationName,
          'staffName': attempt.staffName,
          // Display only (the sender drops them): whose queue this is and which country a Country Manager must be of.
          'ownerName': attempt.staffName,
          'countryId': attempt.countryId,
          'countryCode': request.countryCode,
        }),
      );
      await _setFileStatus(id, FileStatus.pendingHandover);
      await _markCollected(
        attempt.recipientId,
        _timeOf(attempt).toIso8601String(),
        attempt.stationName,
        attempt.staffName,
        id,
      );
      await db.deleteAttempt(id);
    }

    final HubDecision result;
    if (decision?.status == HubStatus.thisPhone) {
      result = await decideHubCollection(
        db,
        distributionId: attempt.distributionId,
        recipientId: attempt.recipientId,
        collectionId: id,
        staffUserId: attempt.ownerUserId,
        persist: persist,
      );
    } else {
      result = await db.transaction(() async {
        final facts = decision != null && decision.decided
            ? null // the hub decided
            : await ScanFacts.factsForRecipient(
                db,
                attempt.distributionId,
                attempt.recipientId,
              );
        if (facts?.status == 'collected') {
          return HubDecision(
            HubStatus.alreadyCollected,
            collectionId: facts!.collectionId,
            staff: facts.collectedBy,
            at: facts.collectedAt,
            station: facts.collectedStation,
          );
        }
        await persist();
        return HubDecision(HubStatus.accepted, collectionId: id);
      });
    }
    switch (result.status) {
      case HubStatus.alreadyCollected when result.collectionId == id:
        return _saved(
          attempt,
        ); // the changes feed, meanwhile: the server has it
      case HubStatus.alreadyCollected:
        return _collectedElsewhere(request, attempt, result);
      case HubStatus.accepted:
        return HandoverSaved(
          collectionId: id,
          online: false,
          collectedAt: _timeOf(attempt),
        );
      default:
        return _refusedHere(request, result);
    }
  }

  HandoverRefused _refusedHere(HandoverRequest request, HubDecision? d) =>
      HandoverRefused(
        ApiError(
          code: d?.code ?? 'hub_unavailable',
          status: 409,
          params: {
            'names': request.recipient.name,
            'needsPermission': 'approve_overrides',
          },
        ),
      );

  /// The server did not see this attempt to collect a second time, so it is queued for the scan log.
  Future<void> _logBlocked(HandoverRequest request) async {
    final dist = await DistributionInfo.load(db, request.distributionId);
    if (dist == null) return;
    await queueScanDenial(
      db,
      dist: dist,
      result: 'already_collected',
      at: _clock(),
      tokenHash: request.tokenHash,
      householdId: request.recipient.householdId,
      stationId: request.stationId ?? request.recipient.stationId,
      ownerUserId: request.ownerUserId,
      ownerName: request.staffName,
      countryId: request.countryId,
      countryCode: request.countryCode,
    );
  }

  /// The hub or this phone's own list says someone else handed over.
  Future<ConfirmOutcome> _collectedElsewhere(
    HandoverRequest request,
    AttemptRow attempt,
    HubDecision by,
  ) async {
    await db.transaction(() async {
      await _markCollected(
        attempt.recipientId,
        by.at,
        by.station,
        by.staff,
        by.collectionId,
      );
      await _logBlocked(request);
    });
    await _over(attempt, server: attempt.toServer, hub: attempt.toHub);
    return AlreadyCollected(
      at: by.at,
      stationName: by.station,
      staffName: by.staff,
    );
  }

  Future<void> _update(String id, AttemptsCompanion values) => (db.update(
    db.attempts,
  )..where((t) => t.collectionId.equals(id))).write(values);

  /// Staff got a definite no: this attempt is not sent again. [server] and [hub] say who may still hold it from an
  /// earlier request without an answer; then the receipt files wait for the uploader to learn whether they are needed.
  Future<void> _over(
    AttemptRow attempt, {
    required bool server,
    required bool hub,
  }) async {
    final id = attempt.collectionId;
    final files = await (db.select(
      db.files,
    )..where((t) => t.collectionId.equals(id))).get();
    if (files.isNotEmpty && (server || hub)) {
      await _update(
        id,
        AttemptsCompanion(
          answered: const Value(true),
          toServer: Value(server),
          toHub: Value(hub),
        ),
      );
      return;
    }
    await db.deleteAttempt(id);
    await _discard(id);
  }

  // Files

  Future<List<_Stored>> _write(String id, List<ReceiptFile> files) async {
    if (files.isEmpty) return const [];
    final root = await filesDir();
    final out = <_Stored>[];
    for (final f in files) {
      final rel = p.posix.join(
        'receipts',
        id,
        '${f.kind}.${f.extension}$sealedSuffix',
      );
      final file = File(p.join(root.path, rel));
      await file.parent.create(recursive: true);
      await file.writeAsBytes(
        await sealAttachment(db, rel, f.bytes),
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

  /// A file that already went up, or was refused for good, keeps its status.
  Future<void> _setFileStatus(String id, FileStatus status) =>
      (db.update(db.files)..where(
            (t) =>
                t.collectionId.equals(id) &
                t.status.isNotIn([
                  FileStatus.uploaded.name,
                  FileStatus.rejected.name,
                ]),
          ))
          .write(FilesCompanion(status: Value(status)));

  /// Drops the files of [id] (a definite answer: nobody has such a handover).
  Future<void> _discard(String id) async {
    await (db.delete(db.files)..where((t) => t.collectionId.equals(id))).go();
    try {
      final dir = Directory(p.join((await filesDir()).path, 'receipts', id));
      if (await dir.exists()) await dir.delete(recursive: true);
    } on Object {
      // Nothing to clean up that matters: the folder is private and named by an id nothing refers to.
    }
  }

  // The recipient on this phone

  Future<Map<String, dynamic>?> _localData(String recipientId) async {
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
    return row == null
        ? null
        : jsonDecode(row.dataJson) as Map<String, dynamic>;
  }

  Future<void> _markCollected(
    String recipientId,
    String? at,
    String? station,
    String? staff, [
    String? collectionId,
  ]) => markCollected(
    db,
    recipientId,
    at: at,
    station: station,
    staff: staff,
    collectionId: collectionId,
  );
}

typedef _Approvals = ({
  Future<String?> Function()? otherStation,
  Future<String?> Function()? withoutHub,
});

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
