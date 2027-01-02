import 'dart:async';

import 'package:flutter/material.dart';

import '../../api/errors.dart';
import '../../app.dart';
import '../../auth/session.dart';
import '../../data/db.dart';
import '../../intake/draft_store.dart';
import '../../intake/flow.dart';
import '../../intake/form.dart';
import '../../intake/kit.dart';
import '../../l10n/app_localizations.dart';
import '../../theme.dart';
import '../../widgets/latin_digits.dart';
import '../../widgets/notice_banner.dart';
import '../../widgets/notice_dialog.dart';
import 'intake_flow.dart';
import 'parts.dart';
import 'words.dart';

/// Register a family: start a new registration, or go on with one that is not finished (mockup gap: built from the cards and buttons
/// of Intake.dc.html). It says when the form on the phone is missing or too old, and what to do then.
class IntakeHomeScreen extends StatefulWidget {
  const IntakeHomeScreen({
    super.key,
    required this.services,
    required this.session,
  });
  final AppServices services;
  final Session session;

  @override
  State<IntakeHomeScreen> createState() => _IntakeHomeScreenState();
}

class _IntakeHomeScreenState extends State<IntakeHomeScreen> {
  /// By country: that of the session, and those of the drafts.
  Map<String, IntakeKit?> _kits = const {};
  bool _loaded = false;
  bool _refreshing = true;
  bool _busy = false;
  List<DraftSummary> _mine = const [];

  /// Unfinished registrations of others on this phone, by the name of their owner.
  Map<String, int> _others = const {};
  late final StreamSubscription<List<IntakeDraftRow>> _drafts;

  AppServices get _s => widget.services;
  String get _country => widget.session.countryId!;
  IntakeKit? get _kit => _kits[_country];

  @override
  void initState() {
    super.initState();
    _s.intakeKits.revision.addListener(_read);
    _drafts = _s.db.select(_s.db.intakeDrafts).watch().listen(_read);
    unawaited(_refresh());
  }

  @override
  void dispose() {
    _s.intakeKits.revision.removeListener(_read);
    unawaited(_drafts.cancel());
    super.dispose();
  }

  Future<void> _refresh() async {
    try {
      await _s.intakeKits.refresh(_country);
    } finally {
      if (mounted) setState(() => _refreshing = false);
    }
  }

  Future<void> _read([Object? _]) async {
    final mine = await _s.intakeDrafts.mine(widget.session.userId).first;
    final others = <String, int>{};
    for (final d in await _s.db.select(_s.db.intakeDrafts).get()) {
      if (d.ownerUserId == widget.session.userId || d.finishedAt != null) {
        continue;
      }
      others[d.ownerName] = (others[d.ownerName] ?? 0) + 1;
    }
    final kits = {
      for (final country in {_country, for (final d in mine) d.countryId})
        country: await _s.intakeKits.current(country),
    };
    if (!mounted) return;
    setState(() {
      _mine = mine;
      _others = others;
      _kits = kits;
      _loaded = true;
    });
  }

  Future<void> _open(String id) => Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) =>
          IntakeFlowScreen(services: _s, session: widget.session, draftId: id),
    ),
  );

  Future<void> _new() async {
    final kit = _kit;
    if (kit == null || !kit.staffIntakeOpen || _busy) return;
    final t = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      final id = await _s.intakeDrafts.create(widget.session, kit);
      if (mounted) await _open(id);
    } on IntakeKitTooOld {
      if (mounted) await showNotice(context, t.field_intake_kitOld);
    } on Object {
      if (mounted) await showNotice(context, t.field_intake_saveFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete(DraftSummary d) async {
    final t = AppLocalizations.of(context);
    if (!await askDelete(
      context,
      title: t.field_intake_deleteTitle,
      body: t.field_intake_deleteBody,
      yes: t.field_intake_delete,
    )) {
      return;
    }
    try {
      await _s.intakeDrafts.discard(d.id);
    } on Object {
      if (mounted) await showNotice(context, t.field_intake_deleteFailed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final kit = _kit;
    final now = _s.clock();
    final usable = kit != null && _s.intakeKits.usable(kit, now);
    final refusal = _s.intakeKits.refusal(_country);
    return Scaffold(
      backgroundColor: AppColors.page,
      body: SafeArea(
        child: Column(
          children: [
            IntakeHeader(
              title: t.field_intake_title,
              over: widget.session.countryCode ?? '',
              onBack: () => Navigator.of(context).pop(),
              backLabel: MaterialLocalizations.of(context).backButtonTooltip,
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  IntakeHint(t.field_intake_help),
                  const SizedBox(height: 14),
                  if (_loaded && !usable) ...[
                    if (_refreshing)
                      NoticeBanner(
                        key: const Key('kit-loading'),
                        tone: NoticeTone.info,
                        text: t.field_intake_loadingKit,
                      )
                    else
                      NoticeBanner(
                        key: const Key('kit-notice'),
                        text: refusal != null
                            ? knownErrorText(t, refusal) ??
                                  t.field_intake_kitNone
                            : kit == null
                            ? t.field_intake_kitNone
                            : t.field_intake_kitOld,
                        actions: [
                          TextButton(
                            key: const Key('kit-retry'),
                            onPressed: _again,
                            child: Text(t.intake_formVersion_retry),
                          ),
                        ],
                      ),
                    const SizedBox(height: 14),
                  ],
                  if (usable && !kit.staffIntakeOpen) ...[
                    NoticeBanner(
                      key: const Key('intake-off'),
                      tone: NoticeTone.info,
                      text: t.errors_staff_intake_off(
                        widget.session.countryCode ?? '',
                      ),
                    ),
                    const SizedBox(height: 14),
                  ],
                  IntakePrimary(
                    key: const Key('intake-new'),
                    label: t.field_intake_new,
                    onPressed: usable && kit.staffIntakeOpen && !_busy
                        ? _new
                        : null,
                  ),
                  const SizedBox(height: 24),
                  Text(
                    eyebrow(context, t.field_intake_drafts),
                    style: eyebrowStyle(context, AppColors.brass),
                  ),
                  const SizedBox(height: 8),
                  if (_loaded && _mine.isEmpty)
                    IntakeHint(t.field_intake_noDrafts),
                  for (final d in _mine) ...[
                    _DraftCard(
                      draft: d,
                      now: now,
                      openable: _kits[d.countryId] != null,
                      onOpen: () => _open(d.id),
                      onDelete: () => _delete(d),
                    ),
                    const SizedBox(height: 12),
                  ],
                  for (final MapEntry(key: name, value: n)
                      in _others.entries) ...[
                    NoticeBanner(
                      tone: NoticeTone.info,
                      text: n == 1
                          ? t.field_intake_othersOne(isolatedName(name))
                          : t.field_intake_others(n, isolatedName(name)),
                    ),
                    const SizedBox(height: 12),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _again() async {
    setState(() => _refreshing = true);
    try {
      await _s.intakeKits.refresh(_country, force: true);
    } finally {
      if (mounted) setState(() => _refreshing = false);
    }
  }
}

class _DraftCard extends StatelessWidget {
  const _DraftCard({
    required this.draft,
    required this.now,
    required this.openable,
    required this.onOpen,
    required this.onDelete,
  });
  final DraftSummary draft;
  final DateTime now;
  final bool openable;
  final VoidCallback onOpen;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final deleted = isolatedDate(intakeDate(draft.deletedOn));
    return IntakeCard(
      key: Key('draft-${draft.id}'),
      title: draft.label.isEmpty ? t.field_intake_noName : draft.label,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            IntakeHint(
              t.field_intake_stoppedAt(stepTitle(t, IntakeStep.of(draft.step))),
            ),
            const SizedBox(height: 2),
            IntakeHint(
              t.field_intake_changed(
                isolatedDate(intakeDate(draft.updatedAt.toLocal())),
              ),
            ),
          ],
        ),
        if (!openable)
          NoticeBanner(
            text: t.field_intake_cannotOpen(draft.countryCode, deleted),
          )
        else if (draft.expiring(now))
          NoticeBanner(
            key: Key('expires-${draft.id}'),
            text: t.field_intake_expires(deleted),
          ),
        Wrap(
          spacing: 10,
          runSpacing: 10,
          children: [
            if (openable)
              IntakeSecondary(
                key: Key('open-${draft.id}'),
                label: t.field_intake_open,
                onPressed: onOpen,
              ),
            IntakeSecondary(
              key: Key('delete-${draft.id}'),
              label: t.field_intake_delete,
              danger: true,
              onPressed: onDelete,
            ),
          ],
        ),
      ],
    );
  }
}
