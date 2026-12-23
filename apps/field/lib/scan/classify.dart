import 'dart:convert';

import 'package:drift/drift.dart';

import '../data/db.dart';

/// Port of `packages/shared/src/scan.ts`; it must pass `packages/shared/src/scan-vectors.json`.
/// The string values are the TypeScript ones: token kind `family|distribution|digital` (a digital ID classifies exactly
/// like a family card), distribution status, unit
/// `household|person`, recipient status `waiting|collected|denied|absent|removed`, fund rule
/// `zakat_and_sadaqah|zakat_only|sadaqah_only`.
class DistributionFacts {
  const DistributionFacts({
    required this.id,
    required this.status,
    required this.unit,
  });
  final String id;
  final String status;
  final String unit;
}

class RecipientFacts {
  const RecipientFacts({
    required this.id,
    required this.stationId,
    required this.status,
    required this.fundRule,
    required this.eligibleForFund,
    this.collectedAt,
    this.collectedStation,
    this.collectedBy,
    this.collectionId,
  });
  final String id;
  final String stationId;
  final String status;
  final String fundRule;
  final bool eligibleForFund;

  /// For a collected recipient: when, at which station and by whom (from the package or feed, or from the handover
  /// still queued on this phone where the queue item carries them). Not part of classification.
  final String? collectedAt;
  final String? collectedStation;
  final String? collectedBy;

  /// The UUID of the recorded handover, when this phone knows it.
  final String? collectionId;
}

class _Queued {
  const _Queued({this.id, this.at, this.station, this.staff});
  final String? id;
  final String? at;
  final String? station;
  final String? staff;
}

class ScanResult {
  const ScanResult(this.result, [this.recipientId]);
  final String result;
  final String? recipientId;

  @override
  String toString() => 'ScanResult($result, $recipientId)';
}

class ScanFacts {
  const ScanFacts({
    required this.tokenHash,
    this.tokenKind,
    this.tokenRevoked,
    this.tokenDistributionId,
    required this.distribution,
    this.recipient,
    this.scannedStationId,
  });

  final String tokenHash;

  /// Null when no digital id has this hash.
  final String? tokenKind;
  final bool? tokenRevoked;

  /// For a distribution token: the distribution it was issued for.
  final String? tokenDistributionId;
  final DistributionFacts distribution;

  /// The recipient row of this token's household (or person) in this distribution, if listed.
  final RecipientFacts? recipient;
  final String? scannedStationId;

  /// Loads the facts from the downloaded package of [distributionId]. Only an activated package counts: before
  /// activation (or with no package) the hash is unknown.
  ///
  /// A handover recorded on this phone and not yet sent is read from the queue (SyncItem shape,
  /// `{type: 'collection', distributionId, collection: {recipientId}}`, status waiting or sent) and counts as
  /// collected, so a re-download that restores the server's state cannot hand the same family out twice.
  /// Tasks 15 and 16 must keep that payload shape.
  ///
  /// [recipientId] asks about one person of the card's family (per-person distributions list several under one card).
  static Future<ScanFacts> fromLocal(
    AppDatabase db,
    String distributionId,
    String tokenHash,
    String? stationId, {
    String? recipientId,
  }) async {
    final hash = tokenHash.toLowerCase();
    final fallback = DistributionFacts(
      id: distributionId,
      status: 'closed',
      unit: 'household',
    );
    final pkg = await _activePackage(db, distributionId);
    if (pkg == null) {
      return ScanFacts(
        tokenHash: hash,
        distribution: fallback,
        scannedStationId: stationId,
      );
    }
    final (row, header) = pkg;
    final distribution = DistributionFacts(
      id: distributionId,
      status: header['status'] as String? ?? 'closed',
      unit: header['unit'] as String? ?? 'household',
    );

    final inPackage =
        await (db.select(db.tokenHashes)..where(
              (t) =>
                  t.hash.equals(hash) &
                  t.recipientId.isInQuery(
                    db.selectOnly(db.recipients)
                      ..addColumns([db.recipients.id])
                      ..where(db.recipients.packageId.equals(row.packageId)),
                  ),
            ))
            .get();
    final token = inPackage.isNotEmpty
        ? inPackage.first
        : await (db.select(db.tokenHashes)..where((t) => t.hash.equals(hash)))
              .get()
              .then((l) => l.isEmpty ? null : l.first);
    if (token == null) {
      return ScanFacts(
        tokenHash: hash,
        distribution: distribution,
        scannedStationId: stationId,
      );
    }

    RecipientFacts? recipient;
    if (inPackage.isNotEmpty) {
      // On a person distribution several recipients of a household share one family hash.
      final ids = {
        for (final t in inPackage)
          if (recipientId == null || t.recipientId == recipientId)
            t.recipientId,
      };
      final rows =
          await (db.select(db.recipients)..where(
                (t) => t.id.isIn(ids) & t.packageId.equals(row.packageId),
              ))
              .get();
      final queued = await _queuedCollections(db, distributionId);
      final candidates = <RecipientFacts>[
        for (final r in rows) _factsOf(r, header, queued),
      ];
      // The server's order (scan.service.ts recipientOf): not removed, a waiting one first, then by id.
      final live = candidates.where((c) => c.status != 'removed').toList()
        ..sort((a, b) {
          final w =
              (b.status == 'waiting' ? 1 : 0) - (a.status == 'waiting' ? 1 : 0);
          return w != 0 ? w : a.id.compareTo(b.id);
        });
      recipient = live.isNotEmpty
          ? live.first
          : (candidates.isNotEmpty ? candidates.first : null);
    }
    return ScanFacts(
      tokenHash: hash,
      tokenKind: token.kind,
      tokenRevoked: token.revoked,
      tokenDistributionId: token.distributionId,
      distribution: distribution,
      recipient: recipient,
      scannedStationId: stationId,
    );
  }

  static RecipientFacts _factsOf(
    RecipientRow r,
    Map<String, dynamic> header,
    Map<String, _Queued> queued,
  ) {
    final data = jsonDecode(r.dataJson) as Map<String, dynamic>;
    var status = data['status'] as String? ?? 'waiting';
    var at = data['collectedAt'] as String?;
    var station = data['collectedStation'] as String?;
    var by = data['collectedBy'] as String?;
    var collection = data['collectionId'] as String?;
    final q = queued[r.id];
    // Also for a family the list calls absent or denied: it did collect, and the server hears of it later.
    if (q != null && status != 'collected' && status != 'removed') {
      status = 'collected';
      collection ??= q.id;
      at ??= q.at;
      station ??= q.station;
      by ??= q.staff;
    }
    return RecipientFacts(
      id: r.id,
      stationId: r.stationId,
      status: status,
      fundRule:
          data['fundRule'] as String? ??
          header['fundRule'] as String? ??
          'zakat_and_sadaqah',
      eligibleForFund: data['eligibleForFund'] == true,
      collectedAt: at,
      collectedStation: station,
      collectedBy: by,
      collectionId: status == 'collected' ? collection : null,
    );
  }

  /// Whether an activated package of [distributionId] is on this phone (without one nothing can be classified).
  static Future<bool> hasPackage(AppDatabase db, String distributionId) async =>
      await _activePackage(db, distributionId) != null;

  /// The facts of every recipient of the downloaded package, a handover still queued on this phone counted.
  static Future<Map<String, RecipientFacts>> factsForPackage(
    AppDatabase db,
    String distributionId,
  ) async {
    final pkg = await _activePackage(db, distributionId);
    if (pkg == null) return const {};
    final (row, header) = pkg;
    final rows = await (db.select(
      db.recipients,
    )..where((t) => t.packageId.equals(row.packageId))).get();
    final queued = await _queuedCollections(db, distributionId);
    return {for (final r in rows) r.id: _factsOf(r, header, queued)};
  }

  /// One recipient's facts from the downloaded package; null when it is not there.
  static Future<RecipientFacts?> factsForRecipient(
    AppDatabase db,
    String distributionId,
    String recipientId,
  ) async => (await factsForPackage(db, distributionId))[recipientId];

  static Future<(DistributionRow, Map<String, dynamic>)?> _activePackage(
    AppDatabase db,
    String distributionId,
  ) async {
    final rows = await (db.select(
      db.distributions,
    )..where((t) => t.activatedAt.isNotNull())).get();
    (DistributionRow, Map<String, dynamic>)? best;
    for (final row in rows) {
      try {
        final header = jsonDecode(row.headerJson) as Map<String, dynamic>;
        if (header['id'] != distributionId) continue;
        if (best == null || row.activatedAt!.isAfter(best.$1.activatedAt!)) {
          best = (row, header);
        }
      } on Object {
        continue;
      }
    }
    return best;
  }

  /// Recipient ids with a handover still on this phone for [distributionId].
  static Future<Map<String, _Queued>> _queuedCollections(
    AppDatabase db,
    String distributionId,
  ) async {
    final items =
        await (db.select(db.queueItems)..where(
              (t) => t.status.isNotIn([
                QueueStatus.rejected.name,
                QueueStatus.lost.name,
              ]),
            ))
            .get();
    final ids = <String, _Queued>{};
    for (final i in items) {
      try {
        final p = jsonDecode(i.payloadJson) as Map<String, dynamic>;
        if (p['type'] != 'collection' ||
            p['distributionId'] != distributionId) {
          continue;
        }
        // Undone on the server since it was sent (the changes feed said so): the family may collect again.
        if (i.resultJson != null &&
            (jsonDecode(i.resultJson!) as Map)['reversed'] == true) {
          continue;
        }
        final c = p['collection'] as Map<String, dynamic>;
        final id = c['recipientId'];
        if (id is! String) continue;
        // Optional names a handover may carry for "collected at X by Y"; the device time is the time.
        String? str(String k) => (c[k] ?? p[k]) as String?;
        ids[id] = _Queued(
          id: c['id'] as String?,
          at: str('deviceTime'),
          station: str('stationName'),
          staff: str('staffName'),
        );
      } on Object {
        continue;
      }
    }
    return ids;
  }
}

/// zakat_only blocks an ineligible recipient (null); the other rules never block.
String? decideFund(String rule, bool eligible) {
  if (rule == 'sadaqah_only') return 'sadaqah';
  if (eligible) return 'zakat';
  return rule == 'zakat_only' ? null : 'sadaqah';
}

ScanResult classifyScan(ScanFacts f) {
  if (f.tokenKind == null) return const ScanResult('unknown_token');
  if (f.tokenRevoked == true) return const ScanResult('revoked');
  if (f.tokenKind == 'distribution') {
    final open =
        f.distribution.status == 'pending' ||
        f.distribution.status == 'scheduled';
    if (f.tokenDistributionId != f.distribution.id || !open) {
      return const ScanResult('not_valid_for_distribution');
    }
  }
  final r = f.recipient;
  if (r == null || r.status == 'removed') {
    return const ScanResult('not_on_list');
  }
  if (r.status == 'collected') return ScanResult('already_collected', r.id);
  if (decideFund(r.fundRule, r.eligibleForFund) == null) {
    return ScanResult('not_eligible_for_fund', r.id);
  }
  if (f.scannedStationId != null && f.scannedStationId != r.stationId) {
    return ScanResult('on_list_other_station', r.id);
  }
  return ScanResult('on_list', r.id);
}

/// Notes on this phone that a family collected. The same fields the changes puller writes, so every screen reads one
/// shape; what is not known keeps its earlier value. `heardHere` says that the changes feed has not listed this collection
/// yet, so the server may not have it (see [ChangesPuller]).
Future<void> markCollected(
  AppDatabase db,
  String recipientId, {
  String? at,
  String? station,
  String? staff,
  String? collectionId,
}) async {
  final row = await (db.select(
    db.recipients,
  )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
  if (row == null) return;
  final data = jsonDecode(row.dataJson) as Map<String, dynamic>;
  if (data['status'] == 'removed') return;
  if (data['status'] != 'collected' || data['collectionId'] != collectionId) {
    data['heardHere'] = true;
  }
  data['status'] = 'collected';
  if (at != null && at.isNotEmpty) data['collectedAt'] = at;
  if (station != null && station.isNotEmpty) data['collectedStation'] = station;
  if (staff != null && staff.isNotEmpty) data['collectedBy'] = staff;
  if (collectionId != null) data['collectionId'] = collectionId;
  await (db.update(db.recipients)..where((t) => t.id.equals(recipientId)))
      .write(RecipientsCompanion(dataJson: Value(jsonEncode(data))));
}
