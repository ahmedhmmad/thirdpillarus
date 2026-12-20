import 'dart:convert';
import 'dart:io';

import '../auth/session.dart';
import '../data/db.dart';
import '../scan/classify.dart';
import '../scan/distribution_info.dart';
import '../scan/recipient_view.dart';
import 'hub_decisions.dart';
import 'hub_identity.dart';
import 'hub_session.dart';
import 'hub_transport.dart';
import 'hub_token.dart';

/// Takes identity from the verified request and display names from the local
/// assignment list. Never accept a claimed staff name from a scanning phone.
class HubReceiver {
  HubReceiver(
    this.db, {
    required this.countryId,
    required this.distributionId,
    required this.managerId,
    required this.deviceId,
    required this.packageId,
    required this.publicKey,
    required this.clock,
  });
  final AppDatabase db;
  final String countryId;
  final String distributionId;
  final String managerId;
  final String deviceId;
  final String packageId;
  final String publicKey;
  final DateTime Function() clock;

  /// The TLS context is provisioned for this distribution by the host.
  Future<int?> listen(
    HubSession sync, {
    required InternetAddress address,
    required HubIdentity identity,
    int port = 0,
  }) async {
    int? bound;
    final started = await sync.host(countryId, () async {
      final authorization = await _authorize(managerId);
      if (authorization == null ||
          authorization.fingerprint != identity.fingerprint) {
        return null;
      }
      final server = await HubServer.bind(
        address: address,
        context: identity.context,
        countryId: countryId,
        distributionId: distributionId,
        publicKey: publicKey,
        clock: clock,
        handle: receive,
        port: port,
      );
      bound = server.port;
      return server.close;
    }, distribution: distributionId);
    return started ? bound : null;
  }

  Future<({DistributionRow active, String name, String fingerprint})?>
  _authorize(String staffId) async {
    final session = await db.currentSession();
    if (session == null ||
        session.userId != managerId ||
        session.countryId != countryId ||
        !Session.fromRow(session).leadCountryIds.contains(countryId)) {
      return null;
    }
    final active = await DistributionInfo.activePackage(db, distributionId);
    if (active == null || active.packageId != packageId) return null;
    final String name;
    final String fingerprint;
    try {
      final manifest = jsonDecode(active.manifestJson);
      final hub = manifest is Map ? manifest['hub'] : null;
      if (hub is! Map ||
          hub['deviceId'] != deviceId ||
          hub['fingerprint'] is! String) {
        return null;
      }
      fingerprint = hub['fingerprint'] as String;
      if (await db.hubRetired(distributionId, fingerprint)) return null;
      final roster = manifest is Map ? manifest['hubStaff'] : null;
      final assigned = roster is Map ? roster[staffId] : null;
      if (assigned is! String || assigned.trim().isEmpty) return null;
      name = assigned;
      final credential = manifest is Map ? manifest['hubToken'] : null;
      if (credential is! String ||
          !verifyHubToken(
            credential,
            publicKey: publicKey,
            countryId: countryId,
            distributionId: distributionId,
            userId: managerId,
            deviceId: deviceId,
            packageId: packageId,
            now: clock(),
          )) {
        return null;
      }
    } on FormatException {
      return null;
    }
    return (active: active, name: name, fingerprint: fingerprint);
  }

  Future<Map<String, dynamic>> receive(HubRequest request) => db.transaction(
    () async {
      const refusal = {'status': 'unavailable'};
      final token = request.token.split('.');
      if (token[1] != countryId || token[2] != distributionId) return refusal;
      final authorization = await _authorize(request.staffId);
      if (authorization == null) return refusal;
      final active = authorization.active;
      final name = authorization.name;
      final collection = request.collection;
      final id = collection['id'];
      final recipient = collection['recipientId'];
      final time = collection['deviceTime'];
      if (id is! String ||
          !_uuid.hasMatch(id) ||
          !_validMetadata(collection) ||
          recipient is! String ||
          time is! String ||
          !_validTime(time) ||
          collection['mode'] != 'offline' ||
          collection['identityChecked'] != true ||
          !const {'manual', 'scan'}.contains(collection['method'])) {
        return refusal;
      }
      final dist = DistributionInfo.fromHeader(
        jsonDecode(active.headerJson) as Map<String, dynamic>,
        heldReview: jsonDecode(active.manifestJson)['heldReview'] == true,
      );
      final hash = collection['method'] == 'scan'
          ? collection['tokenHash']
          : null;
      if (collection['method'] == 'scan' &&
          (hash is! String || !RegExp(r'^[0-9a-f]{64}$').hasMatch(hash))) {
        return refusal;
      }
      final family = await RecipientView.local(
        db,
        dist,
        recipient,
        tokenHash: hash as String?,
      );
      if (family == null ||
          family.collectorId == null ||
          family.collectorId != collection['collectedByPersonId']) {
        return refusal;
      }
      final station = collection['stationId'];
      if (station is! String || !dist.stations.any((s) => s.id == station)) {
        return refusal;
      }
      if (station != family.stationId) {
        final reason = collection['otherStationReason'];
        if (reason is! String || reason.trim().isEmpty) return refusal;
        final manifest = jsonDecode(active.manifestJson) as Map;
        final supervisor = collection['supervisorId'];
        if (manifest['fieldPolicy']?['supervisorPinRequired'] != false ||
            supervisor != null) {
          final approvals = manifest['hubApprovals'];
          if (supervisor is! String ||
              approvals is! List ||
              !approvals.any(
                (a) =>
                    a is Map &&
                    a['deviceId'] == request.deviceId &&
                    a['supervisorId'] == supervisor,
              )) {
            return refusal;
          }
        }
      }
      if (family.items.any((item) => item.kind == 'cash') &&
          !const {
            'signature',
            'thumbprint',
            'paper',
          }.contains(collection['receipt'])) {
        return refusal;
      }
      if (hash is String) {
        final scan = classifyScan(
          await ScanFacts.fromLocal(db, distributionId, hash, family.stationId),
        );
        if (scan.recipientId != recipient ||
            !const {'on_list', 'already_collected'}.contains(scan.result)) {
          return refusal;
        }
      }
      final result = await decideHubCollection(
        db,
        distributionId: distributionId,
        recipientId: recipient,
        collectionId: id,
        staffUserId: request.staffId,
        collection: collection,
        persist: () async {
          await db.enqueue(
            ownerUserId: request.staffId,
            payloadJson: jsonEncode({
              'type': 'collection',
              'distributionId': distributionId,
              'countryId': countryId,
              'staffName': name,
              'stationName': dist.stationName(station),
              'collection': collection,
              'relay': {
                'staffId': request.staffId,
                'packageId': request.packageId,
                'token': request.token,
              },
            }),
          );
        },
      );
      return <String, dynamic>{
        'id': id,
        'status': result.status == HubStatus.alreadyCollected
            ? 'already_collected'
            : result.status.name,
        'staff': ?result.staff,
        'at': ?result.at,
      };
    },
  );
}

final _uuid = RegExp(
  r'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$',
  caseSensitive: false,
);
final _hash = RegExp(r'^[a-f0-9]{64}$');

bool _validTime(String value) {
  final parsed = DateTime.tryParse(value);
  return parsed != null &&
      parsed.isUtc &&
      RegExp(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$').hasMatch(value) &&
      parsed.toIso8601String().substring(0, 19) == value.substring(0, 19);
}

bool _validMetadata(Map<String, dynamic> body) {
  if (body.containsKey('receipt') &&
      !const {'signature', 'thumbprint', 'paper'}.contains(body['receipt'])) {
    return false;
  }
  if (body.containsKey('eligibilityId') &&
      !_uuid.hasMatch('${body['eligibilityId']}')) {
    return false;
  }
  if (body.containsKey('tokenHash') &&
      !_hash.hasMatch('${body['tokenHash']}')) {
    return false;
  }
  final reason = body['otherStationReason'];
  if (body.containsKey('otherStationReason') &&
      (reason is! String || reason.length > 500)) {
    return false;
  }
  if (!body.containsKey('files')) return true;
  final files = body['files'];
  if (files is! List || files.length > 5) return false;
  final kinds = <String>{};
  return files.every((file) {
    if (file is! Map) return false;
    final size = file['size'];
    return size is int &&
        size > 0 &&
        size <= 2097152 &&
        const {
          'signature',
          'signature_strokes',
          'family_photo',
          'document',
          'thumbprint',
        }.contains(file['kind']) &&
        kinds.add(file['kind'] as String) &&
        _hash.hasMatch('${file['sha256']}');
  });
}
