import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart' show mapEquals;
import 'package:path/path.dart' as p;

import '../auth/session.dart';
import '../data/db.dart';
import '../handover/receipt.dart';
import '../security/wiper.dart' show Wiper, medicalNoticeKey;
import '../sync/queue_entry.dart';
import '../util/uuid.dart';
import 'checks.dart';
import 'form.dart';
import 'intake_files.dart';
import 'kit.dart';
import 'payload.dart';
import 'signers.dart';

/// Why a registration cannot be finished yet.
class DraftNotReady implements Exception {
  const DraftNotReady({
    this.problems = const [],
    this.consentMissing = false,
    this.unsigned = const {},
    this.textChanged = false,
  });

  /// Answers to correct.
  final List<IntakeProblem> problems;

  /// Somebody does not agree, a text is not acknowledged, or no consent was taken yet.
  final bool consentMissing;

  /// The keys of those whose signature or thumbprint is not there.
  final Set<String> unsigned;

  /// The consent was given on a wakalah text that was no longer in use: it is taken again on the new one, after
  /// [DraftStore.clearConsent].
  final bool textChanged;

  bool get _ready =>
      problems.isEmpty && !consentMissing && unsigned.isEmpty && !textChanged;

  @override
  String toString() => 'DraftNotReady';
}

/// The form is more than 72 hours old: no registration is started and no consent taken with it.
class IntakeKitTooOld implements Exception {
  const IntakeKitTooOld();
  @override
  String toString() => 'IntakeKitTooOld';
}

/// An unfinished registration in the list of its owner.
class DraftSummary {
  DraftSummary._(IntakeDraftRow r)
    : id = r.id,
      countryId = r.countryId,
      countryCode = r.countryCode,
      label = r.label,
      step = r.step,
      updatedAt = r.updatedAt;

  final String id;
  final String countryId;
  final String countryCode;

  /// The name of the head, or empty.
  final String label;
  final String step;

  /// The last change; the phone deletes it on `Wiper.intakeDeletedOn` of this.
  final DateTime updatedAt;

  /// The day the phone deletes it.
  DateTime get deletedOn => Wiper.intakeDeletedOn(updatedAt);

  /// From the tenth day after the last change on, the owner is reminded.
  bool expiring(DateTime now) => intakeExpiring(updatedAt, now);
}

/// Whether a registration last [changed] then has been on the phone for ten days or more, four before it is deleted.
bool intakeExpiring(DateTime changed, DateTime now) {
  final day = Wiper.intakeDeletedOn(changed);
  return !now.toLocal().isBefore(DateTime(day.year, day.month, day.day - 4));
}

/// An unfinished registration, opened by its owner.
class IntakeDraft {
  IntakeDraft._(this._row)
    : _answers = jsonDecode(_row.answersJson) as Map<String, dynamic>,
      _formSettings = jsonDecode(_row.formJson) as Map<String, dynamic>;

  final IntakeDraftRow _row;
  final Map<String, dynamic> _answers;
  final Map<String, dynamic> _formSettings;

  String get id => _row.id;
  String get countryId => _row.countryId;
  String get step => _row.step;
  late final IntakeForm form = IntakeForm.fromJson(_answers);
  List<IntakeFileRef> get files => IntakeFileRef.of(_answers);

  /// Of the form it was started with, which it keeps.
  int? get formVersion => _formSettings['version'] as int?;

  /// Those of [kit] when it is the same version: the server reads that version by the rules it has today, which the kit knows best.
  Map<String, dynamic> questions(IntakeKit kit) =>
      formVersion == kit.formVersion
      ? kit.questions
      : _formSettings['questions'] as Map<String, dynamic>;

  /// When the last consent was given, and the versions of the texts it was given on; null while there is none.
  DateTime? get signedAt => _row.signedAt;
  Map<String, String>? get consentVersions => _row.consentJson == null
      ? null
      : Map<String, String>.from(jsonDecode(_row.consentJson!) as Map);
}

/// The registrations made on this phone, until the server has them. Unfinished ones are here; [finish] puts one in the queue.
class DraftStore {
  DraftStore({
    required this.db,
    required this.kits,
    required this.files,
    DateTime Function()? clock,
    this.onFinished,
  }) : _clock = clock ?? DateTime.now;

  final AppDatabase db;
  final IntakeKitStore kits;
  final IntakeFileStore files;
  final DateTime Function() _clock;

  /// Told when a registration joined the queue: it is sent at once if the phone can.
  final void Function()? onFinished;

  static const firstStep = 'family_type';

  /// A new registration, with the questions of [kit]. Throws [IntakeKitTooOld].
  Future<String> create(Session s, IntakeKit kit) async {
    final now = _clock();
    if (!kits.usable(kit, now)) throw const IntakeKitTooOld();
    final id = uuidV4();
    await db
        .into(db.intakeDrafts)
        .insert(
          IntakeDraftsCompanion.insert(
            id: id,
            ownerUserId: s.userId,
            ownerName: s.name,
            countryId: kit.countryId,
            countryCode: kit.countryCode,
            formJson: jsonEncode(kit.form),
            answersJson: _answers(IntakeForm.initial(), const []),
            step: firstStep,
            label: '',
            createdAt: now,
            updatedAt: now,
          ),
        );
    return id;
  }

  /// The unfinished registration [id], or null: it is not of [userId], is finished or gone, or its country has no form on this phone
  /// (the person may not register there any more).
  Future<IntakeDraft?> open(String id, String userId) async {
    final row = await _unfinished(id);
    if (row == null || row.ownerUserId != userId) return null;
    if (await kits.current(row.countryId) == null) return null;
    return IntakeDraft._(row);
  }

  /// Saves the answers, and deletes the photos and signatures of whoever is no longer on the form. False: the registration was
  /// finished or deleted meanwhile, and nothing was saved.
  ///
  /// If the person may no longer write medical answers, those are taken off [form] too (see [IntakeKitStore.takeMedicalNotice]).
  Future<bool> save(String id, IntakeForm form, {required String step}) async {
    final left = await db.transaction(() async {
      final draft = await _unfinished(id);
      if (draft == null) return null;
      if (form.medical.isNotEmpty &&
          (await kits.current(draft.countryId))?.holdsMedical == false) {
        form.medical = {};
        await db
            .into(db.meta)
            .insertOnConflictUpdate(
              MetaCompanion.insert(key: medicalNoticeKey(id), value: '1'),
            );
      }
      final people = {for (final person in form.people) person.key};
      final refs = IntakeDraft._(draft).files;
      final answers = _answers(form, [
        for (final r in refs)
          if (people.contains(r.personKey)) r,
      ]);
      final head = form.adults.firstOrNull;
      final name = head?.nameAr.trim() ?? '';
      await _write(
        id,
        IntakeDraftsCompanion(
          answersJson: Value(answers),
          step: Value(step),
          label: Value(name.isEmpty ? head?.nameEn.trim() ?? '' : name),
          // The 14 days count from a change; looking at it is none.
          updatedAt: answers == draft.answersJson
              ? const Value.absent()
              : Value(_clock()),
        ),
      );
      return files.forget(refs.where((r) => !people.contains(r.personKey)));
    });
    if (left == null) return false;
    await files.erase(left);
    return true;
  }

  /// The unfinished registrations of [userId], the last changed first.
  Stream<List<DraftSummary>> mine(String userId) =>
      (db.select(db.intakeDrafts)
            ..where((t) => t.ownerUserId.equals(userId) & t.finishedAt.isNull())
            ..orderBy([
              (t) => OrderingTerm.desc(t.updatedAt),
              (t) => OrderingTerm.asc(t.id),
            ]))
          .watch()
          .map((rows) => [for (final r in rows) DraftSummary._(r)]);

  /// Somebody just gave their consent on the texts of [kit]. Throws [IntakeKitTooOld], and [DraftNotReady] when the others gave
  /// theirs on other texts (see [clearConsent]): one registration names one version of each.
  Future<void> consented(String id, IntakeKit kit) async {
    final now = _clock();
    if (!kits.usable(kit, now)) throw const IntakeKitTooOld();
    await db.transaction(() async {
      final row = await _unfinished(id);
      if (row == null) throw const IntakeDraftClosed();
      final before = IntakeDraft._(row).consentVersions;
      if (before != null && !mapEquals(before, kit.versions)) {
        throw const DraftNotReady(textChanged: true);
      }
      await _write(
        id,
        IntakeDraftsCompanion(
          signedAt: Value(now),
          consentJson: Value(jsonEncode(kit.versions)),
          updatedAt: Value(now),
        ),
      );
    });
  }

  /// Deletes the signatures and thumbprints of [signers], or everybody's together with the texts they were given on.
  Future<void> clearConsent(String id, {Set<String>? signers}) async {
    final left = await db.transaction(() async {
      final row = await _unfinished(id);
      if (row == null) return const <String>[];
      final draft = IntakeDraft._(row);
      bool cleared(IntakeFileRef r) =>
          r.isConsent && (signers == null || signers.contains(r.personKey));
      await _write(
        id,
        IntakeDraftsCompanion(
          answersJson: Value(
            _answers(draft.form, [
              for (final r in draft.files)
                if (!cleared(r)) r,
            ]),
          ),
          signedAt: signers == null ? const Value(null) : const Value.absent(),
          consentJson: signers == null
              ? const Value(null)
              : const Value.absent(),
          updatedAt: Value(_clock()),
        ),
      );
      return files.forget(draft.files.where(cleared));
    });
    await files.erase(left);
  }

  /// Puts the registration in the queue. [kit] is the newest one on the phone, of any age: it says whether the text that was signed
  /// was still in use. Throws [DraftNotReady]; a second call changes nothing.
  Future<void> finish(String id, IntakeKit kit) async {
    final left = await db.transaction(() async {
      final row = await _row(id);
      if (row == null) throw const IntakeDraftClosed();
      if (row.finishedAt != null) return null;
      if (kit.countryId != row.countryId) {
        throw ArgumentError('the form of another country');
      }
      final draft = IntakeDraft._(row);
      final form = draft.form;
      final files = placePhotos(form, draft.files, kit);
      final signedAt = draft.signedAt;
      final versions = draft.consentVersions;
      final context = IntakeContext(
        today: signedAt ?? _clock(),
        country: kit.countryCode,
        gazaArrival: kit.gazaArrival,
        phoneCode: kit.phoneCode,
        currency: kit.currency,
        includeMedical: kit.holdsMedical,
        questions: draft.questions(kit),
        versions: versions ?? kit.versions,
      );
      final signers = signersOf(form, context.today);
      final needed = evidenceNeeded(form, signers);
      // A signature given for other scopes, another end date or other people is none for these.
      final terms = wakalahTerms(form, signers);
      final has = {
        for (final r in files)
          if (r.terms == terms[r.personKey]) (r.personKey, r.kind),
      };
      final approvedAt = kit.wakalahApprovedAt;
      final blocked = DraftNotReady(
        problems: intakeProblems(form, context),
        consentMissing:
            signedAt == null || versions == null || !form.consentComplete,
        unsigned: {
          for (final (signer, kind) in needed)
            if (!has.contains((signer, kind))) signer,
        },
        textChanged:
            signedAt != null &&
            versions != null &&
            versions['wakalah'] != kit.versions['wakalah'] &&
            (approvedAt == null || !approvedAt.isAfter(signedAt)),
      );
      if (!blocked._ready) throw blocked;

      // A signature nobody needs any more (the consent became verbal) belongs to no wakalah: it is not sent.
      bool sent(IntakeFileRef r) =>
          !r.isConsent ||
          needed.contains((
            r.personKey,
            r.kind == 'consent_strokes' ? 'consent_signature' : r.kind,
          ));
      final kept = files.where(sent).toList();
      final stored = {
        for (final f in await (db.select(
          db.files,
        )..where((t) => t.collectionId.equals(id))).get())
          f.kind: f,
      };
      final now = _clock();
      await db
          .into(db.queueItems)
          .insert(
            QueueItemsCompanion.insert(
              ownerUserId: row.ownerUserId,
              createdAt: Value(now),
              payloadJson: jsonEncode({
                'type': 'intake',
                'countryId': row.countryId,
                'countryCode': row.countryCode,
                'ownerName': row.ownerName,
                'label': row.label,
                'intake': {
                  'id': id,
                  'signedAt': signedAt!.toUtc().toIso8601String(),
                  'formVersion': draft.formVersion,
                  'payload': intakePayload(form, context),
                  'files': [
                    for (final r in kept)
                      if (stored['$intakeFilePrefix${r.id}'] case final f?)
                        {
                          ...r.toDeclaration(),
                          'sha256': f.sha256,
                          'size': f.size,
                          'contentType': ReceiptFile.contentTypeOf(
                            f.kind,
                            path: f.path,
                          ),
                        },
                  ],
                },
              }),
            ),
          );
      await _write(
        id,
        IntakeDraftsCompanion(
          answersJson: Value(_answers(form, kept)),
          finishedAt: Value(now),
          updatedAt: Value(now),
        ),
      );
      return this.files.forget(files.where((r) => !sent(r)));
    });
    if (left == null) return;
    await files.erase(left);
    onFinished?.call();
  }

  /// Opens a registration the server refused, with every answer, file and consent it had. False: it is not refused (any more).
  Future<bool> reopen(String intakeId) => db.transaction(() async {
    final queued = [
      for (final r in await (db.select(
        db.queueItems,
      )..where((t) => t.status.equalsValue(QueueStatus.rejected))).get())
        if (QueueEntry.fromRow(r) case final e
            when e.isIntake && e.itemId == intakeId)
          e,
    ].firstOrNull;
    if (queued == null || await _row(intakeId) == null) return false;
    await (db.delete(db.queueItems)..where((t) => t.id.equals(queued.id))).go();
    await _write(
      intakeId,
      const IntakeDraftsCompanion(finishedAt: Value(null)),
    );
    return true;
  });

  /// Deletes an unfinished registration, because its owner said so. Throws when its files cannot be deleted; it then stays.
  Future<void> discard(String id) async {
    if (await _unfinished(id) == null) return;
    final dir = Directory(
      p.join((await files.filesDir()).path, 'receipts', id),
    );
    if (await dir.exists()) await dir.delete(recursive: true);
    await db.transaction(() async {
      await (db.delete(db.files)..where((t) => t.collectionId.equals(id))).go();
      await (db.delete(db.intakeDrafts)..where((t) => t.id.equals(id))).go();
      await (db.delete(
        db.meta,
      )..where((t) => t.key.equals(medicalNoticeKey(id)))).go();
    });
  }

  Future<IntakeDraftRow?> _row(String id) => (db.select(
    db.intakeDrafts,
  )..where((t) => t.id.equals(id))).getSingleOrNull();

  Future<IntakeDraftRow?> _unfinished(String id) async {
    final row = await _row(id);
    return row?.finishedAt == null ? row : null;
  }

  Future<void> _write(String id, IntakeDraftsCompanion values) =>
      (db.update(db.intakeDrafts)..where((t) => t.id.equals(id))).write(values);

  static String _answers(IntakeForm form, List<IntakeFileRef> files) =>
      jsonEncode({
        ...form.toJson(),
        'files': [for (final f in files) f.toJson()],
      });
}
