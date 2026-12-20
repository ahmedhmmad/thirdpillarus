import '../data/db.dart';
import '../scan/classify.dart';
import '../scan/distribution_info.dart';
import 'queue_entry.dart';

enum HubStatus { accepted, replay, conflict, alreadyCollected, unavailable }

class HubDecision {
  const HubDecision(this.status, {this.staff, this.at});
  final HubStatus status;
  final String? staff;
  final String? at;
}

/// Serializes decisions on the hub's single database connection. The caller
/// authenticates staff and validates the handover before entering this step.
/// Both cards for one entitlement must resolve to the same recipient.
Future<HubDecision> decideHubCollection(
  AppDatabase db, {
  required String distributionId,
  required String recipientId,
  required String collectionId,
  required String staffUserId,
  required Map<String, dynamic> collection,
  required Future<void> Function() persist,
}) => db.transaction(() async {
  final distribution = await DistributionInfo.load(db, distributionId);
  if (distribution == null ||
      distribution.requiresConnection ||
      !const {'pending', 'scheduled'}.contains(distribution.status)) {
    return const HubDecision(HubStatus.unavailable);
  }
  final entries = await db.select(db.queueItems).get();
  for (final row in entries) {
    final item = QueueEntry.fromRow(row);
    if (item.itemId != collectionId) continue;
    final same =
        item.isCollection &&
        item.distributionId == distributionId &&
        item.recipientId == recipientId &&
        item.ownerUserId == staffUserId &&
        _sameBody(item.payload['collection'], collection) &&
        (row.status == QueueStatus.waiting || row.status == QueueStatus.sent);
    return HubDecision(same ? HubStatus.replay : HubStatus.conflict);
  }
  final facts = await ScanFacts.factsForRecipient(
    db,
    distributionId,
    recipientId,
  );
  if (facts?.status == 'collected') {
    return HubDecision(
      HubStatus.alreadyCollected,
      staff: facts!.collectedBy,
      at: facts.collectedAt,
    );
  }
  if (facts == null ||
      facts.status != 'waiting' ||
      decideFund(facts.fundRule, facts.eligibleForFund) == null) {
    return const HubDecision(HubStatus.unavailable);
  }
  await persist();
  final saved = await ScanFacts.factsForRecipient(
    db,
    distributionId,
    recipientId,
  );
  if (saved?.status != 'collected') {
    throw StateError('Hub handover missing from the local distribution');
  }
  return const HubDecision(HubStatus.accepted);
});

bool _sameBody(Object? stored, Object? incoming) {
  if (stored is Map && incoming is Map) {
    return stored.length == incoming.length &&
        stored.keys.every(
          (key) =>
              incoming.containsKey(key) &&
              _sameBody(stored[key], incoming[key]),
        );
  }
  if (stored is List && incoming is List) {
    return stored.length == incoming.length &&
        stored.asMap().entries.every(
          (e) => _sameBody(e.value, incoming[e.key]),
        );
  }
  return stored == incoming;
}
