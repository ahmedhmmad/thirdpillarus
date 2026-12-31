import 'package:flutter/material.dart';

import '../../../handover/photo.dart';
import '../../../intake/flow.dart';
import '../../../intake/form.dart';
import '../../../intake/intake_files.dart';
import '../../../intake/questions.dart';
import '../../../l10n/app_localizations.dart';
import '../../../theme.dart';
import '../../../widgets/notice_banner.dart';
import '../../../widgets/notice_dialog.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// Opens the camera for [person] and says so when no photo came of it.
Future<void> takeIntakePhoto(
  BuildContext context,
  IntakeFlow flow,
  String person,
  String kind, {
  String? documentTypeId,
  String? question,
}) async {
  final t = AppLocalizations.of(context);
  String? wrong;
  try {
    await flow.photo(
      person,
      kind,
      documentTypeId: documentTypeId,
      question: question,
    );
  } on ReceiptPhotoTooLarge {
    wrong = t.field_intake_photoTooLarge;
  } on IntakeFilesFull {
    wrong = t.field_intake_filesFull(maxIntakeFiles);
  } on IntakeDraftClosed {
    wrong = t.field_intake_gone;
  } on Object {
    wrong = t.field_intake_photoFailed;
  }
  if (wrong != null && context.mounted) await showNotice(context, wrong);
}

/// The papers of each person, question by question: a photo, or why there is none now.
class DocumentsStep extends StatelessWidget {
  const DocumentsStep(this.ask, {super.key});
  final Ask ask;

  /// These may be several papers or pictures.
  static const _several = {'damagePhotos', 'otherDocuments'};

  String _type(String? id) {
    final Ask(:t, :flow, :context) = ask;
    final type = flow.kit.documentTypes.where((d) => d.id == id).firstOrNull;
    return type?.name.of(isArabic(context) ? 'ar' : 'en') ??
        t.field_intake_docOldType;
  }

  Future<void> _notNow(
    BuildContext context,
    IntakePerson p,
    IntakeQuestion q,
  ) async {
    final reason = await pickOne(
      context,
      title: ask.t.intake_docs_reason,
      options: [
        for (final r in missingReasons(ask.t))
          if (r.$1 != 'never_had' || q.neverHad) r,
      ],
    );
    if (reason == null) return;
    ask.flow.edit(
      (_) => p.docs[q.id] = IntakeDoc(state: 'missing', reason: reason),
    );
  }

  Future<void> _remove(
    BuildContext context,
    IntakeFileRef file,
    String name,
  ) async {
    final t = ask.t;
    if (await askDelete(
      context,
      title: t.field_intake_docRemove(name),
      body: t.field_intake_removePhotoBody,
      yes: t.intake_remove,
    )) {
      await ask.flow.removeFile(file.id);
    }
  }

  Widget _photo(BuildContext context, IntakeFileRef f, String name) =>
      _Document(
        key: Key('document-${f.id}'),
        title: ask.t.field_intake_docSaved,
        note: _type(f.documentTypeId),
        preview: IntakePreview(files: ask.flow.services.intakeFiles, id: f.id),
        remove: ask.t.field_intake_docRemove(name),
        onRemove: () => _remove(context, f, name),
      );

  Widget _question(
    BuildContext context,
    IntakePerson p,
    IntakeQuestion q,
    Facts facts,
  ) {
    final Ask(:t, :flow) = ask;
    final label = q.label.of(isArabic(context) ? 'ar' : 'en');
    final answer = p.docs[q.id];
    final photos = [
      for (final f in flow.files)
        if (f.personKey == p.key && f.question == q.id) f,
    ];
    final type = flow.kit.typeFor(q);
    final missing = photos.isEmpty && answer?.state == 'missing';
    return ask.group('documents.${p.key}.${q.id}', label, [
      for (final f in photos) _photo(context, f, label),
      if (missing)
        _Document(
          title: t.field_intake_docNotNow,
          note: t.field_intake_docMissing(
            wordOf(missingReasons(t), answer!.reason),
          ),
          remove: '${t.intake_remove}: $label',
          onRemove: () => flow.edit((_) => p.docs.remove(q.id)),
        )
      else ...[
        if (type == null)
          IntakeHint(t.field_intake_docNoType)
        else if (photos.isEmpty || _several.contains(q.id))
          IntakeSecondary(
            key: Key('photo-${p.key}-${q.id}'),
            label: photos.isEmpty
                ? t.field_intake_docTake
                : t.field_intake_docTakeMore,
            icon: Icons.photo_camera_outlined,
            onPressed: () => takeIntakePhoto(
              context,
              flow,
              p.key,
              'document',
              documentTypeId: type.id,
              question: q.id,
            ),
          ),
        if (photos.isEmpty)
          IntakeAdd(
            key: Key('missing-${p.key}-${q.id}'),
            label: t.field_intake_docNotNow,
            onPressed: () => _notNow(context, p, q),
          ),
      ],
    ], required: q.isNeeded(facts));
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final facts = flow.facts;
    List<Widget> person(int i, IntakePerson p) {
      final asked = [
        if (i == 0)
          for (final q in askedNow('family', facts.family))
            if (q.isFile) (q, facts.family),
        for (final q in askedNow('person', facts.person(p.key)))
          if (q.isFile) (q, facts.person(p.key)),
      ];
      final shown = {for (final (q, _) in asked) q.id};
      return [
        for (final (q, on) in asked) _question(context, p, q, on),
        // Photos and notes that no question here asks for are sent too, so they are shown.
        for (final f in flow.files)
          if (f.personKey == p.key &&
              !f.isConsent &&
              !shown.contains(f.question))
            _photo(context, f, _type(f.documentTypeId)),
        for (final m in form.missing)
          if (m.personKey == p.key)
            _Document(
              title: _type(m.documentTypeId),
              note: t.field_intake_docMissing(
                wordOf(missingReasons(t), m.reason),
              ),
              remove: '${t.intake_remove}: ${_type(m.documentTypeId)}',
              onRemove: () => flow.edit((f) => f.missing.remove(m)),
            ),
      ];
    }

    return PageCards([
      IntakeHint(t.field_intake_docsHelp),
      if (flow.kit.documentTypes.isEmpty)
        NoticeBanner(text: t.field_intake_docNoTypes),
      for (final (i, p) in form.people.indexed)
        IntakeCard(
          key: Key('documents-${p.key}'),
          title: personName(t, form, p),
          tile: true,
          children: person(i, p),
        ),
    ]);
  }
}

class _Document extends StatelessWidget {
  const _Document({
    super.key,
    required this.title,
    required this.note,
    required this.remove,
    required this.onRemove,
    this.preview,
  });
  final String title;
  final String note;

  /// For the screen reader: which one the button takes away.
  final String remove;
  final VoidCallback onRemove;
  final Widget? preview;

  @override
  Widget build(BuildContext context) => IntakeCard(
    children: [
      Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                    color: AppColors.ink,
                  ),
                ),
                IntakeHint(note),
              ],
            ),
          ),
          Semantics(
            label: remove,
            button: true,
            excludeSemantics: true,
            onTap: onRemove,
            child: TextButton(
              onPressed: onRemove,
              style: TextButton.styleFrom(
                minimumSize: const Size(48, 48),
                foregroundColor: AppColors.dangerFg,
              ),
              child: Text(
                AppLocalizations.of(context).intake_remove,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ],
      ),
      ?preview,
    ],
  );
}
