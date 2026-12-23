import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/attachments.dart';
import 'package:bms_field/sync/file_uploader.dart';
import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late FileUploader up;
  late List<http.Request> presigns;
  late List<http.Request> puts;
  late List<http.Request> completes;
  http.Response? Function(http.Request r)? presignAnswer;
  http.Response? Function(http.Request r)? putAnswer;
  http.Response? Function(http.Request r)? completeAnswer;

  Map<String, dynamic> body(http.Request r) =>
      jsonDecode(r.body) as Map<String, dynamic>;

  setUp(() async {
    h = ScanHarness();
    h.api.onReachable = null; // the harness queue would flush a second time
    await signInAs(h.db);
    presigns = [];
    puts = [];
    completes = [];
    presignAnswer = null;
    putAnswer = null;
    completeAnswer = null;
    h.handler = (r) async {
      switch (r.url.path) {
        case '/api/field/files/presign':
          presigns.add(r);
          return presignAnswer?.call(r) ??
              http.Response(
                jsonEncode({
                  'url': 'https://files.example.test/put/${presigns.length}',
                  'expiresAt': '2026-12-20T09:05:00Z',
                }),
                201,
                headers: json,
              );
        case '/put/1' || '/put/2' || '/put/3' || '/put/4':
          puts.add(r);
          return putAnswer?.call(r) ?? http.Response('', 200);
        case '/api/field/files/complete':
          completes.add(r);
          return completeAnswer?.call(r) ??
              http.Response('{"ok":true}', 200, headers: json);
      }
      return http.Response('{}', 200);
    };
    up = FileUploader(db: h.db, api: h.api, filesDir: () async => h.filesRoot);
  });
  tearDown(() => h.close());

  Future<StoredFile> ready({
    FileStatus status = FileStatus.ready,
    String owner = 'u1',
    String country = 'c1',
    String kind = 'signature',
    List<int>? bytes,
    String? collection,
    bool old = true,
  }) async {
    final f = await addFile(
      h.db,
      h.filesRoot,
      collectionId: collection ?? uuid(1),
      status: status,
      owner: owner,
      country: country,
      kind: kind,
      bytes: bytes ?? const [137, 80, 78, 71, 1, 2, 3],
    );
    // An unconfirmed row is asked about only once its file is older than the grace period: these are old.
    if (old) {
      File('${h.filesRoot.path}/${f.path}').setLastModifiedSync(
        DateTime.now().subtract(const Duration(minutes: 10)),
      );
    }
    return f;
  }

  File fileOf(StoredFile f) => File('${h.filesRoot.path}/${f.path}');

  test(
    'presign, PUT, complete; then the row is uploaded and the bytes are gone',
    () async {
      final f = await ready();
      final r = await up.flush();

      expect(r.uploaded, 1);
      expect(body(presigns.single), {
        'collectionId': uuid(1),
        'kind': 'signature',
        'sha256': f.sha256,
        'size': 7,
        'contentType': 'image/png',
      });
      expect(puts.single.url.toString(), 'https://files.example.test/put/1');
      expect(puts.single.bodyBytes, [137, 80, 78, 71, 1, 2, 3]);
      expect(puts.single.headers['Content-Type'], 'image/png');
      // The storage URL gets nothing of the API: no token, no device id.
      expect(puts.single.headers.containsKey('Authorization'), isFalse);
      expect(puts.single.headers.containsKey('X-Device-Id'), isFalse);
      expect(body(completes.single), {
        'collectionId': uuid(1),
        'kind': 'signature',
      });
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
      expect(fileOf(f).existsSync(), isFalse);
    },
  );

  test('only rows whose handover the server holds are taken', () async {
    await ready(status: FileStatus.pendingHandover);
    await ready(status: FileStatus.rejected, kind: 'thumbprint');
    await up.flush();
    expect(h.requests, isEmpty);
  });

  test(
    'a PUT cut off midway is done on the next flush, from the presign',
    () async {
      final f = await ready();
      var cut = true;
      putAnswer = (r) {
        if (!cut) return null;
        cut = false;
        throw const SocketException('signal lost');
      };
      final first = await up.flush();
      expect(first.networkError, isTrue);
      expect((await fileRow(h.db, f.id)).status, FileStatus.ready);
      expect(fileOf(f).existsSync(), isTrue);
      expect(completes, isEmpty);

      final second = await up.flush();
      expect(second.uploaded, 1);
      expect(presigns, hasLength(2));
      expect(puts, hasLength(2));
      expect(completes, hasLength(1));
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
    },
  );

  test('409 file_already_uploaded means it is done', () async {
    final f = await ready();
    presignAnswer = (r) =>
        refusal(409, 'file_already_uploaded', {'kind': 'signature'});
    final r = await up.flush();
    expect(r.uploaded, 1);
    expect(puts, isEmpty);
    expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
    expect(fileOf(f).existsSync(), isFalse);
  });

  group('file_mismatch', () {
    test('when the bytes still hash as declared it reports at once, and keeps the file', () async {
      final f = await ready();
      presignAnswer = (r) =>
          refusal(409, 'file_mismatch', {'kind': 'signature'});
      final r = await up.flush();
      expect(r.refused, 1);
      expect(presigns, hasLength(1));
      final row = await fileRow(h.db, f.id);
      expect(row.status, FileStatus.rejected);
      expect(row.lastError, 'file_mismatch');
      expect(fileOf(f).existsSync(), isTrue);
    });

    test('when the bytes on disk differ from the row it recomputes the hash once, asks again, then reports', () async {
      final f = await ready();
      fileOf(f).writeAsBytesSync([9, 9, 9, 9]);
      presignAnswer = (r) =>
          refusal(409, 'file_mismatch', {'kind': 'signature'});
      final r = await up.flush();
      expect(presigns, hasLength(2));
      expect(
        body(presigns.last)['sha256'],
        crypto.sha256.convert([9, 9, 9, 9]).toString(),
      );
      expect(body(presigns.last)['size'], 4);
      expect(r.refused, 1);
      expect((await fileRow(h.db, f.id)).status, FileStatus.rejected);
    });

    test('a mismatch at complete is judged the same way', () async {
      final f = await ready();
      completeAnswer = (r) =>
          refusal(409, 'file_mismatch', {'kind': 'signature'});
      final r = await up.flush();
      expect(r.refused, 1);
      expect(presigns, hasLength(1));
      expect((await fileRow(h.db, f.id)).lastError, 'file_mismatch');
    });
  });

  group('unconfirmed rows', () {
    test('a presign that works means the server holds the handover: it is uploaded', () async {
      final f = await ready(status: FileStatus.unconfirmed);
      final r = await up.flush();
      expect(r.uploaded, 1);
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
    });

    test('409 file_not_expected means it does not: the row and the file are deleted', () async {
      final f = await ready(status: FileStatus.unconfirmed);
      presignAnswer = (r) => refusal(409, 'file_not_expected');
      await up.flush();
      expect(await h.db.select(h.db.files).get(), isEmpty);
      expect(fileOf(f).existsSync(), isFalse);
      expect(puts, isEmpty);
    });

    test('409 file_already_uploaded means it is done', () async {
      final f = await ready(status: FileStatus.unconfirmed);
      presignAnswer = (r) =>
          refusal(409, 'file_already_uploaded', {'kind': 'signature'});
      await up.flush();
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
    });

    test('no answer leaves it as it was', () async {
      final f = await ready(status: FileStatus.unconfirmed);
      h.offline = true;
      final r = await up.flush();
      expect(r.networkError, isTrue);
      expect((await fileRow(h.db, f.id)).status, FileStatus.unconfirmed);
      expect(fileOf(f).existsSync(), isTrue);
    });
  });

  group('files of a handover without an answer', () {
    Future<void> attempt({bool answered = false, bool toHub = false}) => h.db
        .into(h.db.attempts)
        .insert(
          AttemptsCompanion.insert(
            collectionId: uuid(1),
            distributionId: dId,
            recipientId: 'r1',
            ownerUserId: 'u1',
            countryId: 'c1',
            bodyJson: '{}',
            answered: Value(answered),
            toHub: Value(toHub),
            createdAt: DateTime.utc(2026, 12, 20),
          ),
        );

    test('stay on the phone when the server does not know the handover yet, and go up once it does', () async {
      await attempt();
      final f = await ready(status: FileStatus.unconfirmed);
      var known = false;
      presignAnswer = (r) => known ? null : refusal(409, 'file_not_expected');
      await up.flush();
      expect((await fileRow(h.db, f.id)).status, FileStatus.unconfirmed);
      expect(fileOf(f).existsSync(), isTrue);

      known = true;
      await up.flush();
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
      expect(
        await h.db.openAttempts('u1'),
        hasLength(1),
        reason: 'staff have not heard that it was saved',
      );
    });

    test(
      'stay while the hub may hold it, even after staff got another answer',
      () async {
        await attempt(answered: true, toHub: true);
        final f = await ready(status: FileStatus.unconfirmed);
        var known = false;
        presignAnswer = (r) => known ? null : refusal(409, 'file_not_expected');
        await up.flush();
        expect(fileOf(f).existsSync(), isTrue);

        known = true; // the hub sent it
        await up.flush();
        expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
        expect(await h.db.select(h.db.attempts).get(), isEmpty);
      },
    );

    test(
      'go when nobody holds the handover and staff had their answer',
      () async {
        await attempt(answered: true);
        final f = await ready(status: FileStatus.unconfirmed);
        presignAnswer = (r) => refusal(409, 'file_not_expected');
        await up.flush();
        expect(fileOf(f).existsSync(), isFalse);
        expect(await h.db.select(h.db.files).get(), isEmpty);
        expect(await h.db.select(h.db.attempts).get(), isEmpty);
      },
    );

    test(
      'are not refused for good after a blocked file is asked about again',
      () async {
        await attempt();
        final f = await ready(status: FileStatus.unconfirmed);
        presignAnswer = (r) => refusal(403, 'permission_denied', {
          'missingPermission': 'distributions',
        });
        await up.flush();
        await up.unblock();
        presignAnswer = (r) => refusal(409, 'file_not_expected');
        await up.flush();
        expect((await fileRow(h.db, f.id)).status, FileStatus.unconfirmed);
        expect(fileOf(f).existsSync(), isTrue);
      },
    );
  });

  test('a sealed signature is opened before it is sent; one an older build wrote in the clear goes as it is', () async {
    const png = [137, 80, 78, 71, 5, 5];
    final sealed = 'receipts/${uuid(2)}/signature.png$sealedSuffix';
    File('${h.filesRoot.path}/$sealed')
      ..createSync(recursive: true)
      ..writeAsBytesSync(
        await sealAttachment(h.db, sealed, Uint8List.fromList(png)),
      );
    await h.db
        .into(h.db.files)
        .insert(
          FilesCompanion.insert(
            collectionId: uuid(2),
            kind: 'signature',
            path: sealed,
            sha256: crypto.sha256.convert(png).toString(),
            size: png.length,
            status: FileStatus.ready,
            ownerUserId: const Value('u1'),
          ),
        );
    await ready();
    expect((await up.flush()).uploaded, 2);
    expect(puts.map((r) => r.bodyBytes), [
      png,
      [137, 80, 78, 71, 1, 2, 3],
    ]);
  });

  group('whose files', () {
    test("another user's rows, unconfirmed or ready, are neither uploaded nor resolved", () async {
      final a = await ready(owner: 'u2', status: FileStatus.unconfirmed);
      final b = await ready(owner: 'u2', kind: 'thumbprint');
      await up.flush();
      expect(h.requests, isEmpty);
      expect((await fileRow(h.db, a.id)).status, FileStatus.unconfirmed);
      expect((await fileRow(h.db, b.id)).status, FileStatus.ready);
    });

    test(
      'a manager cannot send another staff receipt in any country',
      () async {
        final f = await ready(owner: 'u2');
        await signInAs(h.db, id: 'u9', leads: ['c-other']);
        await up.flush();
        expect(h.requests, isEmpty);
        await signInAs(h.db, id: 'u9', leads: ['c1']);
        final r = await up.flush();
        expect(r.uploaded, 0);
        expect(h.requests, isEmpty);
        expect((await fileRow(h.db, f.id)).status, FileStatus.ready);
      },
    );

    test('a server refusal blocks the file and says why', () async {
      final f = await ready(owner: 'u9');
      await signInAs(h.db, id: 'u9', leads: ['c1']);
      presignAnswer = (r) => refusal(403, 'queue_owner_only', {
        'ownerName': 'Sami',
        'needsRole': 'Country Manager',
      });
      await up.flush();
      final row = await fileRow(h.db, f.id);
      expect(row.status, FileStatus.blocked);
      expect(row.lastError, 'queue_owner_only');
    });
  });

  test('no one signed in: nothing happens', () async {
    await ready();
    await h.db.clearSession();
    await up.flush();
    expect(h.requests, isEmpty);
  });

  test('attempts are counted', () async {
    final f = await ready();
    h.offline = true;
    await up.flush();
    await up.flush();
    expect((await fileRow(h.db, f.id)).attempts, 2);
  });

  test(
    'a file that is gone from the phone is refused for good, with a reason',
    () async {
      final f = await ready();
      fileOf(f).deleteSync();
      final r = await up.flush();
      expect(r.refused, 1);
      expect((await fileRow(h.db, f.id)).lastError, 'file_lost');
      expect(h.requests, isEmpty);
    },
  );

  test('keeps Value import used', () {
    expect(const Value(1).value, 1);
  });

  group('a 403 on one file', () {
    test(
      'does not stop the next ones, and is not asked again on the next flush',
      () async {
        final stuck = await ready(owner: 'u9', collection: uuid(1));
        await signInAs(h.db, id: 'u9', leads: ['c1']);
        final good = await ready(
          owner: 'u9',
          collection: uuid(2),
          country: 'c-other',
        );
        presignAnswer = (r) => body(r)['collectionId'] == uuid(1)
            ? refusal(403, 'queue_owner_only', {
                'ownerName': 'Sami',
                'needsRole': 'Country Manager',
              })
            : null;
        final first = await up.flush();
        expect(first.uploaded, 1);
        expect((await fileRow(h.db, good.id)).status, FileStatus.uploaded);
        expect((await fileRow(h.db, stuck.id)).status, FileStatus.blocked);
        expect(
          presigns.where((r) => body(r)['collectionId'] == uuid(1)),
          hasLength(1),
        );

        await up.flush();
        expect(
          presigns.where((r) => body(r)['collectionId'] == uuid(1)),
          hasLength(1),
        );
      },
    );

    test(
      'is asked again after unblock (sign-in, Send now) or a resend',
      () async {
        final stuck = await ready(owner: 'u9');
        await signInAs(h.db, id: 'u9', leads: ['c1']);
        var refuse = true;
        presignAnswer = (r) => refuse
            ? refusal(403, 'permission_denied', {
                'missingPermission': 'distributions',
              })
            : null;
        await up.flush();
        expect((await fileRow(h.db, stuck.id)).status, FileStatus.blocked);
        refuse = false;
        await up.unblock();
        expect((await fileRow(h.db, stuck.id)).status, FileStatus.ready);
        await up.flush();
        expect((await fileRow(h.db, stuck.id)).status, FileStatus.uploaded);
      },
    );

    test('a 401 still ends the round', () async {
      await ready(collection: uuid(1));
      await ready(collection: uuid(2), kind: 'thumbprint');
      presignAnswer = (r) => refusal(401, 'unauthenticated');
      await up.flush();
      expect(presigns, hasLength(1));
    });
  });

  group('unconfirmed rows wait for their own POST', () {
    test('a fresh row (inside the grace period) is not presigned', () async {
      final f = await ready(status: FileStatus.unconfirmed, old: false);
      await up.flush();
      expect(presigns, isEmpty);
      expect((await fileRow(h.db, f.id)).status, FileStatus.unconfirmed);
    });

    test('an old row whose collection is in flight is not presigned', () async {
      final shared = <String>{uuid(1)};
      final u = FileUploader(
        db: h.db,
        api: h.api,
        filesDir: () async => h.filesRoot,
        inFlight: shared,
      );
      final f = await ready(status: FileStatus.unconfirmed);
      await u.flush();
      expect(presigns, isEmpty);
      shared.clear();
      await u.flush();
      expect((await fileRow(h.db, f.id)).status, FileStatus.uploaded);
    });
  });
}
