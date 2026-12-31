import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import '../data/db.dart';
import '../handover/attachments.dart';
import '../handover/photo.dart';
import '../handover/receipt.dart' show intakeFilePrefix;
import '../util/uuid.dart';
import 'form.dart';
import 'kit.dart';
import 'signers.dart';

/// `MAX_INTAKE_FILES` of the shared code.
const maxIntakeFiles = 60;

/// The kinds of a registration's files (`INTAKE_FILE_KINDS`), with the ending of the file; the content type follows from it.
const _extensions = {
  'consent_signature': 'png',
  'consent_strokes': 'json',
  'consent_thumbprint': 'jpg',
  'document': 'jpg',
};

/// The registration is finished, sent or deleted, or the person is no longer on it: nothing can be added.
class IntakeDraftClosed implements Exception {
  const IntakeDraftClosed();
  @override
  String toString() => 'IntakeDraftClosed';
}

/// The registration has [maxIntakeFiles] files.
class IntakeFilesFull implements Exception {
  const IntakeFilesFull();
  @override
  String toString() => 'IntakeFilesFull';
}

/// One photo or signature of a registration. The draft keeps it beside the answers (`files`); the bytes, their hash and size are in
/// the `files` table under the same id.
class IntakeFileRef {
  const IntakeFileRef({
    required this.id,
    required this.personKey,
    required this.kind,
    this.documentTypeId,
    this.question,
    this.terms,
  });

  final String id;

  /// Whose document, or who signed.
  final String personKey;
  final String kind;

  /// Only for a `document`.
  final String? documentTypeId;

  /// Of a `document`: the question it answers. Null: taken before the documents were questions (see [placePhotos]). It stays on the
  /// phone: the server reads the answers.
  final String? question;

  /// Of a signature or thumbprint: what it was given for (`wakalahTerms`). It stays on the phone.
  final String? terms;

  /// Given for a wakalah, not a document of the person.
  bool get isConsent => kind != 'document';

  /// As the server is told about it.
  Map<String, Object?> toDeclaration() => {
    'id': id,
    'personKey': personKey,
    'kind': kind,
    'documentTypeId': ?documentTypeId,
  };

  Map<String, Object?> toJson() => {
    ...toDeclaration(),
    'question': ?question,
    'terms': ?terms,
  };

  /// Those in the saved [answers] of a draft.
  static List<IntakeFileRef> of(Map<String, dynamic> answers) => [
    for (final f in answers['files'] as List? ?? const [])
      IntakeFileRef(
        id: (f as Map)['id'] as String,
        personKey: f['personKey'] as String,
        kind: f['kind'] as String,
        documentTypeId: f['documentTypeId'] as String?,
        question: f['question'] as String?,
        terms: f['terms'] as String?,
      ),
  ];
}

/// Brings the answers about documents of [form] in line with its photos and the document types of [kit], and returns [files] with
/// each photo at its question. Photos and notes from before the documents were questions are placed by their type.
List<IntakeFileRef> placePhotos(
  IntakeForm form,
  List<IntakeFileRef> files,
  IntakeKit kit,
) {
  final placed = [
    for (final f in files)
      if (f.isConsent || f.question != null)
        f
      else
        IntakeFileRef(
          id: f.id,
          personKey: f.personKey,
          kind: f.kind,
          documentTypeId: f.documentTypeId,
          question: form.questionFor(
            f.personKey,
            kit.fieldsOf(f.documentTypeId),
          ),
        ),
  ];
  form
    ..notePhotos({
      for (final f in placed)
        if (f.question case final q?) (f.personKey, q),
    })
    ..placeMissing(kit.fieldsOf);
  return placed;
}

/// The photos and signatures of registrations, sealed under `receipts/<registration>/`. A file name holds only the file's id.
class IntakeFileStore {
  IntakeFileStore({
    required this.db,
    required this.filesDir,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final AppDatabase db;
  final Future<Directory> Function() filesDir;
  final DateTime Function() _clock;

  /// Goes up when a file was added or removed.
  final revision = ValueNotifier<int>(0);

  /// Keeps [bytes] for a person of the saved draft [intakeId]. A new signature or thumbprint takes the place of the person's last
  /// one; a new signature also of its strokes, so add the strokes after it.
  ///
  /// Throws [IntakeDraftClosed], [IntakeFilesFull] and [ReceiptPhotoTooLarge].
  Future<IntakeFileRef> add(
    String intakeId,
    String personKey,
    String kind,
    Uint8List bytes, {
    String? documentTypeId,
    String? question,
  }) async {
    final extension = _extensions[kind];
    if (extension == null ||
        (kind == 'document') != (documentTypeId != null) ||
        bytes.isEmpty) {
      throw ArgumentError('not a file of a registration');
    }
    if (bytes.length > maxReceiptFileBytes) throw const ReceiptPhotoTooLarge();
    final id = uuidV4();
    final path = p.posix.join(
      'receipts',
      intakeId,
      '$id.$extension$sealedSuffix',
    );
    final file = File(p.join((await filesDir()).path, path));
    final IntakeFileRef ref;
    try {
      await file.parent.create(recursive: true);
      await file.writeAsBytes(
        await sealAttachment(db, path, bytes),
        flush: true,
      );
      final replaced = <String>[];
      ref = await db.transaction(() async {
        final draft = await _unfinished(intakeId);
        final answers = draft == null
            ? const <String, dynamic>{}
            : jsonDecode(draft.answersJson) as Map<String, dynamic>;
        final people = {
          for (final list in ['adults', 'children'])
            for (final person in answers[list] as List? ?? const [])
              (person as Map)['key'],
        };
        if (draft == null || !people.contains(personKey)) {
          throw const IntakeDraftClosed();
        }
        final ref = IntakeFileRef(
          id: id,
          personKey: personKey,
          kind: kind,
          documentTypeId: documentTypeId,
          question: question,
          terms: kind == 'document' ? null : _terms(answers, personKey),
        );
        final refs = IntakeFileRef.of(answers);
        final old = [
          for (final r in refs)
            if (ref.isConsent &&
                r.personKey == personKey &&
                (r.kind == kind ||
                    kind == 'consent_signature' && r.kind == 'consent_strokes'))
              r,
        ];
        if (refs.length - old.length >= maxIntakeFiles) {
          throw const IntakeFilesFull();
        }
        await db
            .into(db.files)
            .insert(
              FilesCompanion.insert(
                collectionId: intakeId,
                kind: '$intakeFilePrefix${ref.id}',
                path: path,
                sha256: crypto.sha256.convert(bytes).toString(),
                size: bytes.length,
                status: FileStatus.pendingHandover,
                ownerUserId: Value(draft.ownerUserId),
                countryId: Value(draft.countryId),
              ),
            );
        await _save(draft, answers, [
          for (final r in refs)
            if (!old.contains(r)) r,
          ref,
        ]);
        replaced.addAll(await forget(old));
        return ref;
      });
      await erase(replaced);
    } on Object {
      await erase([path]);
      rethrow;
    }
    revision.value++;
    return ref;
  }

  /// What [signer] agrees to in the saved [answers].
  String? _terms(Map<String, dynamic> answers, String signer) {
    final form = IntakeForm.fromJson(answers);
    return wakalahTerms(form, signersOf(form, _clock()))[signer];
  }

  /// Takes a file off its unfinished registration. Nothing happens once that is finished: the server expects what it declared.
  Future<void> remove(String fileId) async {
    final paths = await db.transaction(() async {
      final row =
          await (db.select(db.files)
                ..where((t) => t.kind.equals('$intakeFilePrefix$fileId')))
              .getSingleOrNull();
      final draft = row == null ? null : await _unfinished(row.collectionId);
      if (draft == null) return const <String>[];
      final answers = jsonDecode(draft.answersJson) as Map<String, dynamic>;
      final refs = IntakeFileRef.of(answers);
      await _save(draft, answers, [
        for (final r in refs)
          if (r.id != fileId) r,
      ]);
      return forget(refs.where((r) => r.id == fileId));
    });
    await erase(paths);
    revision.value++;
  }

  /// The bytes of a file as they were captured, to show them again; null when it is gone or cannot be opened.
  Future<Uint8List?> read(String fileId) async {
    try {
      final row =
          await (db.select(db.files)
                ..where((t) => t.kind.equals('$intakeFilePrefix$fileId')))
              .getSingleOrNull();
      if (row == null) return null;
      final file = File(p.join((await filesDir()).path, row.path));
      return await openAttachment(db, row.path, await file.readAsBytes());
    } on Object {
      return null;
    }
  }

  Future<IntakeDraftRow?> _unfinished(String id) => (db.select(
    db.intakeDrafts,
  )..where((t) => t.id.equals(id) & t.finishedAt.isNull())).getSingleOrNull();

  Future<void> _save(
    IntakeDraftRow draft,
    Map<String, dynamic> answers,
    List<IntakeFileRef> refs,
  ) => (db.update(db.intakeDrafts)..where((t) => t.id.equals(draft.id))).write(
    IntakeDraftsCompanion(
      answersJson: Value(
        jsonEncode({
          ...answers,
          'files': [for (final r in refs) r.toJson()],
        }),
      ),
      updatedAt: Value(_clock()),
    ),
  );

  /// Deletes the rows of [refs], in the caller's transaction, and gives the paths for [erase] once that is saved.
  Future<List<String>> forget(Iterable<IntakeFileRef> refs) async {
    final kinds = [for (final r in refs) '$intakeFilePrefix${r.id}'];
    if (kinds.isEmpty) return const [];
    final rows = await (db.select(
      db.files,
    )..where((t) => t.kind.isIn(kinds))).get();
    await (db.delete(db.files)..where((t) => t.kind.isIn(kinds))).go();
    return [for (final r in rows) r.path];
  }

  Future<void> erase(List<String> paths) async {
    if (paths.isEmpty) return;
    final root = (await filesDir()).path;
    for (final path in paths) {
      try {
        final file = File(p.join(root, path));
        if (await file.exists()) await file.delete();
      } on FileSystemException {
        // Sealed, and in the folder that goes with the registration.
      }
    }
  }
}

/// The camera for a registration. Android may end the app while the camera is open, so whose photo it will be is written down first,
/// and [recover] gives the photo to exactly that draft, person and type.
class IntakeCamera {
  IntakeCamera({
    required this.db,
    required this.files,
    required this.camera,
    required this.resizer,
    this.cacheDir,
  });

  static const _mine = 'intake/';

  final AppDatabase db;
  final IntakeFileStore files;
  final PhotoCamera camera;
  final ImageResizer resizer;

  /// Where the camera app writes its picture in the clear. Null on a host test.
  final Future<Directory> Function()? cacheDir;

  /// Takes a photo and keeps it, also when the screen that asked is gone by then. Null: the person backed out. Throws what
  /// [IntakeFileStore.add], the camera and [ImageResizer.shrink] throw.
  Future<IntakeFileRef?> take(
    String intakeId,
    String personKey,
    String kind, {
    String? documentTypeId,
    String? question,
  }) async {
    await db
        .into(db.meta)
        .insertOnConflictUpdate(
          MetaCompanion.insert(
            key: pendingShotKey,
            value: [
              '$_mine$intakeId',
              personKey,
              kind,
              documentTypeId ?? '',
              question ?? '',
            ].join('/'),
          ),
        );
    final Uint8List? raw;
    try {
      raw = await camera.takePhoto();
    } finally {
      await _clearNote();
    }
    if (raw == null) return null;
    return files.add(
      intakeId,
      personKey,
      kind,
      await resizer.shrink(raw),
      documentTypeId: documentTypeId,
      question: question,
    );
  }

  /// Once at every start, before a screen can open the camera: keeps the photo a killed app was waiting for, and deletes what the
  /// camera left in the cache. While a handover waits for its photo nothing is touched: the receipt screen asks for that one.
  Future<void> recover() async {
    try {
      final note = (await (db.select(
        db.meta,
      )..where((t) => t.key.equals(pendingShotKey))).getSingleOrNull())?.value;
      if (note != null) {
        if (!note.startsWith(_mine)) return;
        final raw = await camera.recoverLostPhoto();
        await _clearNote();
        final parts = note.split('/');
        // An app from before the document questions wrote five parts.
        if (raw != null && (parts.length == 5 || parts.length == 6)) {
          final [_, intakeId, personKey, kind, type, ...rest] = parts;
          final question = rest.firstOrNull ?? '';
          try {
            await files.add(
              intakeId,
              personKey,
              kind,
              await resizer.shrink(raw),
              documentTypeId: type.isEmpty ? null : type,
              question: question.isEmpty ? null : question,
            );
          } on Object {
            // The draft or the person is gone, or it is no picture: it is taken again.
          }
        }
      }
      await _clearCache();
    } on Object {
      return; // must not keep the app from opening; the next start tries again
    }
  }

  Future<void> _clearNote() =>
      (db.delete(db.meta)..where((t) => t.key.equals(pendingShotKey))).go();

  Future<void> _clearCache() async {
    final dir = await cacheDir?.call();
    if (dir == null || !await dir.exists()) return;
    await for (final f in dir.list()) {
      if (f is! File ||
          !const {
            '.jpg',
            '.jpeg',
            '.png',
          }.contains(p.extension(f.path).toLowerCase())) {
        continue;
      }
      try {
        await f.delete();
      } on FileSystemException {
        continue;
      }
    }
  }
}
