import 'dart:convert';

import '../auth/session.dart';
import '../data/db.dart';

/// One row of the queue read as what it holds. The payload is what Confirm and the scan service wrote: the item as the
/// server's schema defines it, plus display-only keys at the top level (`stationName`, `staffName`, `ownerName`,
/// `countryId`, `countryCode`) that never leave the phone.
class QueueEntry {
  QueueEntry._(this.row, this.payload);

  factory QueueEntry.fromRow(QueueRow row) {
    Map<String, dynamic> payload;
    try {
      final decoded = jsonDecode(row.payloadJson);
      payload = decoded is Map<String, dynamic> ? decoded : {};
    } on FormatException {
      payload = {};
    }
    return QueueEntry._(row, payload);
  }

  final QueueRow row;
  final Map<String, dynamic> payload;

  int get id => row.id;
  QueueStatus get status => row.status;
  String get ownerUserId => row.ownerUserId;
  String? get type => payload['type'] as String?;
  bool get isCollection => type == 'collection';
  bool get isDenial => type == 'scan_denial';
  String? get distributionId => payload['distributionId'] as String?;

  Map<String, dynamic>? get _body {
    final b = payload[isCollection ? 'collection' : 'denial'];
    return b is Map<String, dynamic> ? b : null;
  }

  /// The UUID the server answers this item by (the collection's or the denial's `id`).
  String? get itemId => _body?['id'] as String?;
  String? get recipientId => _body?['recipientId'] as String?;
  String? get deviceTime => _body?['deviceTime'] as String?;
  String? get denialResult => isDenial ? (_body?['result'] as String?) : null;

  /// Display only: who made it, and the country a Country Manager must be of to send it for them.
  String? get ownerName =>
      (payload['ownerName'] ?? payload['staffName']) as String?;
  String? get countryId => payload['countryId'] as String?;
  String? get countryCode => payload['countryCode'] as String?;
  String? get stationName => payload['stationName'] as String?;

  /// The item as `POST /api/field/sync` takes it: only `type`, `distributionId` and the collection or denial. Null when
  /// the row holds nothing the server could read.
  Map<String, Object?>? toSyncItem() {
    final body = _body;
    final dist = distributionId;
    if (body == null || dist == null || itemId == null) return null;
    return {
      'type': type,
      'distributionId': dist,
      if (isCollection) 'collection': body else 'denial': body,
    };
  }

  /// Call 10: the staff member's own queue, or one that a Country Manager of the handover's country sends for them. A
  /// row that does not say its country (made before the phone wrote it) can only be sent by its owner.
  bool mayBeSentBy(Session s) =>
      ownerUserId == s.userId ||
      (countryId != null &&
          countryId!.isNotEmpty &&
          s.leadCountryIds.contains(countryId));

  Map<String, dynamic> get _result {
    final j = row.resultJson;
    if (j == null) return const {};
    try {
      final d = jsonDecode(j);
      return d is Map<String, dynamic> ? d : const {};
    } on FormatException {
      return const {};
    }
  }

  /// `accepted`, `replay`, `duplicate` or `rejected`, once the server has answered.
  String? get result => _result['result'] as String?;
  String? get error => _result['error'] as String?;
  Map<String, Object?> get params {
    final p = _result['params'];
    return p is Map ? Map<String, Object?>.from(p) : const {};
  }

  List<String> get flags => [
    for (final f in (_result['flags'] as List? ?? const [])) '$f',
  ];
}
