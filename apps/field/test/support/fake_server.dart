import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/sync/manifest_verifier.dart';
import 'package:crypto/crypto.dart' as crypto;
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const distId = '22222222-2222-4222-8222-222222222222';
const stationId = '33333333-3333-4333-8333-333333333333';

String sha(List<int> bytes) => crypto.sha256.convert(bytes).toString();

/// One recipient as the server sends it, with the fields the app unpacks.
Map<String, Object?> recipient(int n, {String? hash}) => {
  'id': 'r$n',
  'householdId': 'h$n',
  'householdRef': 'HH-$n',
  'displayName': 'Family $n',
  'size': 4,
  'stationId': stationId,
  'status': 'waiting',
  'tokenHashes': [
    {
      'hash': hash ?? n.toString().padLeft(64, '0'),
      'kind': 'family',
      'revoked': false,
    },
  ],
  'people': [
    {'id': 'p$n', 'name': 'Person $n', 'role': 'head', 'mayCollect': true},
  ],
  'mayReceive': <Object?>[],
};

/// A chunk text as Postgres prints jsonb: spaces after colons and commas and the keys in its own order. Decoding and
/// encoding this again would give other bytes, so only a hash over the bytes as served matches the manifest.
Uint8List chunkBytes(int index, List<Map<String, Object?>> recipients) {
  final items = recipients.map(
    (r) =>
        '{"id": "${r['id']}", "stationId": "${r['stationId']}", "displayName": "\\u0627 ${r['displayName']}", "status": "waiting", "tokenHashes": ${jsonEncode(r['tokenHashes'])}, "people": ${jsonEncode(r['people'])}}',
  );
  return Uint8List.fromList(
    utf8.encode('{"index": $index, "recipients": [${items.join(', ')}]}'),
  );
}

/// A fake BMS API serving one signed package. [cutAfter] makes the connection fail once that many chunk requests have
/// been answered (the phone loses signal), [wrongHash] counts how many times a chunk comes back damaged.
class FakeServer {
  FakeServer({int chunks = 10, int perChunk = 2, String? distribution})
    : distribution = distribution ?? distId {
    final pair = ed.generateKey();
    _private = pair.privateKey;
    publicKey = base64.encode(pair.publicKey.bytes);
    for (var i = 0; i < chunks; i++) {
      bodies.add(
        chunkBytes(i, [
          for (var j = 0; j < perChunk; j++) recipient(i * perChunk + j),
        ]),
      );
    }
    packageId = '11111111-1111-4111-8111-11111111111${packagesMade % 10}';
  }

  final String distribution;
  late final ed.PrivateKey _private;
  late final String publicKey;
  final bodies = <Uint8List>[];
  late String packageId;
  int packagesMade = 0;

  int? cutAfter;
  int chunkRequests = 0;
  final wrongHash = <int, int>{};
  final requested = <int>[];
  int packagePosts = 0;
  int completes = 0;
  bool badSignature = false;
  String? answerAs;
  String? chunkError;
  final headersSeen = <Map<String, String>>[];

  /// What the changes feed answers for a cursor (null on the first pull); the cursors asked with are kept.
  Map<String, Object?> Function(String? since)? changes;

  /// The changes feed refuses with this error code and status.
  (String, int)? changesError;
  final sinceSeen = <String?>[];

  /// The `Date` header the changes feed answers with (the server's clock), when set.
  String? date;
  bool offline = false;

  /// The complete call fails like this: no signal, or an error code with its status.
  bool completeOffline = false;
  (String, int)? completeError;

  /// Every complete request that arrived, answered or not; and how long the server takes to answer one.
  int completeAttempts = 0;
  Duration? completeDelay;

  PackageManifest manifest() {
    final unsigned = PackageManifest(
      packageId: packageId,
      distributionId: answerAs ?? distribution,
      generatedAt: '2026-12-20T08:00:00.000Z',
      chunkCount: bodies.length,
      chunkSha256: [for (final b in bodies) sha(b)],
      publicKeyId: 'fe812c12f3ab4ce6',
      signature: '',
    );
    final sig = base64.encode(
      ed.sign(_private, ManifestVerifier.signedBytes(unsigned)),
    );
    return PackageManifest.tryParse({
      ...unsigned.toJson(),
      'signature': badSignature ? base64.encode(List.filled(64, 1)) : sig,
    })!;
  }

  Future<http.Response> handle(http.Request r) async {
    headersSeen.add(r.headers);
    final path = r.url.path;
    if (r.method == 'POST' &&
        path == '/api/field/distributions/$distribution/package') {
      packagePosts++;
      packagesMade++;
      return http.Response(
        jsonEncode(manifest().toJson()),
        201,
        headers: {'content-type': 'application/json'},
      );
    }
    if (r.method == 'GET' &&
        path == '/api/field/distributions/$distribution/changes') {
      if (offline) throw const SocketException('no signal');
      sinceSeen.add(r.url.queryParameters['since']);
      final err = changesError;
      if (err != null) {
        return http.Response(
          jsonEncode({'error': err.$1, 'message': ''}),
          err.$2,
        );
      }
      return http.Response(
        jsonEncode(changes!(r.url.queryParameters['since'])),
        200,
        headers: {'content-type': 'application/json', 'date': ?date},
      );
    }
    final chunk = RegExp(r'^/api/field/packages/([^/]+)/chunks/(\d+)$')
        .firstMatch(path);
    if (r.method == 'GET' && chunk != null) {
      if (chunkError != null) {
        return http.Response(
          jsonEncode({'error': chunkError, 'message': ''}),
          chunkError == 'package_expired' ? 409 : 404,
        );
      }
      if (cutAfter != null && chunkRequests >= cutAfter!) {
        throw const SocketException('no signal');
      }
      chunkRequests++;
      final i = int.parse(chunk.group(2)!);
      requested.add(i);
      var body = bodies[i];
      final bad = wrongHash[i] ?? 0;
      if (bad > 0) {
        wrongHash[i] = bad - 1;
        body = Uint8List.fromList([...body, 32]);
      }
      return http.Response.bytes(
        body,
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (r.method == 'POST' && path.endsWith('/complete')) {
      completeAttempts++;
      final delay = completeDelay;
      if (delay != null) await Future<void>.delayed(delay);
      if (completeOffline) throw const SocketException('no signal');
      final err = completeError;
      if (err != null) {
        return http.Response(
          jsonEncode({'error': err.$1, 'message': ''}),
          err.$2,
        );
      }
      completes++;
      return http.Response('{"ok":true}', 200);
    }
    return http.Response('{"error":"not_found","message":""}', 404);
  }

  ApiClient api() => ApiClient(
    baseUrl: 'https://api.example.test',
    httpClient: MockClient(handle),
    deviceId: () async => 'device-1',
    appVersion: '0.1.0',
    token: () async => 'tok',
  );
}
