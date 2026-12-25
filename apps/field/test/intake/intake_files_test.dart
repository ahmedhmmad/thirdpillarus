import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/attachments.dart';
import 'package:bms_field/handover/photo.dart';
import 'package:bms_field/intake/intake_files.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';

import '../support/intake_support.dart';
import '../support/queue_support.dart' hide json;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late IntakeFileStore files;
  late String draft;

  setUp(() async {
    h = ScanHarness(now: DateTime.utc(2026, 12, 20, 9));
    files = h.services.intakeFiles;
    await signInToRegister(h.db);
    await putKit(h.db);
    draft = await putDraft(h.db, n: 1);
  });
  tearDown(() => h.close());

  Future<IntakeFileRef> card(Uint8List bytes, {String? id}) => files.add(
    id ?? draft,
    'a1',
    'document',
    bytes,
    documentTypeId: uuid(900),
  );
  Future<List<IntakeFileRef>> refs([String? id]) async => IntakeFileRef.of(
    jsonDecode(
      (await (h.db.select(
        h.db.intakeDrafts,
      )..where((t) => t.id.equals(id ?? draft))).getSingle()).answersJson,
    ) as Map<String, dynamic>,
  );
  List<File> onDisk() => [
    for (final f in h.filesRoot.listSync(recursive: true))
      if (f is File) f,
  ];

  test(
    'bytes on disk are sealed; no file name holds a name or person key',
    () async {
      final bytes = bytesOf('a clear picture of an ID card');
      final ref = await card(bytes);
      final row = await h.db.select(h.db.files).getSingle();
      expect(row.path, 'receipts/$draft/${ref.id}.jpg.sealed');
      expect((row.collectionId, row.kind), (draft, 'intake:${ref.id}'));
      expect(
        (row.countryId, row.ownerUserId, row.distributionId),
        (gaza, 'u1', ''),
      );
      expect(row.size, bytes.length);

      final stored = onDisk().single;
      expect(
        stored.uri.pathSegments.skip(
          h.filesRoot.uri.pathSegments.where((s) => s.isNotEmpty).length,
        ),
        ['receipts', draft, '${ref.id}.jpg.sealed'],
      );
      final sealed = stored.readAsBytesSync();
      expect(latin1.decode(sealed), isNot(contains('clear picture')));
      expect(await openReceiptFile(h.db, row.kind, row.path, sealed), bytes);
    },
  );

  test('two photos of one type stay; a new signature replaces the old one and its strokes', () async {
    await card(fileBytes(1));
    await card(fileBytes(2));
    await files.add(draft, 'a1', 'consent_signature', fileBytes(3));
    await files.add(draft, 'a1', 'consent_strokes', fileBytes(4));
    expect(onDisk(), hasLength(4));
    await files.add(draft, 'a1', 'consent_signature', fileBytes(5));
    expect(
      [for (final r in await refs()) r.kind],
      ['document', 'document', 'consent_signature'],
    );
    expect(onDisk(), hasLength(3));
    expect(await h.db.select(h.db.files).get(), hasLength(3));
  });

  test(
    'a removed photo is gone; one of a finished registration stays',
    () async {
      final ref = await card(fileBytes(1));
      await files.remove(ref.id);
      await files.remove(ref.id);
      expect(await refs(), isEmpty);
      expect(onDisk(), isEmpty);
      expect(await h.db.select(h.db.files).get(), isEmpty);

      final sent = await card(fileBytes(1));
      await h.db.customStatement('UPDATE intake_drafts SET finished_at = 1');
      await files.remove(sent.id);
      expect(onDisk(), hasLength(1));
      await expectLater(card(fileBytes(2)), throwsA(isA<IntakeDraftClosed>()));
      expect(
        onDisk(),
        hasLength(1),
        reason: 'nothing is left of a refused one',
      );
    },
  );

  test('nothing is kept for somebody who is not on the form, too large, or over the limit', () async {
    await expectLater(
      files.add(draft, 'a9', 'consent_thumbprint', fileBytes(1)),
      throwsA(isA<IntakeDraftClosed>()),
    );
    await expectLater(
      card(fileBytes(1), id: uuid(5)),
      throwsA(isA<IntakeDraftClosed>()),
    );
    await expectLater(
      card(Uint8List(maxReceiptFileBytes + 1)),
      throwsA(isA<ReceiptPhotoTooLarge>()),
    );
    await expectLater(
      files.add(draft, 'a1', 'document', fileBytes(1)),
      throwsArgumentError,
    );
    expect(onDisk(), isEmpty);
    for (var i = 0; i < maxIntakeFiles; i++) {
      await card(fileBytes(i));
    }
    await expectLater(card(fileBytes(1)), throwsA(isA<IntakeFilesFull>()));
    expect(onDisk(), hasLength(maxIntakeFiles));
  });

  group('the camera', () {
    late Directory cache;
    late IntakeCamera camera;

    setUp(() {
      cache = Directory.systemTemp.createTempSync('bms_cache_');
      addTearDown(() => cache.deleteSync(recursive: true));
      camera = IntakeCamera(
        db: h.db,
        files: files,
        camera: h.photoCamera,
        resizer: h.resizer,
        cacheDir: () async => cache,
      );
    });
    Future<String?> note() async => (await (h.db.select(
      h.db.meta,
    )..where((t) => t.key.equals(pendingShotKey))).getSingleOrNull())?.value;
    Future<void> leave(String value) => h.db
        .into(h.db.meta)
        .insertOnConflictUpdate(
          MetaCompanion.insert(key: pendingShotKey, value: value),
        );
    File leftover(String name) =>
        File('${cache.path}/$name')..writeAsBytesSync([1]);

    test('a photo goes to the person and type it was opened for', () async {
      h.photoCamera.next = fileBytes(1);
      final ref = await camera.take(
        draft,
        'a1',
        'document',
        documentTypeId: uuid(900),
      );
      final kept = (await refs()).single;
      expect(
        (kept.id, kept.personKey, kept.kind, kept.documentTypeId),
        (ref!.id, 'a1', 'document', uuid(900)),
      );
      expect(await note(), isNull);

      h.photoCamera.next = null;
      expect(await camera.take(draft, 'a1', 'consent_thumbprint'), isNull);
      expect(await note(), isNull);
      h.photoCamera.failure = StateError('no camera');
      await expectLater(
        camera.take(draft, 'a1', 'consent_thumbprint'),
        throwsStateError,
      );
      expect(await note(), isNull);
      expect(await refs(), hasLength(1));
    });

    test('a photo is attached only to the draft, person and type stored before the camera opened', () async {
      final other = await putDraft(h.db, n: 2);
      // The app is ended while the camera is open: only the note is left.
      await leave('intake/$draft/a1/document/${uuid(900)}');
      h.photoCamera.lost = fileBytes(1);
      await camera.recover();
      final kept = (await refs()).single;
      expect(
        (kept.personKey, kept.kind, kept.documentTypeId),
        ('a1', 'document', uuid(900)),
      );
      expect(await refs(other), isEmpty);
      expect(await note(), isNull);

      // The draft, or the person, is gone meanwhile: the photo goes nowhere.
      for (final gone in [
        'intake/${uuid(8)}/a1/consent_thumbprint/',
        'intake/$draft/a7/consent_thumbprint/',
      ]) {
        await leave(gone);
        h.photoCamera.lost = fileBytes(2);
        await camera.recover();
        expect(await note(), isNull);
      }
      expect(onDisk(), hasLength(1));
      expect(await h.db.select(h.db.files).get(), hasLength(1));
    });

    test('after a kill the picture left in the cache is deleted', () async {
      final picture = leftover('1a2b.jpg');
      final data = leftover('something.db');
      await camera.recover();
      expect((picture.existsSync(), data.existsSync()), (false, true));

      final lost = leftover('3c4d.JPG');
      await leave('intake/$draft/a1/consent_thumbprint/');
      await camera.recover();
      expect(lost.existsSync(), isFalse);
      expect(await note(), isNull);
      expect(await refs(), isEmpty);
    });

    test('the photo of a handover is left for the receipt screen', () async {
      final picture = leftover('1a2b.jpg');
      await leave('u1/c1/$dId/r1/p1/thumbprint');
      h.photoCamera.lost = fileBytes(1);
      await camera.recover();
      expect(picture.existsSync(), isTrue);
      expect(h.photoCamera.lost, isNotNull);
      expect(await note(), 'u1/c1/$dId/r1/p1/thumbprint');
    });

    test('nothing that goes wrong keeps the app from opening', () async {
      h.resizer.failure = const FormatException('not a picture');
      await leave('intake/$draft/a1/consent_thumbprint/');
      h.photoCamera.lost = fileBytes(1);
      await camera.recover();
      expect(await refs(), isEmpty);
      await IntakeCamera(
        db: h.db,
        files: files,
        camera: h.photoCamera,
        resizer: h.resizer,
        cacheDir: () async => throw const FileSystemException('no'),
      ).recover();
    });

    test('the app recovers once per start', () async {
      await leave('intake/$draft/a1/consent_thumbprint/');
      h.photoCamera.lost = fileBytes(1);
      await h.services.recoverPhoto();
      expect(await refs(), hasLength(1));
      await leave('intake/$draft/a1/document/${uuid(900)}');
      await h.services.recoverPhoto();
      expect(await note(), isNotNull, reason: 'the camera is open now');
    });
  });
}
