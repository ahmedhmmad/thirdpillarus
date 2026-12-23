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
    this.onAccepted,
  });
  final AppDatabase db;
  final String countryId;
  final String distributionId;
  final String managerId;
  final String deviceId;
  final String packageId;
  final String publicKey;
  final DateTime Function() clock;

  /// Told after each handover accepted from another phone, so it is sent on at once when there is internet.
  final void Function()? onAccepted;

  /// While the person at this phone decides whether to sign out, nothing new is taken: it would be wiped unseen.
  bool held = false;

  /// The TLS context is provisioned for this distribution by the host.
  Future<int?> listen(
    HubSession sync, {
    required InternetAddress address,
    required HubIdentity identity,
    void Function()? onStopped,
    int port = 0,
  }) async {
    int? bound;
    final started = await sync.host(countryId, () async {
      final (authorization, _) = await _authorize(managerId);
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
        refuse: (code) => _answer(HubDecision.refused(code)),
        onStopped: onStopped,
        port: port,
      );
      bound = server.port;
      return server.close;
    }, distribution: distributionId);
    return started ? bound : null;
  }

  /// Whether this phone may act as the hub now, and the name of [staffId] on its staff list; else the refusal code.
  Future<
    (({DistributionRow active, String name, String fingerprint})?, String?)
  >
  _authorize(String staffId) async {
    // This phone stopped being the hub the scanner's list names: both download again.
    const stale = (null, 'hub_list_old');
    final session = await db.currentSession();
    if (session == null ||
        session.userId != managerId ||
        session.countryId != countryId ||
        !Session.fromRow(session).leadCountryIds.contains(countryId)) {
      return stale;
    }
    final active = await DistributionInfo.activePackage(db, distributionId);
    if (active == null || active.packageId != packageId) return stale;
    final String name;
    final String fingerprint;
    try {
      final manifest = jsonDecode(active.manifestJson);
      final hub = manifest is Map ? manifest['hub'] : null;
      if (hub is! Map ||
          hub['deviceId'] != deviceId ||
          hub['fingerprint'] is! String) {
        return stale;
      }
      // The changes feed said that another phone is the hub now.
      if (manifest['hubChanged'] == true) return stale;
      fingerprint = hub['fingerprint'] as String;
      if (await db.hubRetired(distributionId, fingerprint)) return stale;
      final credential = manifest is Map ? manifest['hubToken'] : null;
      if (credential is! String) return (null, 'hub_credential_expired');
      final code = hubCredentialCode(
        checkHubToken(
          credential,
          publicKey: publicKey,
          countryId: countryId,
          distributionId: distributionId,
          userId: managerId,
          deviceId: deviceId,
          packageId: packageId,
          now: clock(),
        ),
      );
      if (code != null) return (null, code);
      final roster = manifest is Map ? manifest['hubStaff'] : null;
      final assigned = roster is Map ? roster[staffId] : null;
      if (assigned is! String || assigned.trim().isEmpty) {
        return (null, 'hub_not_assigned');
      }
      name = assigned;
    } on FormatException {
      return stale;
    }
    return ((active: active, name: name, fingerprint: fingerprint), null);
  }

  Future<Map<String, dynamic>> _answer(HubDecision decision) async =>
      decision.toJson(pending: await pendingHandovers(db, distributionId));

  Future<Map<String, dynamic>> receive(HubRequest request) async {
    final decision = await db.transaction(
      () async => held
          ? const HubDecision.refused('hub_unavailable')
          : request.check
          ? await _check(request)
          : await _decide(request),
    );
    // Counted first: the answer says this handover still has to be sent.
    final answer = await _answer(decision);
    if (decision.status == HubStatus.accepted) onAccepted?.call();
    return answer;
  }

  /// Whether a family collected, as far as this hub knows. Records nothing.
  Future<HubDecision> _check(HubRequest request) async {
    final (authorization, code) = await _authorize(request.staffId);
    if (authorization == null) return HubDecision.refused(code!);
    final recipient = request.collection['recipientId'];
    if (recipient is! String) return const HubDecision(HubStatus.waiting);
    final facts = await ScanFacts.factsForRecipient(
      db,
      distributionId,
      recipient,
    );
    if (facts == null) return const HubDecision.refused('hub_list_old');
    if (facts.status != 'collected') {
      return const HubDecision(HubStatus.waiting);
    }
    return HubDecision(
      HubStatus.alreadyCollected,
      collectionId: facts.collectionId,
      staff: facts.collectedBy,
      at: facts.collectedAt,
      station: facts.collectedStation,
    );
  }

  Future<HubDecision> _decide(HubRequest request) async {
    const invalid = HubDecision.refused('hub_record_invalid');
    const stale = HubDecision.refused('hub_list_old');
    const badCard = HubDecision.refused('hub_card_not_valid');
    final (authorization, code) = await _authorize(request.staffId);
    if (authorization == null) return HubDecision.refused(code!);
    final active = authorization.active;
    final name = authorization.name;
    final collection = request.collection;
    final id = collection['id'];
    final recipient = collection['recipientId'];
    if (id is! String || !_uuid.hasMatch(id) || recipient is! String) {
      return invalid;
    }
    // Before every other check: a handover this hub holds stays accepted even if the card was revoked or the list
    // changed since, or the phone would hand out twice.
    final recorded = await recordedHandover(
      db,
      distributionId: distributionId,
      recipientId: recipient,
      collectionId: id,
      staffUserId: request.staffId,
    );
    if (recorded != null) return recorded;
    final time = collection['deviceTime'];
    if (!_validMetadata(collection) ||
        time is! String ||
        !_validTime(time) ||
        collection['mode'] != 'offline' ||
        collection['identityChecked'] != true ||
        !const {'manual', 'scan'}.contains(collection['method'])) {
      return invalid;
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
      return invalid;
    }
    final family = await RecipientView.local(
      db,
      dist,
      recipient,
      tokenHash: hash as String?,
    );
    if (family == null) return stale;
    if (family.collectorId == null ||
        family.collectorId != collection['collectedByPersonId']) {
      // The card belongs to someone else, or the lists disagree on who collects.
      return hash == null ? stale : badCard;
    }
    // The phone sends no station when the distribution has only one: the family's own is meant.
    final station = collection['stationId'] ?? family.stationId;
    if (station is! String || !dist.stations.any((s) => s.id == station)) {
      return stale;
    }
    if (station != family.stationId) {
      final reason = collection['otherStationReason'];
      if (reason is! String || reason.trim().isEmpty) return invalid;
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
          return const HubDecision.refused('hub_supervisor_unknown');
        }
      }
    }
    if (family.items.any((item) => item.kind == 'cash') &&
        !const {
          'signature',
          'thumbprint',
          'paper',
        }.contains(collection['receipt'])) {
      return invalid;
    }
    if (hash is String) {
      // One family card may stand for several people of a per-person distribution: it must be a card of this one.
      final scan = classifyScan(
        await ScanFacts.fromLocal(
          db,
          distributionId,
          hash,
          family.stationId,
          recipientId: recipient,
        ),
      );
      // A family that may not draw on this fund is refused below, with that reason.
      if (!const {
        'on_list',
        'already_collected',
        'not_eligible_for_fund',
      }.contains(scan.result)) {
        return badCard;
      }
    }
    final facts = await ScanFacts.factsForRecipient(
      db,
      distributionId,
      recipient,
    );
    if (facts?.status != 'collected') {
      // The host saves this family with the server right now, or got no answer yet: the server may already hold it.
      final own = await db.openAttempts(
        managerId,
        distributionId: distributionId,
        recipientId: recipient,
      );
      if (own.isNotEmpty) return const HubDecision.refused('hub_family_open');
    }
    return decideHubCollection(
      db,
      distributionId: distributionId,
      recipientId: recipient,
      collectionId: id,
      staffUserId: request.staffId,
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
        // As for a handover of this phone's own staff: the aid was given, also if the server refuses the record later.
        await markCollected(
          db,
          recipient,
          at: time,
          station: dist.stationName(station),
          staff: name,
          collectionId: id,
        );
      },
    );
  }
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
