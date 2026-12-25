import 'dart:convert';

import 'package:drift/drift.dart' show OrderingTerm;
import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../app.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../format.dart';
import '../handover/receipt.dart';
import '../intake/draft_store.dart';
import '../intake/form.dart';
import '../l10n/app_localizations.dart';
import '../security/wiper.dart';
import '../sync/queue_entry.dart';
import '../theme.dart';
import '../widgets/latin_digits.dart';
import '../widgets/mode_banner.dart';
import '../widgets/notice_dialog.dart';
import 'intake/intake_flow.dart';
import 'intake/words.dart';

/// What is saved on this phone and where it stands (mockup gap: the mockups have no queue screen, so it is built from the
/// app's own parts: navy bar, cream page, white cards with status pills in the tone colours, the mode strip). Waiting,
/// rejected and sent items, each with its state in words; a rejected one says why and can be sent again. When someone
/// else's records wait, it says whose, and who may send them (call 10).
///
/// A registration of a family shows its label to the person who made it only. That person can open and correct a refused one.
class QueueScreen extends StatefulWidget {
  const QueueScreen({super.key, required this.session, required this.services});

  final Session session;
  final AppServices services;

  @override
  State<QueueScreen> createState() => _QueueScreenState();
}

class _Row {
  const _Row(this.entry, this.family, this.changed);
  final QueueEntry entry;
  final String? family;

  /// The last change of a registration: the phone deletes it 14 days later.
  final DateTime changed;
}

class _QueueScreenState extends State<QueueScreen> {
  List<_Row> _rows = const [];

  /// Handovers without an answer, with the family's name.
  List<(AttemptRow, String?)> _open = const [];
  int _filesWaiting = 0;
  List<StoredFile> _filesRefused = const [];

  /// The registrations this person has not finished. They are not in the queue, so it must not say that all was sent.
  int _unfinished = 0;

  /// Checks of the program, the date or the eligibility of one assistance record.
  static const _assistanceChecks = {
    'future_date',
    'no_wakalah',
    'not_eligible',
    'not_enrolled',
    'person_household',
    'program_country',
    'proof_document',
    'wakalah_scope',
  };
  bool _loaded = false;
  bool _sending = false;

  AppServices get _s => widget.services;
  Session get _me => widget.session;

  @override
  void initState() {
    super.initState();
    _s.queue.revision.addListener(_load);
    _s.uploader.revision.addListener(_load);
    _load();
  }

  @override
  void dispose() {
    _s.queue.revision.removeListener(_load);
    _s.uploader.revision.removeListener(_load);
    super.dispose();
  }

  Future<void> _load() async {
    final rows = await (_s.db.select(
      _s.db.queueItems,
    )..orderBy([(t) => OrderingTerm.asc(t.id)])).get();
    Future<String?> familyOf(String? id) async {
      if (id == null) return null;
      final rec = await (_s.db.select(
        _s.db.recipients,
      )..where((t) => t.id.equals(id))).getSingleOrNull();
      return rec == null ? null : _familyOf(rec.dataJson);
    }

    final drafts = {
      for (final d in await _s.db.select(_s.db.intakeDrafts).get()) d.id: d,
    };
    final out = <_Row>[];
    for (final r in rows) {
      final e = QueueEntry.fromRow(r);
      final draft = drafts[e.itemId]?.updatedAt;
      out.add(
        _Row(
          e,
          await familyOf(e.recipientId),
          draft != null && draft.isAfter(r.createdAt) ? draft : r.createdAt,
        ),
      );
    }
    final open = [
      for (final a
          in await (_s.db.select(_s.db.attempts)
                ..where((t) => t.answered.equals(false))
                ..orderBy([(t) => OrderingTerm.asc(t.createdAt)]))
              .get())
        (a, await familyOf(a.recipientId)),
    ];
    final files = [
      for (final f in await _s.db.select(_s.db.files).get())
        // Those of an unfinished registration are part of it.
        if (drafts[f.collectionId] case final d
            when d == null || d.finishedAt != null)
          f,
    ];
    if (!mounted) return;
    setState(() {
      _rows = out;
      _unfinished = drafts.values
          .where((d) => d.finishedAt == null && d.ownerUserId == _me.userId)
          .length;
      _open = open;
      _filesWaiting = files
          .where(
            (f) =>
                f.status == FileStatus.ready ||
                f.status == FileStatus.pendingHandover ||
                f.status == FileStatus.unconfirmed,
          )
          .length;
      _filesRefused = files
          .where(
            (f) =>
                f.status == FileStatus.rejected ||
                f.status == FileStatus.blocked,
          )
          .toList();
      _loaded = true;
    });
  }

  static String? _familyOf(String dataJson) {
    try {
      final d = jsonDecode(dataJson);
      return d is Map ? d['displayName'] as String? : null;
    } on FormatException {
      return null;
    }
  }

  Future<void> _sendNow() async {
    setState(() => _sending = true);
    // A person pressing Send now may have changed the answer (a permission given): blocked files are asked about again.
    await _s.flushQueue(retryBlocked: true);
    if (mounted) setState(() => _sending = false);
    await _load();
  }

  Future<void> _resend(QueueEntry e) async {
    await _s.queue.resend(e.id);
    await _sendNow();
  }

  /// Opens a refused registration where the refusal says, and takes it out of the queue. One this phone has no form for stays
  /// in the queue: opened, it could not be finished.
  Future<void> _fix(_Row r) async {
    if (_sending) return;
    final t = AppLocalizations.of(context);
    final e = r.entry;
    setState(() => _sending = true);
    var opened = false;
    try {
      if (await _s.intakeKits.current(e.countryId ?? '') == null) {
        if (!mounted) return;
        await showNotice(
          context,
          t.field_intake_cannotOpen(
            e.countryCode ?? '',
            isolatedDate(intakeDate(Wiper.intakeDeletedOn(r.changed))),
          ),
        );
        return;
      }
      opened = await _s.intakeDrafts.reopen(e.itemId!);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
    _s.queue.revision.value++;
    if (!mounted) return;
    if (!opened) return showNotice(context, t.field_intake_gone);
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => IntakeFlowScreen(
          services: _s,
          session: _me,
          draftId: e.itemId!,
          refusal: IntakeRefusal(e.error, e.params, intakeRefusalText(t, e)),
        ),
      ),
    );
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final entries = [for (final r in _rows) r.entry];
    final waiting = _rows
        .where((r) => r.entry.status == QueueStatus.waiting)
        .toList();
    final rejected = _rows
        .where((r) => r.entry.status == QueueStatus.rejected)
        .toList();
    final sent = _rows
        .where((r) => r.entry.status == QueueStatus.sent)
        .toList();
    final lost = _rows
        .where((r) => r.entry.status == QueueStatus.lost)
        .toList();

    // Call 10: other users' waiting records this user may not send, grouped by owner.
    final held = <String, List<QueueEntry>>{};
    for (final r in waiting) {
      if (!r.entry.mayBeSentBy(_me)) {
        held.putIfAbsent(r.entry.ownerUserId, () => []).add(r.entry);
      }
    }
    final last = _s.queue.lastResult;

    return Scaffold(
      backgroundColor: AppColors.page,
      appBar: AppBar(
        backgroundColor: AppColors.navy,
        foregroundColor: AppColors.cream,
        title: Text(
          t.field_queue_title,
          style: theme.textTheme.headlineMedium?.copyWith(
            color: AppColors.cream,
          ),
        ),
        actions: [
          TextButton(
            key: const Key('send-now'),
            onPressed: _sending ? null : _sendNow,
            style: TextButton.styleFrom(
              foregroundColor: AppColors.cream,
              disabledForegroundColor: AppColors.gold,
            ),
            child: Text(
              _sending ? t.field_queue_sending : t.field_queue_sendNow,
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            ModeBanner(connection: _s.connection),
            Expanded(
              child: !_loaded
                  ? Center(child: Text(t.common_loading))
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Text(
                          t.field_queue_intro,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: AppColors.slate,
                          ),
                        ),
                        const SizedBox(height: 12),
                        for (final g in held.values) ...[
                          _Notice(
                            key: Key('owner-notice-${g.first.ownerUserId}'),
                            text: _ownerSentence(t, g),
                            tone: _Tone.warn,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (last?.networkError == true) ...[
                          _Notice(
                            key: const Key('offline-note'),
                            text: t.field_queue_offlineNote,
                            tone: _Tone.warn,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (last?.error != null) ...[
                          _Notice(
                            key: const Key('batch-refused'),
                            text: t.field_queue_batchRefused(
                              _reason(t, last!.error!.code, last.error!.params),
                            ),
                            tone: _Tone.danger,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (_filesWaiting > 0) ...[
                          _Notice(
                            key: const Key('files-waiting'),
                            text: t.field_queue_filesWaiting(_filesWaiting),
                            tone: _Tone.info,
                          ),
                          const SizedBox(height: 8),
                        ],
                        for (final MapEntry(key: reason, value: n)
                            in _refusedByReason(t).entries) ...[
                          _Notice(
                            key: Key('files-refused-$reason'),
                            text: t.field_queue_filesRefused(n, reason),
                            tone: _Tone.danger,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (_unfinished > 0) ...[
                          _Notice(
                            key: const Key('unfinished'),
                            text: t.field_intake_unfinished(_unfinished),
                            tone: _Tone.info,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (entries.isEmpty &&
                            _unfinished == 0 &&
                            _open.isEmpty &&
                            _filesWaiting == 0 &&
                            _filesRefused.isEmpty)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 32),
                            child: Text(
                              t.field_queue_empty,
                              textAlign: TextAlign.center,
                              style: theme.textTheme.bodyLarge?.copyWith(
                                color: AppColors.slate,
                              ),
                            ),
                          ),
                        if (_open.isNotEmpty) ...[
                          _sectionTitle(t.field_queue_openTitle),
                          for (final (a, family) in _open)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 12),
                              child: _openCard(t, a, family),
                            ),
                        ],
                        ..._section(t.field_queue_rejectedTitle, rejected, t),
                        ..._section(t.field_queue_lostTitle, lost, t),
                        ..._section(t.field_queue_waitingTitle, waiting, t),
                        ..._section(t.field_queue_sentTitle, sent, t),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }

  String _ownerSentence(AppLocalizations t, List<QueueEntry> group) {
    final first = group.first;
    final name = isolatedName(
      (first.ownerName == null || first.ownerName!.isEmpty)
          ? t.field_queue_unknownOwner
          : first.ownerName!,
    );
    final country = (first.countryCode == null || first.countryCode!.isEmpty)
        ? t.field_queue_thisCountry
        : first.countryCode!;
    return group.length == 1
        ? t.field_queue_ownerWaitingOne(name, country)
        : t.field_queue_ownerWaiting(group.length, name, country);
  }

  /// How many files were refused for each reason, in words.
  Map<String, int> _refusedByReason(AppLocalizations t) {
    final out = <String, int>{};
    for (final f in _filesRefused) {
      out.update(_fileReason(t, f), (n) => n + 1, ifAbsent: () => 1);
    }
    return out;
  }

  String _fileReason(AppLocalizations t, StoredFile f) {
    final code = f.lastError ?? 'rejected';
    if (code == 'file_lost') return t.field_queue_fileLost;
    final intake = f.kind.startsWith(intakeFilePrefix);
    // queue_owner_only names whose record it is: the queue item of that record knows.
    final owner = _rows
        .map((r) => r.entry)
        .where((e) => e.itemId == f.collectionId)
        .map((e) => e.ownerName)
        .firstOrNull;
    return _reason(t, code, {
      'ownerName': owner ?? t.field_queue_unknownOwner,
      'kind': switch (f.kind) {
        'family_photo' => t.field_queue_fileKindFamilyPhoto,
        'document' => t.field_queue_fileKindDocument,
        'thumbprint' => t.field_queue_fileKindThumbprint,
        _ when intake => t.field_queue_fileKindIntake,
        _ => t.field_queue_fileKindSignature,
      },
      // The phone keeps only the code; a file is refused for one permission alone, and these roles bring it.
      if (code == 'permission_denied') ...{
        'missingPermission': intake ? 'intake' : 'distributions',
        'needsRole': intake
            ? 'country_manager, case_worker, intake_only'
            : 'country_manager, case_worker',
      } else
        'needsRole': 'country_manager',
    });
  }

  /// A refusal in words, with who or what is needed; a code this app has no text for says so and who to ask.
  String _reason(AppLocalizations t, String code, Map<String, Object?> params) {
    if (code == 'item_unreadable') return t.field_queue_itemUnreadable;
    final text = knownErrorText(
      t,
      ApiError(code: code, status: 0, params: params),
    );
    return text ?? t.field_queue_reasonUnknown(code);
  }

  String _itemReason(AppLocalizations t, QueueEntry e) {
    if (e.isIntake) return intakeRefusalText(t, e);
    final code = e.error ?? 'rejected';
    if (e.isAssistance) {
      if (code == 'possible_duplicate') return t.field_assistanceLog_conflict;
      if (_assistanceChecks.contains(code)) {
        return t.field_assistanceLog_rejected;
      }
    }
    return _reason(t, code, e.params);
  }

  List<Widget> _section(String title, List<_Row> rows, AppLocalizations t) {
    if (rows.isEmpty) return const [];
    return [
      _sectionTitle(title),
      for (final r in rows)
        Padding(padding: const EdgeInsets.only(bottom: 12), child: _card(t, r)),
    ];
  }

  Widget _sectionTitle(String title) {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Text(
        arabic ? title : title.toUpperCase(),
        style: TextStyle(
          fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
          fontSize: 13,
          fontWeight: arabic ? FontWeight.w600 : FontWeight.w500,
          letterSpacing: arabic ? 0 : 13 * 0.12,
          color: AppColors.brass,
        ),
      ),
    );
  }

  /// A handover without an answer: it is finished from the family's page, by the person who made it.
  Widget _openCard(AppLocalizations t, AttemptRow a, String? family) {
    final theme = Theme.of(context);
    final mine = a.ownerUserId == _me.userId;
    final owner = (a.staffName ?? '').isEmpty
        ? t.field_queue_unknownOwner
        : a.staffName!;
    return Container(
      key: Key('open-attempt-${a.collectionId}'),
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '${t.field_queue_kindCollection} · ${family ?? t.field_queue_unknownFamily}',
            style: theme.textTheme.titleMedium?.copyWith(color: AppColors.navy),
          ),
          const SizedBox(height: 4),
          Text(
            [
              formatClock(a.createdAt.toIso8601String()),
              if ((a.stationName ?? '').isNotEmpty) a.stationName!,
              if (!mine) owner,
            ].join(' · '),
            textDirection: TextDirection.ltr,
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate2),
          ),
          const SizedBox(height: 10),
          Text(
            mine ? t.field_queue_openHelp : t.field_queue_openHelpOther(owner),
            style: theme.textTheme.labelLarge?.copyWith(
              color: AppColors.warnFg,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }

  Widget _card(AppLocalizations t, _Row r) {
    final theme = Theme.of(context);
    final e = r.entry;
    final other = e.ownerUserId != _me.userId;
    // Nothing to correct: the same registration is sent again.
    final sendsAgain =
        !e.isIntake ||
        const {'permission_denied', 'intake_kit_unknown'}.contains(e.error);
    final kind = e.isIntake
        ? t.field_queue_kindIntake
        : e.isAssistance
        ? t.field_assistanceLog_title
        : e.isDenial
        ? t.field_queue_kindDenial
        : t.field_queue_kindCollection;
    final who = e.isIntake
        ? (other || e.status == QueueStatus.lost
              ? ''
              : e.payload['label'] as String? ?? '')
        : e.isCollection || e.isAssistance
        ? (r.family ?? t.field_queue_unknownFamily)
        : (e.denialResult ?? '');
    // A registration may wait for days: the date says more than the hour.
    final signed = (e.signedAt ?? '').split('T').first;
    final time = e.isIntake ? signed : formatClock(e.deviceTime);
    final (label, bg, fg) = switch (e.status) {
      QueueStatus.waiting => (
        t.field_queue_statusWaiting,
        AppColors.warnBg,
        AppColors.warnFg,
      ),
      QueueStatus.rejected => (
        t.field_queue_statusRejected,
        AppColors.dangerBg,
        AppColors.dangerFg,
      ),
      // Not "before it was sent": the server may have it, only its answer did not come.
      QueueStatus.lost => (
        e.isIntake ? t.field_intake_statusLost : t.field_queue_statusLost,
        AppColors.dangerBg,
        AppColors.dangerFg,
      ),
      QueueStatus.sent when e.result == 'duplicate' => (
        t.field_queue_statusDuplicate,
        AppColors.warnBg,
        AppColors.warnFg,
      ),
      QueueStatus.sent when e.flags.contains('needs_review') => (
        t.field_queue_statusReview,
        AppColors.warnBg,
        AppColors.warnFg,
      ),
      QueueStatus.sent when e.flags.contains('clock_gap') => (
        t.field_queue_statusClock,
        AppColors.warnBg,
        AppColors.warnFg,
      ),
      QueueStatus.sent => (
        t.field_queue_statusSent,
        AppColors.successStrongBg,
        AppColors.successStrongFg,
      ),
    };
    return Container(
      key: Key('queue-item-${e.id}'),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            who.isEmpty ? kind : '$kind · $who',
            style: theme.textTheme.titleMedium?.copyWith(color: AppColors.navy),
          ),
          const SizedBox(height: 4),
          Text(
            [
              if (time.isNotEmpty) time,
              if (e.stationName != null && e.stationName!.isNotEmpty)
                e.stationName!,
              if (other && e.ownerName != null) e.ownerName!,
            ].join(' · '),
            textDirection: TextDirection.ltr,
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate2),
          ),
          const SizedBox(height: 10),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: Container(
              key: Key('queue-status-${e.id}'),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: bg,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                label,
                style: theme.textTheme.labelLarge?.copyWith(
                  color: fg,
                  fontSize: 13,
                ),
              ),
            ),
          ),
          if (e.status == QueueStatus.lost) ...[
            const SizedBox(height: 10),
            Text(
              !e.isIntake
                  ? t.field_queue_lostHelp
                  : e.error == 'intake_files_lost'
                  ? t.field_intake_filesLost(isolatedDate(signed))
                  : t.field_intake_lost(isolatedDate(signed)),
              key: Key('queue-reason-${e.id}'),
              style: theme.textTheme.labelLarge?.copyWith(
                color: AppColors.dangerFg,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          if (e.status == QueueStatus.waiting && e.error != null) ...[
            const SizedBox(height: 10),
            Text(
              _itemReason(t, e),
              key: Key('queue-reason-${e.id}'),
              style: theme.textTheme.labelLarge?.copyWith(
                color: AppColors.warnFg,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          if (e.status == QueueStatus.rejected) ...[
            const SizedBox(height: 10),
            Semantics(
              liveRegion: true,
              child: Text(
                _itemReason(t, e),
                key: Key('queue-reason-${e.id}'),
                style: theme.textTheme.labelLarge?.copyWith(
                  color: AppColors.dangerFg,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            if (e.error != 'item_unreadable' && (sendsAgain || other)) ...[
              const SizedBox(height: 6),
              Text(
                !e.isIntake
                    ? t.field_queue_rejectedHelp
                    : other
                    ? t.field_intake_ownerFixes(
                        isolatedName(
                          (e.ownerName ?? '').isEmpty
                              ? t.field_queue_unknownOwner
                              : e.ownerName!,
                        ),
                      )
                    : t.field_intake_resendHelp,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.slate2,
                ),
              ),
            ],
          ],
          if (e.isIntake &&
              (e.status == QueueStatus.waiting ||
                  e.status == QueueStatus.rejected) &&
              intakeExpiring(r.changed, _s.clock())) ...[
            const SizedBox(height: 10),
            Text(
              t.field_intake_deletedOn(
                isolatedDate(intakeDate(Wiper.intakeDeletedOn(r.changed))),
              ),
              key: Key('queue-deleted-${e.id}'),
              style: theme.textTheme.labelLarge?.copyWith(
                color: AppColors.warnFg,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          // It speaks to the person who sent it.
          if (e.status == QueueStatus.sent &&
              !other &&
              e.flags.contains('medical_not_saved')) ...[
            const SizedBox(height: 10),
            Text(
              t.field_intake_medicalNotSaved,
              key: Key('queue-medical-${e.id}'),
              style: theme.textTheme.labelLarge?.copyWith(
                color: AppColors.warnFg,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          if (e.status == QueueStatus.rejected) ...[
            if (e.mayBeSentBy(_me) && e.error != 'item_unreadable') ...[
              const SizedBox(height: 12),
              OutlinedButton(
                key: Key(sendsAgain ? 'resend-${e.id}' : 'fix-${e.id}'),
                onPressed: _sending
                    ? null
                    : () => sendsAgain ? _resend(e) : _fix(r),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                  foregroundColor: AppColors.navy,
                  side: const BorderSide(color: AppColors.navy),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(8),
                  ),
                ),
                child: Text(
                  sendsAgain ? t.field_queue_resend : t.field_intake_fix,
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}

enum _Tone { info, warn, danger }

class _Notice extends StatelessWidget {
  const _Notice({super.key, required this.text, required this.tone});
  final String text;
  final _Tone tone;

  @override
  Widget build(BuildContext context) {
    final (bg, line, fg) = switch (tone) {
      _Tone.info => (AppColors.infoBg, AppColors.infoBg, AppColors.infoFg),
      _Tone.warn => (AppColors.warnBg, AppColors.warnLine, AppColors.warnFg),
      _Tone.danger => (
        AppColors.dangerBg,
        AppColors.dangerLine,
        AppColors.dangerFg,
      ),
    };
    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 14),
        decoration: BoxDecoration(
          color: bg,
          border: Border.all(color: line),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Text(
          text,
          style: Theme.of(context).textTheme.labelLarge
              ?.copyWith(color: fg, fontWeight: FontWeight.w700, fontSize: 15),
        ),
      ),
    );
  }
}
