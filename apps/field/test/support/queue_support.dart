import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/data/db.dart';
import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart' show Value;
import 'package:http/http.dart' as http;

import 'scan_harness.dart';

const json = {'content-type': 'application/json; charset=utf-8'};

/// Who is signed in on the phone: the one row of the session table.
Future<void> signInAs(
  AppDatabase db, {
  String id = 'u1',
  String name = 'Amina R.',
  String country = 'c1',
  String code = 'GZ',
  List<String> leads = const [],
}) => db.saveSession(
  userId: id,
  name: name,
  token: 'tok',
  lastOnlineContact: DateTime.utc(2026, 12, 20, 9),
  countryId: country,
  countryCode: code,
  leadCountryIds: leads,
);

String uuid(int n) =>
    '00000000-0000-4000-8000-${n.toRadixString(16).padLeft(12, '0')}';

/// A queued handover exactly as Confirm writes it (with the display-only names and country beside `collection`).
Future<int> queueHandover(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
  String ownerName = 'Amina R.',
  String country = 'c1',
  String? code = 'GZ',
  String distribution = dId,
  List<Map<String, Object?>> files = const [],
}) => db.enqueue(
  ownerUserId: owner,
  payloadJson: jsonEncode({
    'type': 'collection',
    'distributionId': distribution,
    'collection': {
      'id': uuid(n),
      'recipientId': 'r1',
      'method': 'scan',
      'mode': 'offline',
      'deviceTime': '2026-12-20T09:00:00.000Z',
      'collectedByPersonId': 'p-r1',
      'identityChecked': true,
      'deviceId': 'dev',
      if (files.isNotEmpty) 'files': files,
    },
    'stationName': 'Hall A',
    'staffName': ownerName,
    'ownerName': ownerName,
    'countryId': country,
    'countryCode': code,
  }),
);

Future<int> queueDenial(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
}) => db.enqueue(
  ownerUserId: owner,
  payloadJson: jsonEncode({
    'type': 'scan_denial',
    'distributionId': dId,
    'denial': {
      'id': uuid(n),
      'tokenHash': 'a' * 64,
      'stationId': sA,
      'result': 'denied',
      'deviceTime': '2026-12-20T09:00:00.000Z',
    },
    'ownerName': 'Amina R.',
    'countryId': 'c1',
    'countryCode': 'GZ',
  }),
);

/// A handover the wipe deleted before it was sent: only what is needed to say so is kept.
Future<int> queueLostStub(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
}) async {
  final id = await db.enqueue(
    ownerUserId: owner,
    payloadJson: jsonEncode({
      'type': 'collection',
      'distributionId': dId,
      'collection': {'id': uuid(n), 'deviceTime': '2026-12-02T09:00:00.000Z'},
      'stationName': 'Hall A',
      'ownerName': 'Amina R.',
      'countryCode': 'GZ',
    }),
  );
  await (db.update(db.queueItems)..where((t) => t.id.equals(id))).write(
    QueueItemsCompanion(
      status: const Value(QueueStatus.lost),
      resultJson: Value(jsonEncode({'result': 'lost', 'error': 'wipe_unsent'})),
    ),
  );
  return id;
}

/// A handover this phone sent without getting an answer, as Confirm leaves it.
Future<void> openAttempt(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
  String ownerName = 'Amina R.',
  String recipient = 'r1',
  String? receipt,
}) => db
    .into(db.attempts)
    .insert(
      AttemptsCompanion.insert(
        collectionId: uuid(n),
        distributionId: dId,
        recipientId: recipient,
        ownerUserId: owner,
        countryId: 'c1',
        bodyJson: jsonEncode({
          'id': uuid(n),
          'recipientId': recipient,
          'method': 'scan',
          'mode': 'offline',
          'deviceTime': '2026-12-20T09:00:00.000Z',
          'collectedByPersonId': 'p-$recipient',
          'identityChecked': true,
          'receipt': ?receipt,
          'deviceId': 'dev',
        }),
        stationName: const Value('Hall A'),
        staffName: Value(ownerName),
        toServer: const Value(true),
        createdAt: DateTime(2026, 12, 20, 11),
      ),
    );

/// Writes the bytes of a receipt file under [root] and adds its row.
Future<StoredFile> addFile(
  AppDatabase db,
  Directory root, {
  required String collectionId,
  required FileStatus status,
  String kind = 'signature',
  String owner = 'u1',
  String country = 'c1',
  String distribution = '',
  List<int> bytes = const [137, 80, 78, 71, 1, 2, 3],
}) async {
  final ext = switch (kind) {
    'signature' => 'png',
    'signature_strokes' => 'json',
    _ => 'jpg',
  };
  final rel = 'receipts/$collectionId/${kind.replaceAll(':', '_')}.$ext';
  final file = File('${root.path}/$rel')..createSync(recursive: true);
  file.writeAsBytesSync(bytes);
  final id = await db
      .into(db.files)
      .insert(
        FilesCompanion.insert(
          collectionId: collectionId,
          kind: kind,
          path: rel,
          sha256: crypto.sha256.convert(bytes).toString(),
          size: bytes.length,
          status: status,
          ownerUserId: Value(owner),
          countryId: Value(country),
          distributionId: Value(distribution),
        ),
      );
  return (db.select(db.files)..where((t) => t.id.equals(id))).getSingle();
}

Future<StoredFile> fileRow(AppDatabase db, int id) =>
    (db.select(db.files)..where((t) => t.id.equals(id))).getSingle();

Future<QueueRow> queueRow(AppDatabase db, int id) =>
    (db.select(db.queueItems)..where((t) => t.id.equals(id))).getSingle();

/// The server's answer to one sync batch: [answer] gives each item id's result (default accepted).
http.Response syncResponse(
  http.Request r,
  Map<String, Object?> Function(String id)? answer,
) {
  final items = (jsonDecode(r.body) as Map)['items'] as List;
  return http.Response(
    jsonEncode({
      'items': [
        for (final i in items)
          () {
            final m = i as Map;
            final id =
                ((m['collection'] ?? m['denial'] ?? m['intake']) as Map)['id']
                    as String;
            return answer?.call(id) ?? {'id': id, 'status': 'accepted'};
          }(),
      ],
    }),
    201,
    headers: json,
  );
}

http.Response refusal(
  int status,
  String code, [
  Map<String, Object?>? params,
]) => http.Response(
  jsonEncode({'error': code, 'message': 'x', 'params': params ?? {}}),
  status,
  headers: json,
);

Uint8List bytesOf(String s) => Uint8List.fromList(utf8.encode(s));
