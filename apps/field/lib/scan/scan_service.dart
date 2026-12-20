import 'dart:convert';

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../util/uuid.dart';
import 'classify.dart';
import 'distribution_info.dart';
import 'recipient_view.dart';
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

/// A held-trust distribution pays from held zakat and is online-only: with no answer in time there is no offline
/// decision to show (plan call 2).
class HeldTrustOffline implements Exception {
  const HeldTrustOffline();
  @override
  String toString() => 'HeldTrustOffline';
}

/// Resolves one scanned or typed token. Online it asks `POST /api/distributions/:id/scan` (the one place the token is
/// sent in plain text, in the body); with no answer inside the API client's timeout, or offline, it classifies on the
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

  /// [stationId] is the station the staff member works at when the distribution has several (null otherwise); it is
  /// what "at another station" is judged against. Throws [ApiError] for a refusal and [NoLocalList] when offline
  /// with no package.
  Future<ScanOutcome> scan({
    required DistributionInfo dist,
    required String countryId,
    required String raw,
    String? stationId,
  }) async {
    final token = extractToken(raw);
    final hash = hashToken(token);
    try {
      final body = await api.post(
        '/api/distributions/${dist.id}/scan',
        body: {'token': token, 'stationId': ?stationId},
        headers: {'x-country-id': countryId},
      ) as Map<String, dynamic>;
      onReachable?.call(true);
      return await _fromOnline(dist, body, hash);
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
      result: body['result'] as String,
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
    final facts = await ScanFacts.fromLocal(db, dist.id, hash, stationId);
    final result = classifyScan(facts);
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
    final outcome = ScanOutcome(
      result: result.result,
      source: ScanSource.local,
      tokenHash: hash,
      recipient: view,
      previous: result.result == 'already_collected' && r != null
          ? CollectedInfo(
              at: r.collectedAt,
              station: r.collectedStation,
              staff: r.collectedBy,
            )
          : null,
    );
    if (outcome.blocked) {
      householdId ??= (await _knownElsewhere(dist, hash))?.householdId;
      await _queueDenial(
        dist,
        result.result,
        hash,
        householdId,
        stationId ?? view?.stationId,
      );
    }
    return outcome;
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

  /// A `scan_denial` for the sync queue. The station is required by the server: the staff member's station, else the
  /// family's, else the distribution's first; with none known nothing is queued.
  Future<void> _queueDenial(
    DistributionInfo dist,
    String result,
    String hash,
    String? householdId,
    String? stationId,
  ) async {
    final station =
        stationId ?? (dist.stations.isEmpty ? null : dist.stations.first.id);
    if (station == null) return;
    await db.enqueue(
      ownerUserId: ownerUserId,
      payloadJson: jsonEncode({
        'type': 'scan_denial',
        'distributionId': dist.id,
        'denial': {
          'id': uuidV4(),
          'tokenHash': hash,
          'householdId': ?householdId,
          'stationId': station,
          'result': result,
          'deviceTime': _clock().toUtc().toIso8601String(),
        },
        'ownerName': ?ownerName,
        'countryId': ?countryId,
        'countryCode': ?countryCode,
      }),
    );
  }
}
