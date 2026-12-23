import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;

import 'hub_token.dart';

const _limit = 32768;
const _timeout = Duration(seconds: 8);

/// One bounded JSON message in each direction. Receipt bytes stay on the
/// originating phone and are uploaded separately from the collection.
Future<Map<String, dynamic>> _read(SecureSocket socket) async {
  final bytes = BytesBuilder();
  await for (final chunk in socket) {
    final end = chunk.indexOf(10);
    if (bytes.length + (end < 0 ? chunk.length : end) > _limit) {
      throw const FormatException();
    }
    if (end < 0) {
      bytes.add(chunk);
      continue;
    }
    bytes.add(chunk.sublist(0, end));
    final value = jsonDecode(utf8.decode(bytes.takeBytes()));
    if (value is Map<String, dynamic>) return value;
    throw const FormatException();
  }
  throw const SocketException('Incomplete hub message');
}

Future<void> _write(SecureSocket socket, Map<String, dynamic> value) async {
  final bytes = utf8.encode(jsonEncode(value));
  if (bytes.length > _limit) throw const FormatException();
  socket.add(bytes);
  socket.add(const [10]);
  await socket.flush().timeout(_timeout);
}

/// The hub answered with its own certificate, but by this phone's clock it is not valid now.
class HubClockWrong implements Exception {
  const HubClockWrong();
}

/// The fingerprint must come from the authenticated distribution setup.
/// Even a certificate trusted by the system must match the distribution pin.
///
/// Sends a [collection] to record, or with [check] asks about one without recording anything.
/// [onSending] is called just before the message leaves: after that, a failure means the hub may hold it.
Future<Map<String, dynamic>> sendToHub({
  required InternetAddress address,
  required int port,
  required String fingerprint,
  required String token,
  Map<String, dynamic>? collection,
  Map<String, dynamic>? check,
  void Function()? onSending,
  Duration timeout = _timeout,
}) async {
  assert((collection == null) != (check == null));
  var clockWrong = false;
  bool matches(X509Certificate cert) {
    if (sha256.convert(cert.der).toString() != fingerprint) return false;
    final now = DateTime.now();
    clockWrong =
        now.add(hubClockTolerance).isBefore(cert.startValidity) ||
        now.subtract(hubClockTolerance).isAfter(cert.endValidity);
    return !clockWrong;
  }

  final SecureSocket socket;
  try {
    socket = await SecureSocket.connect(
      address,
      port,
      context: SecurityContext(withTrustedRoots: false),
      onBadCertificate: matches,
      timeout: timeout,
    );
  } on HandshakeException {
    if (clockWrong) throw const HubClockWrong();
    rethrow;
  }
  try {
    final peer = socket.peerCertificate;
    if (peer == null || !matches(peer)) {
      throw HandshakeException('Unexpected hub certificate');
    }
    onSending?.call();
    await _write(socket, {
      'token': token,
      'collection': ?collection,
      'check': ?check,
    });
    return await _read(socket).timeout(timeout);
  } finally {
    socket.destroy();
  }
}

/// Made only by [HubServer], after it verified the token.
class HubRequest {
  @visibleForTesting
  const HubRequest(
    this.token,
    this.staffId,
    this.deviceId,
    this.packageId,
    this.collection, {
    this.check = false,
  });
  final String token;
  final String staffId;
  final String deviceId;
  final String packageId;

  /// The handover to record; for a [check] only its `recipientId` (absent: just whether the hub is there).
  final Map<String, dynamic> collection;
  final bool check;
}

class HubServer {
  HubServer._(this._server);
  final ServerSocket _server;

  /// Each open connection: its address and its socket (the raw one gives way to the TLS one after the handshake).
  final _connections = <Object, ({String from, Socket socket})>{};
  bool _closed = false;
  int get port => _server.port;

  /// Connections at the same time, counted from the first byte: one that never finishes its TLS handshake holds a place
  /// for [_timeout] at most, and one address cannot take every place.
  static const maxConnections = 32;
  static const maxPerAddress = 4;

  /// [refuse] builds the answer for a request whose credential is not valid. [onStopped]: the listener ended without
  /// [close].
  static Future<HubServer> bind({
    required InternetAddress address,
    required SecurityContext context,
    required String countryId,
    required String distributionId,
    required String publicKey,
    required DateTime Function() clock,
    required Future<Map<String, dynamic>> Function(HubRequest) handle,
    required Future<Map<String, dynamic>> Function(String code) refuse,
    void Function()? onStopped,
    int port = 0,
  }) async {
    final hub = HubServer._(await ServerSocket.bind(address, port));
    void stopped() {
      if (!hub._closed) onStopped?.call();
    }

    Future<void> serve(Socket raw) async {
      final String from;
      try {
        from = raw.remoteAddress.address;
      } on SocketException {
        raw.destroy(); // it went away already
        return;
      }
      final all = hub._connections;
      if (all.length >= maxConnections ||
          all.values.where((c) => c.from == from).length >= maxPerAddress) {
        raw.destroy();
        return;
      }
      final id = Object();
      all[id] = (from: from, socket: raw);
      try {
        final socket = await SecureSocket.secureServer(
          raw,
          context,
        ).timeout(_timeout);
        all[id] = (from: from, socket: socket);
        final message = await _read(socket).timeout(_timeout);
        await _write(socket, await hub._answer(message).timeout(_timeout));
        await socket.close().timeout(_timeout);
      } on Exception {
        // No acknowledgement on a failed handshake, malformed input or failed persistence.
        // The sender must retain and retry the same collection UUID.
      } finally {
        all.remove(id)?.socket.destroy();
      }
    }

    hub._answer = (message) async {
      final token = message['token'];
      final check = message['check'];
      final body = check ?? message['collection'];
      final parts = token is String && token.length <= 512
          ? token.split('.')
          : const <String>[];
      if (token is! String ||
          parts.length != 9 ||
          body is! Map<String, dynamic> ||
          (check == null && body['deviceId'] != parts[4])) {
        return refuse('hub_record_invalid');
      }
      final code = hubCredentialCode(
        checkHubToken(
          token,
          publicKey: publicKey,
          countryId: countryId,
          distributionId: distributionId,
          userId: parts[3],
          deviceId: parts[4],
          packageId: parts[5],
          now: clock(),
        ),
      );
      if (code != null) return refuse(code);
      return handle(
        HubRequest(
          token,
          parts[3],
          parts[4],
          parts[5],
          body,
          check: check != null,
        ),
      );
    };
    hub._server.listen(
      (raw) => unawaited(serve(raw)),
      onError: (Object _) => stopped(),
      onDone: stopped,
      cancelOnError: true,
    );
    return hub;
  }

  late final Future<Map<String, dynamic>> Function(Map<String, dynamic>)
  _answer;

  Future<void> close() async {
    _closed = true;
    await _server.close();
    for (final c in _connections.values.toList()) {
      c.socket.destroy();
    }
  }
}
