import 'dart:convert';

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../sync/hub_decisions.dart';
import 'classify.dart';
import 'distribution_info.dart';
import 'recipient_view.dart';
import 'scan_denial.dart';
import 'token.dart';

enum ScanSource { online, local }

/// When and where a family collected, and who handed it over, as far as it is known.
class CollectedInfo {
  const CollectedInfo({this.at, this.station, this.staff});
  final String? at;
  final String? station;
  final String? staff;
}

bool isBlocked(String result) =>
    result != 'on_list' && result != 'on_list_other_station';

class ScanOutcome {
  const ScanOutcome({
    required this.result,
    required this.source,
    required this.tokenHash,
    this.recipient,
    this.previous,
  });

  /// One of the scan result codes (`SCAN_RESULTS`).
  final String result;
  final ScanSource source;

  /// Only ever the hash (see [hashToken]); the typed or scanned token is not kept.
  final String tokenHash;
  final RecipientView? recipient;
  final CollectedInfo? previous;

  bool get blocked => isBlocked(result);
}

/// The phone is offline and holds no downloaded list of the distribution: there is nothing to check a card against.
class NoLocalList implements Exception {
  const NoLocalList();
  @override
  String toString() => 'NoLocalList';
}

/// A legacy held-trust list does not advertise offline journal review.
class HeldTrustOffline implements Exception {
  const HeldTrustOffline();
  @override
  String toString() => 'HeldTrustOffline';
}

/// Resolves one scanned or typed token. Online it asks `POST /api/distributions/:id/scan` with only the token hash.
/// With no answer inside the API client's timeout, or offline, it classifies on the
/// phone from the downloaded package and the token's SHA-256. A blocked answer from the phone is queued as a
/// `scan_denial` (SyncItem shape of `packages/shared/src/schemas/field.ts`) so the server's scan log gets it; the
/// server already logs what it classified itself.
class ScanService {
  ScanService({
    required this.db,
    required this.api,
    required this.ownerUserId,
    this.ownerName,
    this.countryId,
    this.countryCode,
    DateTime Function()? clock,
    this.onReachable,
    this.checkHub,
  }) : _clock = clock ?? DateTime.now;

  final AppDatabase db;
  final ApiClient api;
  final String ownerUserId;

  /// Display only, kept with a queued denial so the queue can say whose it is and which country's Country Manager may
  /// send it (the sender drops them).
  final String? ownerName;
  final String? countryId;
  final String? countryCode;
  final DateTime Function() _clock;

  /// Told whether the last attempt reached the server.
  final void Function(bool reachable)? onReachable;

  /// Asks the distribution's hub whether a family collected, when the server gave no answer or may not know yet; null in
  /// a build without one. No answer leaves the phone's own list to decide.
  final CheckHub? checkHub;

  /// [stationId] is the station the staff member works at when the distribution has several (null otherwise); it is
  /// what "at another station" is judged against. Throws [ApiError] for a refusal and [NoLocalList] when offline
  /// with no package.
  Future<ScanOutcome> scan({
    required DistributionInfo dist,
    required String countryId,
    required String raw,
    String? stationId,
  }) async {
    final hash = hashToken(extractToken(raw));
    try {
      final body = await api.post(
        '/api/distributions/${dist.id}/scan',
        body: {'tokenHash': hash, 'stationId': ?stationId},
        headers: {'x-country-id': countryId},
      ) as Map<String, dynamic>;
      onReachable?.call(true);
      final online = await _fromOnline(dist, body, hash);
      // The hub may hold a handover the server has not got yet (rule 4).
      if (checkHub != null &&
          !online.blocked &&
          await db.hubUsed(dist.id) &&
          await ScanFacts.hasPackage(db, dist.id) &&
          await _collectedAtHub(dist, online.recipient?.id)) {
        return await _local(dist, hash, stationId);
      }
      return online;
    } on ApiUnreachable {
      onReachable?.call(false);
      if (dist.requiresConnection) throw const HeldTrustOffline();
    } on TypeError {
      // An answer that is not a scan result (a proxy page, a newer server): the phone's own list decides, except on a
      // held-trust distribution, which never falls back.
      if (dist.requiresConnection) throw const HeldTrustOffline();
    } on ApiError catch (e) {
      // A server that failed (5xx), a session that ended (401) or an app the server wants updated (426) gave no answer
      // about this token: the person at the table must not be stopped, so the phone's own list decides, except on a
      // held-trust distribution, which keeps its own sentence. Every other refusal is real and is shown.
      if (e.status < 500 && e.status != 401 && e.status != 426) rethrow;
      if (e.status >= 500) onReachable?.call(false);
      if (dist.requiresConnection) throw const HeldTrustOffline();
    }
    return _local(dist, hash, stationId);
  }

  Future<ScanOutcome> _fromOnline(
    DistributionInfo dist,
    Map<String, dynamic> body,
    String hash,
  ) async {
    var view = body['recipient'] is Map
        ? RecipientView.fromOnline(
            (body['recipient'] as Map).cast<String, dynamic>(),
            dist,
          )
        : null;
    if (view != null) {
      view = view.withPeople(await RecipientView.loadPeople(db, view.id));
    }
    final prev = body['previous'] as Map?;
    return ScanOutcome(
      result: await _finishable(dist, body['result'] as String, view?.id),
      source: ScanSource.online,
      tokenHash: hash,
      recipient: view,
      previous: prev == null
          ? null
          : CollectedInfo(
              at: prev['at'] as String?,
              station: prev['stationName'] as String?,
              staff: prev['staffName'] as String?,
            ),
    );
  }

  Future<ScanOutcome> _local(
    DistributionInfo dist,
    String hash,
    String? stationId,
  ) async {
    if (!await ScanFacts.hasPackage(db, dist.id)) throw const NoLocalList();
    var facts = await ScanFacts.fromLocal(db, dist.id, hash, stationId);
    var result = classifyScan(facts);
    // Each round notes one more family member as collected, so this ends.
    while (!isBlocked(result.result) &&
        await _collectedAtHub(dist, result.recipientId)) {
      facts = await ScanFacts.fromLocal(db, dist.id, hash, stationId);
      result = classifyScan(facts);
    }
    RecipientView? view;
    String? householdId;
    if (result.recipientId != null) {
      view = await RecipientView.local(
        db,
        dist,
        result.recipientId!,
        tokenHash: hash,
      );
      householdId = view?.householdId;
    } else if (result.result == 'not_on_list') {
      view = await _knownElsewhere(dist, hash);
      householdId = view?.householdId;
    }
    final r = facts.recipient;
    final code = await _finishable(dist, result.result, result.recipientId);
    final outcome = ScanOutcome(
      result: code,
      source: ScanSource.local,
      tokenHash: hash,
      recipient: view,
      previous: code == 'already_collected' && r != null
          ? CollectedInfo(
              at: r.collectedAt,
              station: r.collectedStation,
              staff: r.collectedBy,
            )
          : null,
    );
    if (outcome.blocked) {
      householdId ??= (await _knownElsewhere(dist, hash))?.householdId;
      await queueScanDenial(
        db,
        dist: dist,
        result: result.result,
        at: _clock(),
        tokenHash: hash,
        householdId: householdId,
        stationId: stationId ?? view?.stationId,
        ownerUserId: ownerUserId,
        ownerName: ownerName,
        countryId: countryId,
        countryCode: countryCode,
      );
    }
    return outcome;
  }

  /// Whether the hub knows that [recipientId] collected, which this phone's list did not; it is noted here. This
  /// person's own unanswered handover does not count: they finish it (see [_finishable]).
  Future<bool> _collectedAtHub(
    DistributionInfo dist,
    String? recipientId,
  ) async {
    final ask = checkHub;
    if (ask == null || recipientId == null) return false;
    final facts = await ScanFacts.factsForRecipient(db, dist.id, recipientId);
    if (facts == null || facts.status == 'collected') return false;
    final answer = await ask(dist.id, recipientId);
    if (answer.status != HubStatus.alreadyCollected) return false;
    final mine = await db.openAttempts(
      ownerUserId,
      distributionId: dist.id,
      recipientId: recipientId,
    );
    if (mine.any((a) => a.collectionId == answer.collectionId)) return false;
    await markCollected(
      db,
      recipientId,
      at: answer.at,
      station: answer.station,
      staff: answer.staff,
      collectionId: answer.collectionId,
    );
    return true;
  }

  /// A family this person already tried to save, without an answer, may show as collected because of that very handover:
  /// it opens, so they can finish it (see [Confirm]). Every other result stands.
  Future<String> _finishable(
    DistributionInfo dist,
    String result,
    String? recipientId,
  ) async {
    if (result != 'already_collected' || recipientId == null) return result;
    final open = await db.openAttempts(
      ownerUserId,
      distributionId: dist.id,
      recipientId: recipientId,
    );
    return open.isEmpty ? result : 'on_list';
  }

  /// A card of a family that is in another downloaded distribution: its name and reference tell who it is.
  Future<RecipientView?> _knownElsewhere(
    DistributionInfo dist,
    String hash,
  ) async {
    final tokens = await (db.select(
      db.tokenHashes,
    )..where((t) => t.hash.equals(hash))).get();
    for (final t in tokens) {
      final row = await (db.select(
        db.recipients,
      )..where((r) => r.id.equals(t.recipientId))).getSingleOrNull();
      if (row == null) continue;
      final d = jsonDecode(row.dataJson) as Map<String, dynamic>;
      return RecipientView(
        id: row.id,
        householdId: d['householdId'] as String?,
        ref: d['householdRef'] as String? ?? '',
        name: d['displayName'] as String? ?? '',
        size: (d['size'] as num?)?.toInt() ?? 0,
        stationName: '',
        fund: null,
        mayReceive: const [],
        items: const [],
      );
    }
    return null;
  }
}
