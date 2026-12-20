import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../app.dart';
import '../format.dart';
import '../data/db.dart';
import '../handover/confirm.dart';
import '../handover/handover_request.dart';
import '../handover/photo.dart';
import '../handover/receipt.dart';
import '../l10n/app_localizations.dart';
import '../l10n/app_localizations_ar.dart';
import '../l10n/app_localizations_en.dart';
import '../scan/distribution_info.dart';
import '../scan/recipient_view.dart';
import '../theme.dart';
import 'supervisor_pin.dart';
import '../widgets/marks.dart';
import '../widgets/mode_banner.dart';
import '../widgets/signature_pad.dart';

/// Where Confirm on the family screen leads (SignatureFlow.dc.html, "Confirm receipt"): the family acknowledges with a
/// signature, a thumbprint photo or on the paper sheet, and Save records the handover through [Confirm]. Cash cannot
/// be saved without one of the three.
Future<void> openReceipt(
  BuildContext context,
  AppServices services,
  HandoverRequest request,
) => Navigator.of(context).push(
  MaterialPageRoute<void>(
    builder: (_) => ReceiptScreen(services: services, request: request),
  ),
);

enum _Tab { signature, thumbprint, paper }

class ReceiptScreen extends StatefulWidget {
  const ReceiptScreen({
    super.key,
    required this.services,
    required this.request,
  });

  final AppServices services;
  final HandoverRequest request;

  @override
  State<ReceiptScreen> createState() => _ReceiptScreenState();
}

class _ReceiptScreenState extends State<ReceiptScreen> {
  final _pad = SignaturePadController();
  _Tab _tab = _Tab.signature;
  Uint8List? _photo;
  final _attachments = <String, Uint8List>{};
  String get _scope => [
    _req.ownerUserId,
    _req.countryId,
    _req.distributionId,
    _r.id,
    _req.collectedByPersonId,
  ].join('/');
  static const _pendingShot = 'camera.pending';
  Future<void> _clearShot() => (_s.db.delete(
    _s.db.meta,
  )..where((m) => m.key.equals(_pendingShot))).go().then((_) {});

  bool _photoBusy = true;
  String? _photoError;
  bool _paper = false;
  bool _busy = false;
  String? _message;
  HandoverSaved? _saved;
  String? _savedHow;
  AlreadyCollected? _already;
  DistributionInfo? _dist;

  /// The UUID of a handover that got no answer on a held-trust distribution; sent again while the receipt is unchanged.
  String? _retryId;

  AppServices get _s => widget.services;
  HandoverRequest get _req => widget.request;
  RecipientView get _r => widget.request.recipient;
  bool get _cash => _r.items.any((i) => i.kind == 'cash');

  @override
  void initState() {
    super.initState();
    _pad.addListener(_changed);
    DistributionInfo.load(_s.db, _req.distributionId).then((d) {
      if (mounted) setState(() => _dist = d);
    });
    _recoverPhoto();
  }

  /// Android may end the app while the camera is open; the photo then arrives after the restart.
  Future<void> _recoverPhoto() async {
    try {
      final pending = await (_s.db.select(
        _s.db.meta,
      )..where((m) => m.key.equals(_pendingShot))).getSingleOrNull();
      final raw = await _s.photoCamera.recoverLostPhoto();
      if (pending != null) await _clearShot();
      if (raw == null || pending == null) return;
      final kind = pending.value.split('/').last;
      if (pending.value != '$_scope/$kind' ||
          !const {'thumbprint', 'document', 'family_photo'}.contains(kind)) {
        return;
      }
      if (kind != 'thumbprint' &&
          (await DistributionInfo.load(
                _s.db,
                _req.distributionId,
              ))?.attachments !=
              true) {
        return;
      }
      final jpeg = await _s.resizer.shrink(raw);
      if (!mounted) return;
      setState(() {
        if (kind != 'thumbprint') {
          _attachments[kind] = jpeg;
          return;
        }
        _photo = jpeg;
        _tab = _Tab.thumbprint;
      });
    } on Object {
      // Nothing to recover, or the picture cannot be used: the person takes it again.
    } finally {
      if (mounted) setState(() => _photoBusy = false);
    }
  }

  @override
  void dispose() {
    _pad.removeListener(_changed);
    _pad.dispose();
    super.dispose();
  }

  /// Any change of the receipt is a different handover again: the UUID of an earlier try is not reused for it.
  void _changed() {
    _retryId = null;
    if (mounted) setState(() => _message = null);
  }

  bool get _hasReceipt => switch (_tab) {
    _Tab.signature => _pad.hasInk,
    _Tab.thumbprint => _photo != null,
    _Tab.paper => _paper,
  };

  bool get _canSave => !_busy && !_photoBusy && (!_cash || _hasReceipt);

  Future<void> _takePhoto([String kind = 'thumbprint']) async {
    setState(() {
      _photoBusy = true;
      _photoError = null;
    });
    final t = AppLocalizations.of(context);
    try {
      await _s.db
          .into(_s.db.meta)
          .insertOnConflictUpdate(
            MetaCompanion.insert(key: _pendingShot, value: '$_scope/$kind'),
          );
      final raw = await _s.photoCamera.takePhoto();
      await _clearShot();
      if (raw == null) return;
      final jpeg = await _s.resizer.shrink(raw);
      if (!mounted) return;
      _retryId = null;
      setState(() {
        if (kind == 'thumbprint') {
          _photo = jpeg;
        } else {
          _attachments[kind] = jpeg;
        }
      });
    } on ReceiptPhotoTooLarge {
      if (mounted) setState(() => _photoError = t.field_receipt_photoTooLarge);
    } on Object {
      if (mounted) setState(() => _photoError = t.field_receipt_photoFailed);
    } finally {
      if (mounted) {
        setState(() {
          _photoBusy = false;
          if (kind != 'thumbprint') _message = _photoError;
        });
      }
    }
  }

  Future<Receipt?> _receipt() async {
    switch (_tab) {
      case _Tab.signature:
        if (!_pad.hasInk) return null;
        final data = await _pad.export();
        return SignatureReceipt(png: data.png, strokesJson: data.strokesJson);
      case _Tab.thumbprint:
        return _photo == null ? null : ThumbprintReceipt(_photo!);
      case _Tab.paper:
        return _paper ? const PaperReceipt() : null;
    }
  }

  Future<void> _save() async {
    final t = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final receipt = await _receipt();
      final out = await _s.confirm.run(
        _req,
        receipt,
        document: _attachments['document'],
        familyPhoto: _attachments['family_photo'],
        collectionId: _retryId,
        approve: () async => mounted
            ? approveSupervisor(
                context,
                _s,
                _req.countryId,
                _req.distributionId,
              )
            : null,
      );
      if (!mounted) return;
      setState(() {
        switch (out) {
          case HandoverSaved():
            _saved = out;
            _savedHow = switch (receipt?.kind) {
              'signature' => t.field_receipt_how_signature,
              'thumbprint' => t.field_receipt_how_thumbprint,
              'paper' => t.field_receipt_how_paper,
              _ => t.field_receipt_how_none,
            };
          case AlreadyCollected():
            _already = out;
          case HeldTrustNeedsConnection():
            _retryId = out.collectionId;
            _message = t.field_scan_heldTrustOnline;
          case ReceiptRequired():
            _message = t.errors_receipt_required;
          case ReceiptFileInvalid():
            _message = t.field_receipt_photoTooLarge;
          case HandoverRefused():
            _message = errorText(context, out.error);
          case HandoverNotSaved():
            _message = t.field_receipt_saveFailed;
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _pick(_Tab tab) {
    if (_tab == tab) return;
    _retryId = null;
    setState(() {
      _tab = tab;
      _message = null;
    });
  }

  String _initials(String name) {
    final parts = name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty);
    return parts.take(2).map((p) => p.characters.first.toUpperCase()).join();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final done = _saved != null || _already != null;
    return PopScope(
      canPop: !_busy,
      child: Scaffold(
        body: SafeArea(
          child: Column(
            children: [
              _header(context, t, theme, arabic),
              ModeBanner(connection: _s.connection),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(14),
                  children: _saved != null
                      ? _savedBody(context, t, theme, arabic)
                      : _already != null
                      ? _alreadyBody(context, t, theme, arabic)
                      : _form(context, t, theme, arabic),
                ),
              ),
              if (done) const SizedBox.shrink(),
            ],
          ),
        ),
      ),
    );
  }

  Widget _header(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    bool arabic,
  ) {
    final dist = _dist;
    final aid = itemsText(t, _r.items, arabic: arabic);
    return Container(
      width: double.infinity,
      color: AppColors.navy,
      padding: const EdgeInsets.fromLTRB(8, 10, 18, 14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          IconButton(
            key: const Key('receipt-back'),
            tooltip: MaterialLocalizations.of(context).backButtonTooltip,
            onPressed: _busy ? null : () => Navigator.of(context).maybePop(),
            icon: const BackChevron(color: AppColors.cream),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    arabic
                        ? t.field_receipt_eyebrow
                        : t.field_receipt_eyebrow.toUpperCase(),
                    // Oswald has no Arabic letters, and spaced-out Arabic does not join.
                    style: TextStyle(
                      fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
                      fontSize: 12,
                      letterSpacing: arabic ? 0 : 1.4,
                      color: AppColors.gold,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    dist?.title ?? '',
                    style: const TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.w700,
                      color: AppColors.cream,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    aid,
                    style: const TextStyle(
                      fontSize: 13,
                      color: Color(0xFFE6DCCB),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _personCard(AppLocalizations t, ThemeData theme, bool arabic) =>
      Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.navy, width: 2),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Row(
          children: [
            Container(
              width: 56,
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: AppColors.gold,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Text(
                _initials(_r.name),
                style: const TextStyle(
                  fontWeight: FontWeight.w800,
                  fontSize: 18,
                  color: AppColors.navy,
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _r.name,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      color: AppColors.navy,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    _r.ref,
                    style: const TextStyle(
                      fontSize: 13,
                      color: AppColors.slate,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    itemsText(t, _r.items, arabic: arabic),
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      );

  /// The declaration is shown in both languages, as in the mockup: the family reads the one they know.
  Widget _declaration() {
    final en = AppLocalizationsEn();
    final ar = AppLocalizationsAr();
    return Container(
      key: const Key('declaration'),
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Directionality(
            textDirection: TextDirection.ltr,
            child: Text(
              en.field_receipt_declaration(
                itemsText(en, _r.items, arabic: false),
              ),
              style: const TextStyle(
                fontFamily: AppFonts.latinBody,
                fontFamilyFallback: [AppFonts.arabic],
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: AppColors.ink,
              ),
            ),
          ),
          const SizedBox(height: 6),
          Directionality(
            textDirection: TextDirection.rtl,
            child: SizedBox(
              width: double.infinity,
              child: Text(
                ar.field_receipt_declaration(
                  itemsText(ar, _r.items, arabic: true),
                ),
                style: const TextStyle(
                  fontFamily: AppFonts.arabic,
                  fontFamilyFallback: [AppFonts.latinBody],
                  fontSize: 16,
                  color: AppColors.ink,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _tabs(AppLocalizations t) {
    Widget tab(_Tab v, String label, Key key) {
      final sel = _tab == v;
      return Expanded(
        child: Semantics(
          selected: sel,
          button: true,
          child: OutlinedButton(
            key: key,
            onPressed: () => _pick(v),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size.fromHeight(40),
              padding: const EdgeInsets.symmetric(horizontal: 6),
              backgroundColor: sel ? AppColors.navy : AppColors.surface,
              foregroundColor: sel ? AppColors.cream : AppColors.ink,
              side: BorderSide(color: sel ? AppColors.navy : AppColors.divider),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
              ),
            ),
            child: Text(
              label,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
            ),
          ),
        ),
      );
    }

    return Row(
      children: [
        tab(
          _Tab.signature,
          t.field_receipt_tabSignature,
          const Key('tab-signature'),
        ),
        const SizedBox(width: 6),
        tab(
          _Tab.thumbprint,
          t.field_receipt_tabThumbprint,
          const Key('tab-thumbprint'),
        ),
        const SizedBox(width: 6),
        tab(_Tab.paper, t.field_receipt_tabPaper, const Key('tab-paper')),
      ],
    );
  }

  Widget _signaturePanel(AppLocalizations t) => ListenableBuilder(
    listenable: _pad,
    builder: (context, _) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          t.field_receipt_signHere,
          style: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
            color: AppColors.ink2,
          ),
        ),
        const SizedBox(height: 6),
        SignaturePad(controller: _pad, semanticLabel: t.field_receipt_padLabel),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Flexible(
              child: Text(
                _pad.hasInk
                    ? t.field_receipt_inkCaptured
                    : t.field_receipt_inkWaiting,
                key: const Key('ink-note'),
                style: const TextStyle(fontSize: 12, color: AppColors.slate2),
              ),
            ),
            TextButton(
              key: const Key('clear-pad'),
              onPressed: _pad.clear,
              style: TextButton.styleFrom(
                minimumSize: const Size(0, 36),
                foregroundColor: AppColors.navy,
              ),
              child: Text(
                t.field_receipt_clear,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
      ],
    ),
  );

  Widget _thumbprintPanel(AppLocalizations t) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        t.field_receipt_photoLabel,
        style: const TextStyle(
          fontSize: 13,
          fontWeight: FontWeight.w600,
          color: AppColors.ink2,
        ),
      ),
      const SizedBox(height: 6),
      DashedBox(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_photo != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Image.memory(
                  _photo!,
                  key: const Key('photo-preview'),
                  height: 120,
                  fit: BoxFit.contain,
                ),
              ),
            OutlinedButton(
              key: const Key('take-photo'),
              onPressed: _photoBusy ? null : _takePhoto,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(44),
                foregroundColor: AppColors.navy,
                side: const BorderSide(color: AppColors.navy),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              child: Text(
                _photo == null
                    ? t.field_receipt_takePhoto
                    : t.field_receipt_retakePhoto,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _photo != null
                  ? t.field_receipt_photoAttached
                  : t.field_receipt_photoWaiting,
              key: const Key('photo-note'),
              style: const TextStyle(fontSize: 12, color: AppColors.slate2),
            ),
          ],
        ),
      ),
      if (_photoError != null) ...[
        const SizedBox(height: 8),
        _notice(_photoError!, key: const Key('photo-error')),
      ],
    ],
  );

  Widget _paperPanel(AppLocalizations t) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: AppColors.warnBg,
      border: Border.all(color: AppColors.warnLine),
      borderRadius: BorderRadius.circular(12),
    ),
    child: InkWell(
      key: const Key('paper-toggle'),
      onTap: () {
        _retryId = null;
        setState(() => _paper = !_paper);
      },
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 20,
            height: 20,
            margin: const EdgeInsets.only(top: 2),
            decoration: BoxDecoration(
              color: _paper ? AppColors.navy : AppColors.surface,
              border: Border.all(
                color: _paper ? AppColors.navy : AppColors.controlLine,
                width: 2,
              ),
              borderRadius: BorderRadius.circular(4),
            ),
            child: _paper
                ? const TickMark(color: AppColors.cream, size: 16, stroke: 3)
                : null,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              t.field_receipt_paperCheck,
              style: const TextStyle(fontSize: 14, color: Color(0xFF4D3008)),
            ),
          ),
        ],
      ),
    ),
  );

  Widget _notice(String text, {Key? key}) => Container(
    key: key,
    width: double.infinity,
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: BoxDecoration(
      color: AppColors.dangerBg,
      border: Border.all(color: AppColors.dangerLine),
      borderRadius: BorderRadius.circular(10),
    ),
    child: Text(
      text,
      style: const TextStyle(
        fontSize: 14,
        fontWeight: FontWeight.w600,
        color: AppColors.dangerFg,
      ),
    ),
  );

  List<Widget> _form(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    bool arabic,
  ) {
    final can = _canSave;
    return [
      _personCard(t, theme, arabic),
      const SizedBox(height: 12),
      _declaration(),
      const SizedBox(height: 12),
      _tabs(t),
      const SizedBox(height: 12),
      switch (_tab) {
        _Tab.signature => _signaturePanel(t),
        _Tab.thumbprint => _thumbprintPanel(t),
        _Tab.paper => _paperPanel(t),
      },
      const SizedBox(height: 12),
      Text(
        _cash ? t.field_receipt_cashNeedsReceipt : t.field_receipt_optionalNote,
        key: const Key('receipt-rule'),
        style: const TextStyle(fontSize: 12, color: AppColors.slate2),
      ),
      if (_dist?.attachments == true)
        for (final kind in ['family_photo', 'document'])
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  key: Key('capture-$kind'),
                  onPressed: _busy || _photoBusy
                      ? null
                      : () => _takePhoto(kind),
                  icon: Icon(
                    _attachments.containsKey(kind)
                        ? Icons.check_circle
                        : Icons.add_a_photo_outlined,
                  ),
                  label: Text(
                    kind == 'document'
                        ? t.field_receipt_addDocument
                        : t.field_receipt_addFamilyPhoto,
                  ),
                ),
              ),
              if (_attachments.containsKey(kind))
                IconButton(
                  tooltip: MaterialLocalizations.of(context)
                      .deleteButtonTooltip,
                  onPressed: _busy || _photoBusy
                      ? null
                      : () {
                          _attachments.remove(kind);
                          _changed();
                        },
                  icon: const Icon(Icons.delete_outline),
                ),
            ],
          ),
      if (_message != null) ...[
        const SizedBox(height: 10),
        _notice(_message!, key: const Key('receipt-message')),
      ],
      const SizedBox(height: 12),
      FilledButton(
        key: const Key('save-receipt'),
        onPressed: can ? _save : null,
        style: FilledButton.styleFrom(
          minimumSize: const Size.fromHeight(52),
          backgroundColor: AppColors.navy,
          foregroundColor: AppColors.cream,
          disabledBackgroundColor: const Color(0xFFD9D4CA),
          disabledForegroundColor: const Color(0xFF4A4F5C),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(10),
          ),
        ),
        child: Text(
          _busy ? t.field_receipt_saving : t.field_receipt_save,
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
        ),
      ),
      TextButton(
        key: const Key('cancel-receipt'),
        onPressed: _busy ? null : () => Navigator.of(context).maybePop(),
        style: TextButton.styleFrom(
          minimumSize: const Size.fromHeight(44),
          foregroundColor: AppColors.navy,
        ),
        child: Text(
          t.field_receipt_cancel,
          style: const TextStyle(fontWeight: FontWeight.w600),
        ),
      ),
    ];
  }

  Widget _backButton(AppLocalizations t) => FilledButton(
    key: const Key('receipt-next'),
    onPressed: () => Navigator.of(context).maybePop(),
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(52),
      backgroundColor: AppColors.navy,
      foregroundColor: AppColors.cream,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
    ),
    child: Text(
      t.field_family_scanNext,
      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
    ),
  );

  List<Widget> _savedBody(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    bool arabic,
  ) {
    final saved = _saved!;
    final line = t.field_receipt_doneLine(
      _r.name,
      itemsText(t, _r.items, arabic: arabic),
      _savedHow ?? '',
      formatClock(saved.collectedAt.toIso8601String()),
      _req.staffName,
    );
    return [
      const SizedBox(height: 14),
      Center(
        child: Container(
          width: 88,
          height: 88,
          decoration: const BoxDecoration(
            color: AppColors.navy,
            shape: BoxShape.circle,
          ),
          child: const Center(child: TickMark(color: AppColors.gold, size: 44)),
        ),
      ),
      const SizedBox(height: 14),
      Text(
        t.field_receipt_doneTitle,
        key: const Key('done-title'),
        textAlign: TextAlign.center,
        style: TextStyle(
          fontFamily: arabic ? AppFonts.arabic : AppFonts.latinHead,
          fontWeight: FontWeight.w800,
          fontSize: 24,
          color: AppColors.navy,
        ),
      ),
      const SizedBox(height: 14),
      Text(
        line,
        key: const Key('done-line'),
        textAlign: TextAlign.center,
        style: const TextStyle(fontSize: 15, color: AppColors.slate),
      ),
      const SizedBox(height: 14),
      Text(
        saved.online ? t.field_receipt_doneOnline : t.field_receipt_doneOffline,
        key: const Key('done-note'),
        textAlign: TextAlign.center,
        style: const TextStyle(fontSize: 13, color: AppColors.slate),
      ),
      const SizedBox(height: 28),
      _backButton(t),
    ];
  }

  List<Widget> _alreadyBody(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    bool arabic,
  ) {
    final a = _already!;
    final at = formatClock(a.at);
    final known =
        at.isNotEmpty &&
        (a.staffName ?? '').isNotEmpty &&
        (a.stationName ?? '').isNotEmpty;
    final text = known
        ? t.errors_already_collected(at, a.stationName!, a.staffName!)
        : t.field_scan_result_already_collected_none(_r.name, _r.ref);
    return [
      _personCard(t, theme, arabic),
      const SizedBox(height: 12),
      Container(
        key: const Key('already-collected'),
        width: double.infinity,
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: AppColors.dangerBg,
          border: Border.all(color: AppColors.dangerLine),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              t.field_scan_result_already_collected_title,
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: AppColors.dangerFg,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              text,
              style: const TextStyle(fontSize: 14, color: AppColors.dangerFg),
            ),
            const SizedBox(height: 6),
            Text(
              t.field_receipt_nothingLogged,
              style: const TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w700,
                color: AppColors.dangerFg,
              ),
            ),
          ],
        ),
      ),
      const SizedBox(height: 16),
      _backButton(t),
    ];
  }
}
