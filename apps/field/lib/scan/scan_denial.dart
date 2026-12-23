import 'dart:convert';

import '../data/db.dart';
import '../util/uuid.dart';
import 'distribution_info.dart';

/// A blocked attempt this phone (or the hub) decided, queued as a `scan_denial` so the server's scan log gets it; the
/// server logs what it blocks itself.
///
/// The station is required by the server: [stationId] (the staff member's, else the family's), else the distribution's
/// first; with none known nothing is queued. [ownerName], [countryId] and [countryCode] are display only, kept so the
/// queue can say whose it is and which country's Country Manager may send it (the sender drops them).
Future<void> queueScanDenial(
  AppDatabase db, {
  required DistributionInfo dist,
  required String result,
  required DateTime at,
  required String ownerUserId,
  String? tokenHash,
  String? householdId,
  String? stationId,
  String? ownerName,
  String? countryId,
  String? countryCode,
}) async {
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
        'tokenHash': ?tokenHash,
        'householdId': ?householdId,
        'stationId': station,
        'result': result,
        'deviceTime': at.toUtc().toIso8601String(),
      },
      'ownerName': ?ownerName,
      'countryId': ?countryId,
      'countryCode': ?countryCode,
    }),
  );
}
