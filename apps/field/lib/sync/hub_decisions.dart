import '../data/db.dart';
import '../handover/handover_request.dart';
import '../scan/classify.dart';
import '../scan/distribution_info.dart';
import 'queue_entry.dart';

enum HubStatus {
  accepted,

  /// The hub already holds this very handover (same UUID, family and staff member): as good as accepted.
  replay,
  alreadyCollected,

  /// The answer to a check: the hub knows of no collection for the family.
  waiting,

  /// The hub, or this phone's own credential for it, says no; [HubDecision.code] says why.
  refused,

  /// No answer: the hub is off or out of reach, or its answer was lost.
  unreachable,

  /// This distribution works without a hub on this phone: the handover is saved here.
  notUsed,

  /// This phone is the hub: the decision is made here, in the transaction that saves the handover.
  thisPhone,
}

/// What the distribution's hub says about one handover. Confirm sees nothing else of the hub (see [AskHub]).
class HubDecision {
  const HubDecision(
    this.status, {
    this.collectionId,
    this.staff,
    this.at,
    this.station,
    this.code,
    this.mayHold = false,
    this.required = false,
    this.pending,
  });

  const HubDecision.refused(String code) : this(HubStatus.refused, code: code);

  /// Reads an answer of the hub protocol. Anything unknown is no answer: it must never let a handover through.
  factory HubDecision.fromJson(Map<String, dynamic> j) {
    String? text(String key) => j[key] is String ? j[key] as String : null;
    return HubDecision(
      switch (j['status']) {
        'accepted' => HubStatus.accepted,
        'replay' => HubStatus.replay,
        'already_collected' => HubStatus.alreadyCollected,
        'waiting' => HubStatus.waiting,
        'refused' => HubStatus.refused,
        _ => HubStatus.unreachable,
      },
      collectionId: text('id'),
      staff: text('staff'),
      at: text('at'),
      station: text('station'),
      code: text('code'),
      pending: j['pending'] is int ? j['pending'] as int : null,
    );
  }

  final HubStatus status;

  /// The handover the answer is about: for [HubStatus.alreadyCollected] the recorded one (null when this hub does not
  /// know its UUID), so a phone recognises its own handover and does not take it for a second collection.
  final String? collectionId;
  final String? staff;
  final String? at;
  final String? station;

  /// The `errors.<code>` that says why, when it is known.
  final String? code;

  /// The handover was sent but the answer was lost: the hub may hold it.
  final bool mayHold;

  /// With [HubStatus.unreachable]: the country works with a hub, so a supervisor must approve saving without it.
  final bool required;

  /// The handovers the hub still has to send to the server.
  final int? pending;

  /// Whether the hub itself said something about this family.
  bool get decided => const {
    HubStatus.accepted,
    HubStatus.replay,
    HubStatus.alreadyCollected,
  }.contains(status);

  Map<String, dynamic> toJson({required int pending}) => {
    'id': ?collectionId,
    'status': status == HubStatus.alreadyCollected
        ? 'already_collected'
        : status.name,
    'staff': ?staff,
    'at': ?at,
    'station': ?station,
    'code': ?code,
    'pending': pending,
  };
}

/// Asks the hub about a handover, when the server gave no answer or the hub still holds handovers the server lacks.
typedef AskHub = Future<HubDecision> Function(
  HandoverRequest request,
  Map<String, Object?> collection,
);

/// Asks the hub whether a family collected, without recording anything.
typedef CheckHub = Future<HubDecision> Function(
  String distributionId,
  String recipientId,
);

/// The handovers of [distributionId] this phone still has to send.
Future<int> pendingHandovers(AppDatabase db, String distributionId) async => [
  for (final row in await db.select(db.queueItems).get())
    if (row.status == QueueStatus.waiting)
      if (QueueEntry.fromRow(row) case final e
          when e.isCollection && e.distributionId == distributionId)
        e,
].length;

/// The answer for a UUID this hub has already recorded, or null for a new one. The same UUID, family and staff member
/// is the same handover sent again, whatever else the phone built differently, so it is never refused.
Future<HubDecision?> recordedHandover(
  AppDatabase db, {
  required String distributionId,
  required String recipientId,
  required String collectionId,
  required String staffUserId,
}) async {
  for (final row in await db.select(db.queueItems).get()) {
    final item = QueueEntry.fromRow(row);
    if (item.itemId != collectionId) continue;
    final same =
        item.isCollection &&
        item.distributionId == distributionId &&
        item.recipientId == recipientId &&
        item.ownerUserId == staffUserId &&
        (row.status == QueueStatus.waiting || row.status == QueueStatus.sent);
    // Taken by another handover or another staff member: never confirmed as this one.
    return same
        ? HubDecision(HubStatus.replay, collectionId: collectionId)
        : const HubDecision.refused('hub_record_invalid');
  }
  return null;
}

/// Decides one handover against everything this hub knows and records it with [persist], in one transaction, so two
/// phones (or a phone and the hub itself) can never both collect for one family. The caller authenticates staff and
/// validates the handover before entering this step.
/// Both cards for one entitlement must resolve to the same recipient.
Future<HubDecision> decideHubCollection(
  AppDatabase db, {
  required String distributionId,
  required String recipientId,
  required String collectionId,
  required String staffUserId,
  required Future<void> Function() persist,
}) => db.transaction(() async {
  final recorded = await recordedHandover(
    db,
    distributionId: distributionId,
    recipientId: recipientId,
    collectionId: collectionId,
    staffUserId: staffUserId,
  );
  if (recorded != null) return recorded;
  final distribution = await DistributionInfo.load(db, distributionId);
  if (distribution == null || distribution.requiresConnection) {
    return const HubDecision.refused('hub_list_old');
  }
  if (!const {'pending', 'scheduled'}.contains(distribution.status)) {
    return const HubDecision.refused('distribution_closed');
  }
  final facts = await ScanFacts.factsForRecipient(
    db,
    distributionId,
    recipientId,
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
  // As a scan decides: a family marked absent or denied may still collect; one taken off the list may not.
  if (facts == null || facts.status == 'removed') {
    return const HubDecision.refused('recipient_not_found');
  }
  if (decideFund(facts.fundRule, facts.eligibleForFund) == null) {
    return const HubDecision.refused('not_eligible_for_fund');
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
  return HubDecision(HubStatus.accepted, collectionId: collectionId);
});
