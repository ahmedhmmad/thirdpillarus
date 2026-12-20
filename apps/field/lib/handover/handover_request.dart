import 'package:flutter/material.dart';

import '../scan/recipient_view.dart';

/// Everything the receipt step (Task 15) needs to record one handover. Task 14 builds it when staff press Confirm on
/// the family screen; the handover itself (receipt, signature, queueing the `collection` item) is not done here.
///
/// A collection queue item (SyncItem `{type: 'collection', distributionId, collection: {...}}`) built from this
/// carries `id` (new UUID), `recipientId`, `method`, `mode`, `deviceTime`, `collectedByPersonId`, `identityChecked:
/// true`, `stationId`, `otherStationReason`, `tokenHash` (scan only), `eligibilityId`, `deviceId`, and, because the
/// scan overlay reads them for "collected at X by Y", `deviceTime`, `stationName` and `staffName`.
class HandoverRequest {
  const HandoverRequest({
    required this.distributionId,
    required this.countryId,
    required this.recipient,
    required this.collectedByPersonId,
    required this.method,
    required this.online,
    required this.deviceTime,
    required this.staffName,
    required this.ownerUserId,
    this.countryCode,
    this.stationId,
    this.stationName,
    this.otherStationReason,
    this.tokenHash,
    this.identityChecked = true,
    this.heldTrust = false,
    this.heldReview = false,
  });

  final String distributionId;
  final String countryId;

  /// The country's short code ("GZ"), shown when the queue names the Country Manager who may send this handover.
  final String? countryCode;
  final RecipientView recipient;
  final String collectedByPersonId;

  /// `scan` (a card was read) or `manual` (found by search, no card).
  final String method;

  /// Whether the server was reachable when staff pressed Confirm (`mode: 'online'`/`'offline'` of the collection).
  final bool online;
  final DateTime deviceTime;
  final String staffName;
  final String ownerUserId;

  /// The station the staff member works at, when the distribution has several.
  final String? stationId;
  final String? stationName;
  final String? otherStationReason;

  /// SHA-256 of the scanned token; null for a manual handover.
  final String? tokenHash;
  final bool identityChecked;

  /// The distribution pays from held zakat: online-only (plan call 2).
  final bool heldTrust;
  final bool heldReview;

  /// Held trust with no connection: the handover must not start.
  bool get refusedOffline => heldTrust && !heldReview && !online;
}

/// Where Confirm leads. Task 15 replaces the default with the receipt and signature step.
typedef HandoverStarter = Future<void> Function(
  BuildContext context,
  HandoverRequest request,
);
