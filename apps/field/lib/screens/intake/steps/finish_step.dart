import 'dart:async';

import 'package:flutter/material.dart';

import '../../../data/db.dart';
import '../../../intake/flow.dart';
import '../../../l10n/app_localizations.dart';
import '../../../sync/queue_entry.dart';
import '../../../theme.dart';
import '../../../widgets/latin_digits.dart';
import '../../../widgets/marks.dart';
import '../../../widgets/notice_banner.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// What will be sent, and everything that is still missing with the way to it.
class FinishStep extends StatelessWidget {
  const FinishStep(this.ask, {super.key});
  final Ask ask;

  String _text(IntakeGap gap) {
    final Ask(:t, :flow) = ask;
    final name = gap.person == null
        ? ''
        : nameInText(t, flow.form, gap.person!);
    return switch (gap.kind) {
      IntakeGapKind.notRead => t.field_intake_missingRead,
      IntakeGapKind.notAgreed => t.field_intake_missingAgree(name),
      IntakeGapKind.notSigned => t.field_intake_missingEvidence(name),
      null => problemText(t, gap.problem!.key),
    };
  }

  /// Where a gap is: whose page, or which group of questions.
  String _place(IntakeGap gap) {
    final Ask(:t, :flow) = ask;
    // The text of a consent that is missing already names its person.
    final person = gap.kind != null
        ? null
        : flow.personOf(gap.page.split(':').elementAtOrNull(1));
    return person == null
        ? stepTitle(t, IntakeStep.of(gap.page), flow.form.familyType)
        : personName(t, flow.form, person);
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    // One line per page and text, however many answers it is about.
    final gaps = {for (final g in flow.gaps) (_place(g), _text(g), g.page): g};
    return PageCards([
      IntakeCard(
        title: t.field_intake_summary,
        children: [
          for (final line in [
            personName(t, form, form.adults.first),
            wordOf(familyTypes(t), form.familyType),
            t.field_intake_people(form.people.length),
            t.field_intake_documentPhotos(
              flow.files.where((f) => !f.isConsent).length,
            ),
            t.field_intake_missingDocuments(form.missing.length),
          ])
            if (line.isNotEmpty)
              Text(
                line,
                style: const TextStyle(fontSize: 16, color: AppColors.ink),
              ),
        ],
      ),
      if (gaps.isEmpty)
        NoticeBanner(
          key: const Key('all-done'),
          tone: NoticeTone.info,
          text: t.field_intake_allDone,
        )
      else
        IntakeCard(
          key: const Key('gaps'),
          title: t.field_intake_missingTitle,
          children: [
            for (final MapEntry(key: (place, text, page), value: _)
                in gaps.entries)
              _GapRow(
                key: Key('gap-$page'),
                place: place,
                text: text,
                open: t.field_intake_open,
                onTap: () => flow.go(page, explain: true),
              ),
          ],
        ),
    ]);
  }
}

class _GapRow extends StatelessWidget {
  const _GapRow({
    super.key,
    required this.place,
    required this.text,
    required this.open,
    required this.onTap,
  });
  final String place;
  final String text;
  final String open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    place,
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      color: AppColors.ink,
                    ),
                  ),
                  if (text != place)
                    Text(
                      text,
                      style: const TextStyle(
                        fontSize: 15,
                        color: AppColors.dangerFg,
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Text(
              open,
              style: const TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w700,
                color: AppColors.navy,
                decoration: TextDecoration.underline,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

/// The registration is finished: saved, sent, or refused, as it stands in the queue right now.
class FinishedView extends StatefulWidget {
  const FinishedView({super.key, required this.flow, required this.onFix});
  final IntakeFlow flow;

  /// Opens it again after a refusal.
  final Future<void> Function(QueueEntry refused) onFix;

  @override
  State<FinishedView> createState() => _FinishedViewState();
}

class _FinishedViewState extends State<FinishedView> {
  QueueEntry? _entry;
  late final StreamSubscription<List<QueueRow>> _rows;

  @override
  void initState() {
    super.initState();
    final db = widget.flow.services.db;
    _rows = db.select(db.queueItems).watch().listen((rows) {
      final entry = rows
          .map(QueueEntry.fromRow)
          .where((e) => e.isIntake && e.itemId == widget.flow.id)
          .firstOrNull;
      if (mounted) setState(() => _entry = entry);
    });
  }

  @override
  void dispose() {
    unawaited(_rows.cancel());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final entry = _entry;
    if (entry?.status == QueueStatus.rejected) {
      return PageCards([
        NoticeBanner(
          key: const Key('finish-refused'),
          tone: NoticeTone.danger,
          text: intakeRefusalText(t, entry!),
        ),
        IntakePrimary(
          key: const Key('finish-fix'),
          label: t.field_intake_fix,
          onPressed: () => widget.onFix(entry),
        ),
      ]);
    }
    if (entry?.status == QueueStatus.lost) {
      return NoticeBanner(
        text: t.field_intake_lost(
          isolatedDate((entry!.signedAt ?? '').split('T').first),
        ),
      );
    }
    final sent = entry?.status == QueueStatus.sent;
    return PageCards([
      Semantics(
        liveRegion: true,
        child: Container(
          key: Key(sent ? 'finish-sent' : 'finish-saved'),
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: AppColors.successStrongBg,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(
            children: [
              const TickMark(
                color: AppColors.successStrongFg,
                size: 48,
                stroke: 3,
              ),
              const SizedBox(height: 10),
              Text(
                sent ? t.field_intake_sent : t.field_intake_waiting,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w700,
                  color: AppColors.successStrongFg,
                ),
              ),
            ],
          ),
        ),
      ),
      if (entry != null && entry.flags.contains('medical_not_saved'))
        NoticeBanner(text: t.field_intake_medicalNotSaved),
    ]);
  }
}
