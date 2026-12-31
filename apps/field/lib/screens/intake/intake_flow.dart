import 'dart:async';

import 'package:flutter/material.dart';

import '../../app.dart';
import '../../auth/session.dart';
import '../../intake/flow.dart';
import '../../intake/form.dart';
import '../../l10n/app_localizations.dart';
import '../../security/wiper.dart';
import '../../sync/queue_entry.dart';
import '../../theme.dart';
import '../../widgets/latin_digits.dart';
import '../../widgets/notice_banner.dart';
import '../../widgets/notice_dialog.dart';
import 'ask.dart';
import 'parts.dart';
import 'steps/address_step.dart';
import 'steps/aid_step.dart';
import 'steps/children_step.dart';
import 'steps/consent_step.dart';
import 'steps/documents_step.dart';
import 'steps/family_type_step.dart';
import 'steps/finish_step.dart';
import 'steps/medical_step.dart';
import 'steps/notes_step.dart';
import 'steps/person_step.dart';
import 'words.dart';

/// Why the server refused a registration that is opened again to correct it.
class IntakeRefusal {
  const IntakeRefusal(this.code, this.params, this.text);
  final String? code;
  final Map<String, Object?> params;

  /// The refusal in the language of the app; shown above the page it is about.
  final String text;
}

/// One registration, page by page: a group of questions or one person at a time, in one column as in PublicForm.dc.html. Leaving it
/// in any way loses nothing.
class IntakeFlowScreen extends StatefulWidget {
  const IntakeFlowScreen({
    super.key,
    required this.services,
    required this.session,
    required this.draftId,
    this.refusal,
  });

  final AppServices services;
  final Session session;
  final String draftId;
  final IntakeRefusal? refusal;

  @override
  State<IntakeFlowScreen> createState() => _IntakeFlowScreenState();
}

class _IntakeFlowScreenState extends State<IntakeFlowScreen>
    with WidgetsBindingObserver {
  IntakeFlow? _flow;
  bool _loaded = false;
  String? _notOpened;
  bool _telling = false;
  bool _busy = false;
  int _shown = 0;
  String? _refusalPage;
  final _anchors = IntakeAnchors();
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_open());
  }

  Future<void> _open() async {
    final flow = await IntakeFlow.open(
      widget.services,
      widget.session,
      widget.draftId,
    );
    final refusal = widget.refusal;
    if (flow != null && refusal != null) {
      await flow.openRefused(refusal.code, refusal.params);
      _refusalPage = flow.page;
    }
    if (!mounted) {
      flow?.dispose();
      return;
    }
    if (flow == null) {
      _notOpened = await _whyNot(AppLocalizations.of(context));
      if (!mounted) return;
    }
    flow?.addListener(_flowChanged);
    setState(() {
      _flow = flow;
      _loaded = true;
    });
    _flowChanged();
  }

  /// Why the registration does not open: the phone has no form for its country, or it is not here any more.
  Future<String> _whyNot(AppLocalizations t) async {
    final draft = await (widget.services.db.select(
      widget.services.db.intakeDrafts,
    )..where((d) => d.id.equals(widget.draftId))).getSingleOrNull();
    if (draft == null ||
        draft.finishedAt != null ||
        draft.ownerUserId != widget.session.userId) {
      return t.field_intake_gone;
    }
    return t.field_intake_cannotOpen(
      draft.countryCode,
      isolatedDate(intakeDate(Wiper.intakeDeletedOn(draft.updatedAt))),
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _flow?.removeListener(_flowChanged);
    _flow?.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// Android may end the app once it is away: what was typed is saved before that.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) unawaited(_flow?.flush());
  }

  void _flowChanged() {
    final flow = _flow;
    if (flow == null || !mounted) return;
    if (flow.gone && _notOpened == null) {
      unawaited(
        _whyNot(AppLocalizations.of(context)).then((why) {
          if (mounted) setState(() => _notOpened = why);
        }),
      );
    }
    if (_shown != flow.shown) {
      _shown = flow.shown;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (!_anchors.focusFirst(flow.errors.keys) && _scroll.hasClients) {
          _scroll.jumpTo(0);
        }
      });
    }
    unawaited(_tell());
  }

  /// One notice after the other; the next waits until this one was read.
  Future<void> _tell() async {
    if (_telling) return;
    _telling = true;
    try {
      for (final notice in _flow!.takeNotices()) {
        final flow = _flow!;
        if (!mounted) return;
        final t = AppLocalizations.of(context);
        final names = [
          for (final key in notice.$2)
            if (flow.personOf(key) case final p?) nameInText(t, flow.form, p),
        ].join(isArabic(context) ? '، ' : ', ');
        await showNotice(context, switch (notice.$1) {
          IntakeNotice.signatureCleared => t.field_intake_signatureCleared(
            names,
          ),
          IntakeNotice.verbalCleared => t.field_intake_verbalCleared(names),
          IntakeNotice.textChanged => t.field_intake_textChanged,
          IntakeNotice.otherTextChanged => t.field_intake_otherTextChanged,
          IntakeNotice.newTextNeeded => t.field_intake_newTextNeeded,
          IntakeNotice.medicalDeleted => t.field_intake_medicalDeleted,
          IntakeNotice.kitOld => t.field_intake_kitOld,
        });
      }
    } finally {
      _telling = false;
    }
    if (mounted && _flow!.hasNotices) await _tell();
  }

  Future<void> _once(Future<void> Function() work) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await work();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// To the list, with everything saved.
  Future<void> _close() => _once(() async {
    final flow = _flow;
    await flow?.checkSignatures();
    await flow?.flush();
    if (!mounted) return;
    if (flow != null && flow.saveFailed) {
      // Leaving now would lose what could not be saved.
      await showNotice(
        context,
        AppLocalizations.of(context).field_intake_saveFailed,
      );
      return;
    }
    Navigator.of(context).pop();
  });

  Future<void> _back() async {
    final flow = _flow;
    if (flow == null || flow.gone || flow.finished) return _close();
    var first = false;
    await _once(() async => first = !await flow.back());
    if (first && mounted) await _close();
  }

  Widget _page(Ask ask, IntakeFlow flow) => switch (flow.step) {
    IntakeStep.familyType => FamilyTypeStep(ask),
    IntakeStep.adults => PersonStep(ask, flow.person!),
    IntakeStep.address => AddressStep(ask),
    IntakeStep.children =>
      flow.person == null ? ChildrenStep(ask) : PersonStep(ask, flow.person!),
    IntakeStep.medical => MedicalStep(ask),
    IntakeStep.aid => AidStep(ask),
    IntakeStep.documents => DocumentsStep(ask),
    IntakeStep.notes => NotesStep(ask),
    IntakeStep.consent =>
      flow.person == null ? ConsentStep(ask) : SignerStep(ask, flow.person!),
    IntakeStep.finish => FinishStep(ask),
  };

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final flow = _flow;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) unawaited(_back());
      },
      child: Scaffold(
        backgroundColor: AppColors.page,
        body: SafeArea(
          child: flow == null
              ? _message(t, _loaded ? _notOpened! : t.field_intake_loadingKit)
              : ListenableBuilder(
                  listenable: flow,
                  builder: (context, _) => flow.gone
                      ? _message(t, _notOpened ?? t.field_intake_gone)
                      : flow.finished
                      ? _finished(t, flow)
                      : _form(t, flow),
                ),
        ),
      ),
    );
  }

  Widget _message(AppLocalizations t, String text) => Column(
    children: [
      IntakeHeader(
        title: t.field_intake_title,
        over: t.field_intake_drafts,
        onBack: _close,
        backLabel: t.field_intake_backToList,
      ),
      Expanded(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [NoticeBanner(tone: NoticeTone.info, text: text)],
        ),
      ),
    ],
  );

  Widget _finished(AppLocalizations t, IntakeFlow flow) => Column(
    children: [
      IntakeHeader(
        title: t.field_intake_title,
        over: t.field_intake_check,
        onBack: _close,
        backLabel: t.field_intake_backToList,
      ),
      Expanded(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: FinishedView(flow: flow, onFix: _fix),
        ),
      ),
      Container(
        color: AppColors.surface,
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
        child: IntakePrimary(
          key: const Key('finish-close'),
          label: t.field_intake_backToList,
          onPressed: _busy ? null : _close,
        ),
      ),
    ],
  );

  /// The server refused it while this page was still open: it is opened again to correct it.
  Future<void> _fix(QueueEntry refused) => _once(() async {
    final t = AppLocalizations.of(context);
    if (!await widget.services.intakeDrafts.reopen(widget.draftId)) return;
    widget.services.queue.revision.value++;
    if (!mounted) return;
    await Navigator.of(context).pushReplacement(
      MaterialPageRoute<void>(
        builder: (_) => IntakeFlowScreen(
          services: widget.services,
          session: widget.session,
          draftId: widget.draftId,
          refusal: IntakeRefusal(
            refused.error,
            refused.params,
            intakeRefusalText(t, refused),
          ),
        ),
      ),
    );
  });

  Widget _form(AppLocalizations t, IntakeFlow flow) {
    final steps = flow.steps;
    final at = steps.indexOf(flow.step) + 1;
    final ask = Ask(context, flow, _anchors);
    // What belongs to no single answer, for example a wife who is missing.
    final whole = {
      for (final MapEntry(:key, :value) in flow.errors.entries)
        if (key == 'units' && flow.step != IntakeStep.children)
          problemText(t, value),
    };
    // Several answers to correct are named at the top too: they may be far apart.
    final fields = {
      for (final path in flow.errors.keys)
        ?fieldName(t, flow, [
          for (final part in path.split('.')) int.tryParse(part) ?? part,
        ]),
    };
    final starred = !const {
      IntakeStep.notes,
      IntakeStep.consent,
      IntakeStep.finish,
    }.contains(flow.step);
    return Column(
      children: [
        IntakeHeader(
          title: stepTitle(t, flow.step, flow.form.familyType),
          over: t.field_intake_step(at, steps.length),
          onBack: _close,
          backLabel: t.field_intake_close,
        ),
        ExcludeSemantics(
          child: LinearProgressIndicator(
            value: at / steps.length,
            minHeight: 6,
            color: AppColors.brass,
            backgroundColor: AppColors.lineSoft,
          ),
        ),
        Expanded(
          child: SingleChildScrollView(
            key: ValueKey(flow.page),
            controller: _scroll,
            padding: const EdgeInsets.all(16),
            child: PageCards([
              if (flow.saveFailed)
                NoticeBanner(
                  key: const Key('save-failed'),
                  tone: NoticeTone.danger,
                  text: t.field_intake_saveFailed,
                  actions: [
                    TextButton(
                      onPressed: flow.flush,
                      child: Text(t.intake_formVersion_retry),
                    ),
                  ],
                ),
              if (widget.refusal case final refusal?
                  when flow.page == _refusalPage)
                NoticeBanner(
                  key: const Key('refusal'),
                  tone: NoticeTone.danger,
                  text: refusal.text,
                ),
              for (final text in whole)
                NoticeBanner(
                  key: const Key('page-error'),
                  tone: NoticeTone.danger,
                  text: text,
                ),
              if (fields.length > 1)
                NoticeBanner(
                  key: const Key('page-fields'),
                  tone: NoticeTone.danger,
                  text: [
                    t.field_intake_missingTitle,
                    for (final field in fields) '• $field',
                  ].join('\n'),
                ),
              if (starred) IntakeHint(t.field_intake_requiredNote),
              _page(ask, flow),
              Semantics(
                liveRegion: false,
                child: IntakeHint(
                  flow.unsaved ? t.intake_draft_saving : t.field_intake_saved,
                  key: const Key('saved'),
                ),
              ),
            ]),
          ),
        ),
        _bar(t, flow),
      ],
    );
  }

  Widget _bar(AppLocalizations t, IntakeFlow flow) => Container(
    decoration: const BoxDecoration(
      color: AppColors.surface,
      border: Border(top: BorderSide(color: AppColors.line)),
    ),
    padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
    child: Row(
      children: [
        Expanded(
          flex: 2,
          child: SizedBox(
            key: const Key('intake-back'),
            child: IntakeSecondary(
              label: t.field_intake_back,
              onPressed: _busy ? null : _back,
            ),
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          flex: 3,
          child: flow.step == IntakeStep.finish
              ? IntakePrimary(
                  key: const Key('intake-finish'),
                  label: _busy
                      ? t.field_intake_checking
                      : t.field_intake_finish,
                  onPressed: _busy ? null : () => _once(flow.finish),
                )
              : IntakePrimary(
                  key: const Key('intake-next'),
                  label: t.field_intake_next,
                  onPressed: _busy ? null : () => _once(flow.next),
                ),
        ),
      ],
    ),
  );
}
