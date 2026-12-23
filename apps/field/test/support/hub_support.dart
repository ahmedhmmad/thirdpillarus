import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/sync/hub_identity.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;

final _key = ed.newKeyFromSeed(Uint8List(32));

/// The public half of the key [hubToken] signs with, as the app is configured with it.
final hubPublicKey = base64.encode(ed.public(_key).bytes);

/// A hub credential as the server signs them.
String hubToken({
  String country = 'country',
  String distribution = 'dist',
  String user = 'user',
  String device = 'device',
  String package = 'package',
  required DateTime issued,
  required DateTime expires,
}) {
  final body =
      'field-hub-v1.$country.$distribution.$user.$device.$package'
      '.${issued.millisecondsSinceEpoch}.${expires.millisecondsSinceEpoch}';
  return '$body.${base64.encode(ed.sign(_key, Uint8List.fromList(utf8.encode(body))))}';
}

/// A certificate and key as Android makes them, valid for one day from now.
Future<({HubIdentity identity, String certificate, String privateKey})>
testHubIdentity() async {
  final dir = await Directory.systemTemp.createTemp('hub-test-');
  try {
    final tool = Platform.isWindows
        ? r'C:\Program Files\Git\usr\bin\openssl.exe'
        : 'openssl';
    final result = await Process.run(tool, [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=test.invalid',
      '-keyout',
      'test.key',
      '-out',
      'test.pem',
    ], workingDirectory: dir.path);
    if (result.exitCode != 0) throw StateError('openssl: ${result.stderr}');
    final certificate = await File('${dir.path}/test.pem').readAsString();
    final privateKey = await File('${dir.path}/test.key').readAsString();
    return (
      identity: HubIdentity.fromPem(certificate, privateKey),
      certificate: certificate,
      privateKey: privateKey,
    );
  } finally {
    await dir.delete(recursive: true);
  }
}
