import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:drift/drift.dart' show InsertMode;

import '../data/db.dart';

bool isAttachment(String kind) => kind == 'family_photo' || kind == 'document';

/// Every receipt file is sealed and its name ends in this. A photo or document of an older build is sealed without it; a
/// signature or thumbprint without it was written in the clear and is still uploaded.
const sealedSuffix = '.sealed';

/// The bytes of the receipt file [kind] at [path], as they were captured.
Future<Uint8List> openReceiptFile(
  AppDatabase db,
  String kind,
  String path,
  Uint8List stored,
) async => path.endsWith(sealedSuffix) || isAttachment(kind)
    ? openAttachment(db, path, stored)
    : stored;

// SQLCipher protects this independent random key. Rekeying the database
// preserves queued files. Wiping its contents destroys the key too.
const _keyName = 'attachments.aes256.v1';
final _cipher = AesGcm.with256bits();

Future<SecretKey> _key(AppDatabase db, {bool create = false}) async {
  final query = db.select(db.meta)..where((m) => m.key.equals(_keyName));
  var row = await query.getSingleOrNull();
  if (row == null && create) {
    final key = await _cipher.newSecretKey();
    await db
        .into(db.meta)
        .insert(
          MetaCompanion.insert(
            key: _keyName,
            value: base64Encode(await key.extractBytes()),
          ),
          mode: InsertMode.insertOrIgnore,
        );
    row = await query.getSingle();
  }
  if (row == null) throw const FormatException('Missing attachment key');
  return SecretKey(base64Decode(row.value));
}

Future<Uint8List> sealAttachment(
  AppDatabase db,
  String path,
  Uint8List bytes,
) async {
  final box = await _cipher.encrypt(
    bytes,
    secretKey: await _key(db, create: true),
    aad: utf8.encode(path),
  );
  return box.concatenation();
}

Future<Uint8List> openAttachment(
  AppDatabase db,
  String path,
  Uint8List bytes,
) async {
  final box = SecretBox.fromConcatenation(
    bytes,
    nonceLength: _cipher.nonceLength,
    macLength: _cipher.macAlgorithm.macLength,
  );
  return Uint8List.fromList(
    await _cipher.decrypt(
      box,
      secretKey: await _key(db),
      aad: utf8.encode(path),
    ),
  );
}
