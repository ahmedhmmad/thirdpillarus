import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';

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

/// The fingerprint must come from the authenticated distribution setup.
/// Even a certificate trusted by the system must match the distribution pin.
Future<Map<String, dynamic>> sendToHub({
  required InternetAddress address,
  required int port,
  required String fingerprint,
  required String token,
  required Map<String, dynamic> collection,
}) async {
  bool matches(X509Certificate cert) {
    final now = DateTime.now();
    return !now.isBefore(cert.startValidity) &&
        now.isBefore(cert.endValidity) &&
        sha256.convert(cert.der).toString() == fingerprint;
  }

  final socket = await SecureSocket.connect(
    address,
    port,
    context: SecurityContext(withTrustedRoots: false),
    onBadCertificate: matches,
    timeout: _timeout,
  );
  try {
    final peer = socket.peerCertificate;
    if (peer == null || !matches(peer)) {
      throw HandshakeException('Unexpected hub certificate');
    }
    await _write(socket, {'token': token, 'collection': collection});
    return await _read(socket).timeout(_timeout);
  } finally {
    socket.destroy();
  }
}

class HubRequest {
  const HubRequest._(
    this.token,
    this.staffId,
    this.deviceId,
    this.packageId,
    this.collection,
  );
  final String token;
  final String staffId;
  final String deviceId;
  final String packageId;
  final Map<String, dynamic> collection;
}

class HubServer {
  HubServer._(this._server);
  final SecureServerSocket _server;
  final _connections = <SecureSocket>{};
  int get port => _server.port;

  static Future<HubServer> bind({
    required InternetAddress address,
    required SecurityContext context,
    required String countryId,
    required String distributionId,
    required String publicKey,
    required DateTime Function() clock,
    required Future<Map<String, dynamic>> Function(HubRequest) handle,
    int port = 0,
  }) async {
    final hub = HubServer._(
      await SecureServerSocket.bind(address, port, context),
    );
    hub._server.listen(
      (socket) async {
        if (hub._connections.length >= 32) {
          socket.destroy();
          return;
        }
        hub._connections.add(socket);
        try {
          final message = await _read(socket).timeout(_timeout);
          final token = message['token'];
          final collection = message['collection'];
          final parts = token is String && token.length <= 512
              ? token.split('.')
              : <String>[];
          if (token is! String ||
              parts.length != 9 ||
              collection is! Map<String, dynamic> ||
              collection['deviceId'] != parts[4] ||
              !verifyHubToken(
                token,
                publicKey: publicKey,
                countryId: countryId,
                distributionId: distributionId,
                userId: parts[3],
                deviceId: parts[4],
                packageId: parts[5],
                now: clock(),
              )) {
            await _write(socket, {'status': 'unauthorized'});
          } else {
            final request = HubRequest._(
              token,
              parts[3],
              parts[4],
              parts[5],
              collection,
            );
            await _write(socket, await handle(request).timeout(_timeout));
          }
          await socket.close().timeout(_timeout);
        } on Exception {
          // No acknowledgement on malformed input or failed persistence.
          // The sender must retain and retry the same collection UUID.
        } finally {
          hub._connections.remove(socket);
          socket.destroy();
        }
      },
      onError: (Object _) {
        // A failed TLS handshake must not stop other phones connecting.
      },
    );
    return hub;
  }

  Future<void> close() async {
    await _server.close();
    for (final socket in _connections.toList()) {
      socket.destroy();
    }
  }
}
