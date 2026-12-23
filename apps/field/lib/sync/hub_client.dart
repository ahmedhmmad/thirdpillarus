import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

import '../data/db.dart';
import '../handover/handover_request.dart';
import '../scan/distribution_info.dart';
import 'hub_decisions.dart';
import 'hub_token.dart';
import 'hub_transport.dart';

const hubPort = 38443;

/// Discovery gives only the address. The signed download determines trust.
class HubClient {
  HubClient(
    this.db,
    this.publicKey,
    this.clock, {
    this.deviceId,
    this.isOnline,
    this.onAnswer,
    this.port = hubPort,
  });
  final AppDatabase db;
  final String publicKey;
  final DateTime Function() clock;
  final int port;

  /// This phone's id, for a [check] (a handover carries its own).
  final Future<String> Function()? deviceId;

  /// Whether the server answers now: only then does "nothing left to send" end the hub's turn (rule 4).
  final bool Function()? isOnline;

  /// Told whether the hub answered (the mode banner).
  final void Function(bool reachable)? onAnswer;
  static const _channel = MethodChannel('us.thirdpillar.field/hub');

  /// Scanning waits for a check, so it does not wait as long as a handover does.
  static const checkTimeout = Duration(seconds: 3);
  static const sendTimeout = Duration(seconds: 8);

  /// An [AskHub].
  Future<HubDecision> send(
    HandoverRequest request,
    Map<String, Object?> collection,
  ) => _ask(
    request.distributionId,
    device: collection['deviceId'] as String,
    countryId: request.countryId,
    userId: request.ownerUserId,
    collection: collection,
  );

  /// A [CheckHub]. Without [recipientId]: only whether the hub is there and what it still has to send.
  Future<HubDecision> check(
    String distributionId, [
    String? recipientId,
  ]) async {
    final session = await db.currentSession();
    final active = await DistributionInfo.activePackage(db, distributionId);
    final country = active?.countryId ?? session?.countryId;
    final device = await deviceId?.call();
    if (session == null || country == null || device == null) {
      return const HubDecision(HubStatus.notUsed);
    }
    return _ask(
      distributionId,
      device: device,
      countryId: country,
      userId: session.userId,
      check: {'recipientId': ?recipientId},
    );
  }

  Future<HubDecision> _ask(
    String distributionId, {
    required String device,
    required String countryId,
    required String userId,
    Map<String, Object?>? collection,
    Map<String, Object?>? check,
  }) async {
    var sent = false;
    var required = false;
    try {
      final active = await DistributionInfo.activePackage(db, distributionId);
      if (active == null) {
        return const HubDecision(HubStatus.unreachable, required: true);
      }
      final manifest = jsonDecode(active.manifestJson) as Map;
      required = manifest['fieldPolicy']?['hubRequired'] == true;
      // Where the hub is optional, a phone that cannot use it saves on its own; elsewhere the person hears why.
      HubDecision refuse(String code) => required
          ? HubDecision.refused(code)
          : const HubDecision(HubStatus.notUsed);

      if (manifest['hubState'] == 'not_assigned') {
        return refuse('hub_not_assigned');
      }
      final hub = manifest['hub'];
      if (hub == null) {
        // No phone hosts: the same as a hub that is gone, so a supervisor may approve working without it.
        return required
            ? const HubDecision(HubStatus.unreachable, required: true)
            : const HubDecision(HubStatus.notUsed);
      }
      final token = manifest['hubToken'];
      final code = token is! String
          ? 'hub_credential_expired'
          : hubCredentialCode(
              checkHubToken(
                token,
                publicKey: publicKey,
                countryId: countryId,
                distributionId: distributionId,
                userId: userId,
                deviceId: device,
                packageId: active.packageId,
                now: clock(),
              ),
            );
      // Local handovers require the same scoped, unexpired staff credential.
      if (code != null) return refuse(code);
      if (hub['deviceId'] == device) {
        // Released here, or the server said that another phone is the hub now.
        if (manifest['hubChanged'] == true ||
            await db.hubRetired(distributionId, hub['fingerprint'] as String)) {
          return refuse('hub_list_old');
        }
        return const HubDecision(HubStatus.thisPhone);
      }
      final timeout = check == null ? sendTimeout : checkTimeout;
      final route = await _route(timeout).timeout(timeout);
      if (route == null) {
        onAnswer?.call(false);
        return HubDecision(HubStatus.unreachable, required: required);
      }
      final answer = HubDecision.fromJson(
        await sendToHub(
          address: route.$1,
          port: route.$2,
          fingerprint: hub['fingerprint'] as String,
          token: token as String,
          collection: collection,
          check: check,
          onSending: () => sent = true,
          timeout: timeout,
        ),
      );
      if (answer.status == HubStatus.unreachable) {
        throw const FormatException('Unknown hub answer');
      }
      onAnswer?.call(true);
      await _answered(distributionId, answer);
      return answer;
    } on HubClockWrong {
      return required
          ? const HubDecision.refused('hub_clock_wrong')
          : const HubDecision(HubStatus.notUsed);
    } on Object {
      // Never "accepted": a lost answer may hide a decision either way.
      onAnswer?.call(false);
      if (collection != null && sent) {
        await db.setHubUsed(distributionId, used: true);
      }
      return HubDecision(
        HubStatus.unreachable,
        required: required,
        mayHold: collection != null && sent,
      );
    }
  }

  /// The hub is back: an approval to work without it ends. It is asked first from now on when it holds something of this
  /// phone, until it has sent everything and the server can be reached.
  Future<void> _answered(String distributionId, HubDecision answer) async {
    await db.clearHubBypass(distributionId);
    if (answer.pending == 0 && isOnline?.call() == true) {
      await db.setHubUsed(distributionId, used: false);
    } else if (answer.status == HubStatus.accepted ||
        answer.status == HubStatus.replay) {
      await db.setHubUsed(distributionId, used: true);
    }
  }

  /// Where the hub listens. A hub has no internet, so Android keeps mobile data as the network for ordinary sockets; the
  /// Android side therefore opens the connection on the Wi-Fi network itself and passes the bytes on through a port of
  /// this phone. TLS and its pin are checked here, end to end. Null: this phone is on no Wi-Fi.
  Future<(InternetAddress, int)?> _route(Duration timeout) async {
    if (Platform.isAndroid) {
      final local = await _channel.invokeMethod<int>('wifiTunnel', {
        'port': port,
        'timeoutMs': timeout.inMilliseconds,
      });
      return local == null ? null : (InternetAddress.loopbackIPv4, local);
    }
    final gateway = await _channel.invokeMethod<String>('gateway');
    return gateway == null ? null : (InternetAddress(gateway), port);
  }
}
