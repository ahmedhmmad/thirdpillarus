import 'dart:convert';

import '../auth/session.dart';
import '../data/db.dart';

/// One row of the queue read as what it holds. The payload is what Confirm and the scan service wrote: the item as the
/// server's schema defines it, plus display-only keys at the top level (`stationName`, `staffName`, `ownerName`, `label`,
/// `countryId`, `countryCode`) that never leave the phone. Only the `countryId` of a registration is sent.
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
  bool get isAssistance => type == 'assistance';

  /// The registration of a family: it belongs to a country, not to a distribution.
  bool get isIntake => type == 'intake';
  String? get distributionId => payload['distributionId'] as String?;

  Map<String, dynamic>? get _body {
    final b =
        payload[isCollection
            ? 'collection'
            : isAssistance
            ? 'assistance'
            : isIntake
            ? 'intake'
            : 'denial'];
    return b is Map<String, dynamic> ? b : null;
  }

  /// The UUID the server answers this item by (the collection's or the denial's `id`).
  String? get itemId => switch (_body?['id']) {
    final String id => id,
    _ => null,
  };
  String? get recipientId => _body?['recipientId'] as String?;
  String? get deviceTime => _body?['deviceTime'] as String?;
  String? get denialResult => isDenial ? (_body?['result'] as String?) : null;

  /// Display only: who made it, and the country of the handover.
  String? get ownerName =>
      (payload['ownerName'] ?? payload['staffName']) as String?;
  String? get countryId => payload['countryId'] as String?;
  String? get countryCode => payload['countryCode'] as String?;
  String? get stationName => payload['stationName'] as String?;

  /// A forwarded collection must never silently become a handover by the hub operator.
  Map<String, Object?>? toSyncItem() {
    final body = _body;
    if (isIntake) {
      final country = payload['countryId'];
      return itemId == null ||
              country is! String ||
              payload.containsKey('relay') ||
              body!['payload'] is! Map
          ? null
          : {'type': 'intake', 'countryId': country, 'intake': body};
    }
    final dist = distributionId;
    if (body == null || dist == null || itemId == null) return null;
    if (payload.containsKey('relay')) {
      final relay = payload['relay'];
      if (!isCollection ||
          relay is! Map<String, dynamic> ||
          relay['staffId'] != ownerUserId ||
          relay['packageId'] is! String ||
          relay['token'] is! String ||
          (relay['token'] as String).isEmpty) {
        return null;
      }
      return {
        'type': 'hub_collection',
        'distributionId': dist,
        'collection': body,
        'relay': {
          'staffId': ownerUserId,
          'packageId': relay['packageId'],
          'token': relay['token'],
        },
      };
    }
    return {
      'type': type,
      'distributionId': dist,
      if (isCollection)
        'collection': body
      else if (isAssistance)
        'assistance': body
      else
        'denial': body,
    };
  }

  /// The only cross-user path is a signed scanner relay on the registered hub.
  /// The API verifies the relay, device, origin and distribution assignment.
  bool mayBeSentBy(Session s) {
    if (!payload.containsKey('relay')) return ownerUserId == s.userId;
    return countryId != null &&
        countryId!.isNotEmpty &&
        s.leadCountryIds.contains(countryId) &&
        toSyncItem()?['type'] == 'hub_collection';
  }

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

  /// `accepted`, `replay`, `duplicate`, `rejected` or `retry` (it still waits), once the server has answered.
  String? get result => _result['result'] as String?;
  String? get error => _result['error'] as String?;
  Map<String, Object?> get params {
    final p = _result['params'];
    return p is Map ? Map<String, Object?>.from(p) : const {};
  }

  /// The server took it and a manager reversed it since: it no longer counts as collected on this phone.
  bool get reversed => _result['reversed'] == true;
  String get reversedResultJson => jsonEncode({..._result, 'reversed': true});

  /// What is kept of a registration the server has: whose and when, and nothing of the family.
  String get sentIntakeJson => jsonEncode({
    'type': 'intake',
    'countryId': countryId,
    'countryCode': countryCode,
    'ownerName': ownerName,
    'intake': {'id': itemId, 'signedAt': signedAt},
  });

  /// A registration: when the family signed, and when the server took it.
  String? get signedAt => _body?['signedAt'] as String?;
  DateTime? get acceptedAt =>
      DateTime.tryParse(_result['acceptedAt'] as String? ?? '');

  List<String> get flags => [
    for (final f in (_result['flags'] as List? ?? const [])) '$f',
  ];
}
