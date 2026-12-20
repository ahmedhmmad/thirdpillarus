import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

import '../data/db.dart';
import '../handover/handover_request.dart';
import '../scan/distribution_info.dart';
import 'hub_token.dart';
import 'hub_transport.dart';

const hubPort = 38443;

/// Discovery gives only the address. The signed download determines trust.
class HubClient {
  HubClient(this.db, this.publicKey, this.clock);
  final AppDatabase db;
  final String publicKey;
  final DateTime Function() clock;
  static const _channel = MethodChannel('us.thirdpillar.field/hub');

  Future<Map<String, dynamic>?> send(
    HandoverRequest request,
    Map<String, Object?> collection,
  ) async {
    const unavailable = {'status': 'unavailable'};
    try {
      final active = await DistributionInfo.activePackage(
        db,
        request.distributionId,
      );
      if (active == null) return unavailable;
      final manifest = jsonDecode(active.manifestJson) as Map;
      final hub = manifest['hub'];
      if (hub == null) {
        return manifest['fieldPolicy']?['hubRequired'] == true
            ? unavailable
            : null;
      }
      final device = collection['deviceId'] as String;
      final token = manifest['hubToken'];
      if (token is! String ||
          !verifyHubToken(
            token,
            publicKey: publicKey,
            countryId: request.countryId,
            distributionId: request.distributionId,
            userId: request.ownerUserId,
            deviceId: device,
            packageId: active.packageId,
            now: clock(),
          )) {
        return unavailable;
      }
      // Local handovers require the same scoped, unexpired staff credential.
      if (hub['deviceId'] == device) {
        if (await db.hubRetired(
          request.distributionId,
          hub['fingerprint'] as String,
        )) {
          return unavailable;
        }
        return null;
      }
      final gateway = await _channel.invokeMethod<String>('gateway');
      if (gateway == null) return unavailable;
      return await sendToHub(
        address: InternetAddress(gateway),
        port: hubPort,
        fingerprint: hub['fingerprint'] as String,
        token: token,
        collection: collection,
      );
    } on Object {
      // Do not turn lost acknowledgements, expired credentials or TLS failures
      // into permission to hand over a second time.
      return unavailable;
    }
  }
}
