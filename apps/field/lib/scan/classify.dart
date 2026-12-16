import 'dart:convert';

import 'package:drift/drift.dart';

import '../data/db.dart';

/// Port of `packages/shared/src/scan.ts`; it must pass `packages/shared/src/scan-vectors.json`.
/// The string values are the TypeScript ones: token kind `family|distribution`, distribution status, unit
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
  });
  final String id;
  final String stationId;
  final String status;
  final String fundRule;
  final bool eligibleForFund;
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
  static Future<ScanFacts> fromLocal(
    AppDatabase db,
    String distributionId,
    String tokenHash,
    String? stationId,
  ) async {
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
      final r =
          await (db.select(db.recipients)..where(
                (t) =>
                    t.id.equals(inPackage.first.recipientId) &
                    t.packageId.equals(row.packageId),
              ))
              .getSingleOrNull();
      if (r != null) {
        final data = jsonDecode(r.dataJson) as Map<String, dynamic>;
        var status = data['status'] as String? ?? 'waiting';
        if (status == 'waiting' &&
            (await _queuedCollections(db, distributionId)).contains(r.id)) {
          status = 'collected';
        }
        recipient = RecipientFacts(
          id: r.id,
          stationId: r.stationId,
          status: status,
          fundRule:
              data['fundRule'] as String? ??
              header['fundRule'] as String? ??
              'zakat_and_sadaqah',
          eligibleForFund: data['eligibleForFund'] == true,
        );
      }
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
  static Future<Set<String>> _queuedCollections(
    AppDatabase db,
    String distributionId,
  ) async {
    final items = await (db.select(
      db.queueItems,
    )..where((t) => t.status.isNotValue(QueueStatus.rejected.name))).get();
    final ids = <String>{};
    for (final i in items) {
      try {
        final p = jsonDecode(i.payloadJson) as Map<String, dynamic>;
        if (p['type'] != 'collection' ||
            p['distributionId'] != distributionId) {
          continue;
        }
        final id = (p['collection'] as Map<String, dynamic>)['recipientId'];
        if (id is String) ids.add(id);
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
