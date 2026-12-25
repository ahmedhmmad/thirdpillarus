import 'package:flutter/material.dart';

import '../../../handover/photo.dart';
import '../../../intake/flow.dart';
import '../../../intake/form.dart';
import '../../../intake/intake_files.dart';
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
}) async {
  final t = AppLocalizations.of(context);
  String? wrong;
  try {
    await flow.photo(person, kind, documentTypeId: documentTypeId);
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

/// The papers of each person: photos of those the family shows, and the reason for those it cannot show now.
class DocumentsStep extends StatelessWidget {
  const DocumentsStep(this.ask, {super.key});
  final Ask ask;

  String _type(String? id) {
    final Ask(:t, :flow, :context) = ask;
    final type = flow.kit.documentTypes.where((d) => d.id == id).firstOrNull;
    return type?.name.of(isArabic(context) ? 'ar' : 'en') ??
        t.field_intake_docOldType;
  }

  Future<String?> _which(
    BuildContext context, {
    Set<String> without = const {},
  }) => pickOne(
    context,
    title: ask.t.field_intake_docWhich,
    options: [
      for (final d in ask.flow.kit.documentTypes)
        if (!without.contains(d.id)) (d.id, _type(d.id)),
    ],
  );

  Future<void> _photo(BuildContext context, IntakePerson p) async {
    final type = await _which(context);
    if (type == null || !context.mounted) return;
    await takeIntakePhoto(
      context,
      ask.flow,
      p.key,
      'document',
      documentTypeId: type,
    );
  }

  Future<void> _missing(BuildContext context, IntakePerson p) async {
    final type = await _which(
      context,
      without: {
        for (final m in ask.flow.form.missing)
          if (m.personKey == p.key) m.documentTypeId,
      },
    );
    if (type == null || !context.mounted) return;
    final reason = await pickOne(
      context,
      title: ask.t.intake_docs_reason,
      options: missingReasons(ask.t),
    );
    if (reason == null) return;
    ask.flow.edit(
      (f) => f.missing.add(
        MissingDocument(personKey: p.key, documentTypeId: type, reason: reason),
      ),
    );
  }

  Future<void> _remove(BuildContext context, IntakeFileRef file) async {
    final t = ask.t;
    if (await askDelete(
      context,
      title: t.field_intake_docRemove(_type(file.documentTypeId)),
      body: t.field_intake_removePhotoBody,
      yes: t.intake_remove,
    )) {
      await ask.flow.removeFile(file.id);
    }
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final none = flow.kit.documentTypes.isEmpty;
    return PageCards([
      IntakeHint(t.field_intake_docsHelp),
      if (none) NoticeBanner(text: t.field_intake_docNoTypes),
      for (final p in form.people)
        IntakeCard(
          key: Key('documents-${p.key}'),
          title: personName(t, form, p),
          tile: true,
          children: [
            for (final f in flow.files)
              if (f.personKey == p.key && !f.isConsent)
                _Document(
                  title: _type(f.documentTypeId),
                  note: t.field_intake_docSaved,
                  preview: IntakePreview(
                    files: flow.services.intakeFiles,
                    id: f.id,
                  ),
                  remove: t.field_intake_docRemove(_type(f.documentTypeId)),
                  onRemove: () => _remove(context, f),
                ),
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
            if (!none) ...[
              IntakeSecondary(
                key: Key('photo-${p.key}'),
                label: t.field_intake_docAdd,
                icon: Icons.photo_camera_outlined,
                onPressed: () => _photo(context, p),
              ),
              IntakeAdd(
                key: Key('missing-${p.key}'),
                label: t.intake_docs_add,
                onPressed: () => _missing(context, p),
              ),
            ],
          ],
        ),
    ]);
  }
}

class _Document extends StatelessWidget {
  const _Document({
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
