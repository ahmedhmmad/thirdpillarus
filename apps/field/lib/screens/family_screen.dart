import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/errors.dart';
import '../app.dart';
import '../auth/session.dart';
import '../format.dart';
import '../handover/handover_request.dart';
import '../l10n/app_localizations.dart';
import '../scan/classify.dart';
import '../scan/distribution_info.dart';
import '../scan/lookup_index.dart';
import '../scan/recipient_view.dart';
import '../theme.dart';
import '../widgets/latin_digits.dart';
import '../widgets/marks.dart';
import '../widgets/mode_banner.dart';
import '../widgets/notice_dialog.dart';
import '../widgets/person_photo.dart';
import 'assistance_screen.dart';
import 'receipt_screen.dart' show OpenAttemptNote;

const denyReasonCodes = [
  'outside_area',
  'not_enrolled',
  'not_zakat_eligible',
  'photo_mismatch',
  'similar_aid_this_month',
  'other',
];

String denyReasonLabel(AppLocalizations t, String code) => switch (code) {
  'outside_area' => t.field_deny_outside_area,
  'not_enrolled' => t.field_deny_not_enrolled,
  'not_zakat_eligible' => t.field_deny_not_zakat_eligible,
  'photo_mismatch' => t.field_deny_photo_mismatch,
  'similar_aid_this_month' => t.field_deny_similar_aid_this_month,
  _ => t.field_deny_other,
};

String roleLabel(AppLocalizations t, String role) => switch (role) {
  'head' => t.field_family_role_head,
  'spouse' => t.field_family_role_spouse,
  'child' => t.field_family_role_child,
  'other_child' => t.field_family_role_other_child,
  'parent' => t.field_family_role_parent,
  'sibling' => t.field_family_role_sibling,
  'other_adult' => t.field_family_role_other_adult,
  _ => role,
};

/// The server and the hub take 500 characters, counted as Dart's `length`; the `maxLength` of a field counts an emoji or a
/// letter with its marks as one. Nothing is cut later, unseen.
class _ReasonLimit extends TextInputFormatter {
  const _ReasonLimit();
  static const max = 500;

  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    if (newValue.text.length <= max) return newValue;
    final kept = StringBuffer();
    for (final c in newValue.text.characters) {
      if (kept.length + c.length > max) break;
      kept.write(c);
    }
    return TextEditingValue(
      text: '$kept',
      selection: TextSelection.collapsed(offset: kept.length),
    );
  }
}

/// The family at the table (ProfileMobile.dc.html): the photo of the person collecting, which must be opened before
/// Confirm works, the "may receive" notes for zakat, the Confirm button that starts the handover, and the Absent and
/// Denied marks (online only). Opened from a scan (`method: scan`) or from the manual search (`manual`, no card).
class FamilyScreen extends StatefulWidget {
  const FamilyScreen({
    super.key,
    required this.session,
    required this.services,
    required this.dist,
    required this.recipient,
    required this.method,
    required this.openedAt,
    this.tokenHash,
    this.stationId,
  });

  final Session session;
  final AppServices services;
  final DistributionInfo dist;
  final RecipientView recipient;

  /// `scan` or `manual`.
  final String method;
  final DateTime openedAt;

  /// SHA-256 of the scanned token (scan only).
  final String? tokenHash;

  /// The station the staff member works at (set when the distribution has several).
  final String? stationId;

  @override
  State<FamilyScreen> createState() => _FamilyScreenState();
}

class _FamilyScreenState extends State<FamilyScreen> {
  bool _viewed = false;
  bool _identity = false;
  final _reason = TextEditingController();
  bool _denying = false;
  String? _denyCode;
  bool _busy = false;
  bool _markFailed = false;
  (String, String)? _marked;

  /// This person already tried to save this family and has no answer: Confirm leads to finishing that one.
  bool _open = false;

  AppServices get _s => widget.services;
  RecipientView get _r => widget.recipient;
  late final _program = assistanceProgram(_s.db, widget.dist.id);

  @override
  void initState() {
    super.initState();
    _loadOpen();
  }

  Future<void> _loadOpen() async {
    final open = await _s.db.openAttempts(
      widget.session.userId,
      distributionId: widget.dist.id,
      recipientId: _r.id,
    );
    if (mounted) setState(() => _open = open.isNotEmpty);
  }

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  bool get _hasPhoto => _r.collector?.thumbnail != null;
  bool get _otherStation =>
      widget.stationId != null &&
      _r.stationId != null &&
      widget.stationId != _r.stationId;

  /// Why nothing can be handed over, as the status of this family says: null when it can.
  String? _blockedBy() {
    final facts = RecipientFacts(
      id: _r.id,
      stationId: _r.stationId ?? '',
      status: _r.status,
      fundRule: _r.fund == null ? 'zakat_only' : 'zakat_and_sadaqah',
      eligibleForFund: _r.fund == 'zakat',
    );
    final code = classifyRecipient(facts);
    // "Collected" may be that very save: it is finished here, and the server decides.
    if (code == 'already_collected' && _open) return null;
    return code == 'on_list' ? null : code;
  }

  bool get _heldOffline =>
      widget.dist.requiresConnection && _s.connection.online != true;

  bool get _canConfirm =>
      !_heldOffline &&
      _blockedBy() == null &&
      _r.collector != null &&
      (_hasPhoto ? _viewed : _identity) &&
      (!_otherStation || _open || _reason.text.trim().isNotEmpty);

  Future<void> _openPhoto() async {
    setState(() => _viewed = true);
    final bytes = _r.collector?.thumbnail;
    if (bytes == null) return;
    final t = AppLocalizations.of(context);
    await showDialog<void>(
      context: context,
      builder: (context) => Dialog(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.all(12),
              child: Image.memory(
                bytes,
                key: const Key('photo-large'),
                fit: BoxFit.contain,
                width: 280,
                height: 340,
              ),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(t.field_family_photoClose),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _confirm() async {
    final c = _r.collector;
    if (c == null) return;
    final stationName = widget.dist.stationName(
      widget.stationId ?? _r.stationId,
    );
    final started = await _s.beginHandover(
      context,
      HandoverRequest(
        distributionId: widget.dist.id,
        countryId: widget.dist.countryId ?? widget.session.countryId ?? '',
        countryCode: widget.session.countryCode,
        recipient: _r,
        collectedByPersonId: c.id,
        method: widget.method,
        online: _s.connection.online == true,
        deviceTime: _s.clock(),
        staffName: widget.session.name,
        ownerUserId: widget.session.userId,
        stationId: widget.stationId,
        stationName: stationName,
        otherStationReason: _otherStation ? _reason.text.trim() : null,
        tokenHash: widget.tokenHash,
        heldTrust: widget.dist.heldTrust,
        heldReview: widget.dist.heldReview,
      ),
    );
    if (!mounted) return;
    if (!started) {
      setState(() {});
      return;
    }
    // The receipt step recorded a handover (or learned the family had already collected): this family is done, back to the
    // scanner for the next one.
    final now = await RecipientView.local(_s.db, widget.dist, _r.id);
    await _loadOpen();
    if (mounted && !_open && now?.status == 'collected') {
      Navigator.of(context).pop();
    }
  }

  Future<void> _mark(String status, {String? reason}) async {
    final t = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _markFailed = false;
    });
    try {
      await _s.api.post(
        '/api/distributions/${widget.dist.id}/marks',
        body: {'recipientId': _r.id, 'status': status, 'reason': ?reason},
        headers: {
          'x-country-id':
              widget.dist.countryId ?? widget.session.countryId ?? '',
        },
      );
      _s.connection.report(true);
      if (!mounted) return;
      final time = formatClock(_s.clock().toIso8601String());
      setState(() {
        _denying = false;
        _marked = status == 'absent'
            ? (
                t.field_family_markedAbsent,
                t.field_family_markedAbsentText(
                  time,
                  isolatedDate(widget.dist.lastDay),
                ),
              )
            : (
                t.field_family_markedDenied,
                t.field_family_markedDeniedText(
                  denyReasonLabel(t, reason ?? 'other'),
                  time,
                ),
              );
      });
    } on ApiUnreachable {
      _s.connection.report(false);
      // Denied and not-present marks need the server: say so, and that nothing was saved.
      if (mounted) {
        setState(() => _markFailed = true);
        unawaited(showNotice(context, t.field_family_markOffline));
      }
    } on ApiError catch (e) {
      if (mounted) {
        setState(() => _markFailed = true);
        unawaited(showNotice(context, errorText(context, e)));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final blocked = _blockedBy();
    final notes = [
      for (final m in _r.mayReceive)
        if (mayReceiveText(t, m) != null) mayReceiveText(t, m)!,
    ];
    final collector = _r.collector;
    final opened = formatClock(widget.openedAt.toIso8601String());

    return Scaffold(
      body: SafeArea(
        child: ListenableBuilder(
          listenable: _s.connection,
          builder: (context, _) {
            final online = _s.connection.online == true;
            return Column(
              children: [
                Container(
                  color: AppColors.navy,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 6,
                  ),
                  child: Row(
                    children: [
                      IconButton(
                        key: const Key('family-back'),
                        tooltip: MaterialLocalizations.of(context)
                            .backButtonTooltip,
                        onPressed: () => Navigator.of(context).maybePop(),
                        icon: const BackChevron(color: AppColors.cream),
                      ),
                      Expanded(
                        child: Text(
                          t.app_name,
                          style: theme.textTheme.headlineMedium?.copyWith(
                            color: AppColors.cream,
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsetsDirectional.only(end: 8),
                        child: Text(
                          widget.session.name,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: const Color(0xFFE6DCCB),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  width: double.infinity,
                  color: AppColors.infoBg,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 8,
                  ),
                  child: Text(
                    widget.method == 'scan'
                        ? t.field_family_openedByScan(opened)
                        : t.field_family_openedBySearch(opened),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: AppColors.infoFg,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                ModeBanner(connection: _s.connection),
                Expanded(
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(14, 14, 14, 28),
                    children: [
                      _personCard(context, t, theme, collector),
                      const SizedBox(height: 14),
                      if (blocked == null)
                        _note(
                          context,
                          t.field_family_checkNote,
                          bold: true,
                          key: const Key('check-note'),
                        ),
                      if (blocked == null) const SizedBox(height: 14),
                      _distributionCard(
                        context,
                        t,
                        theme,
                        arabic,
                        online,
                        blocked,
                        notes,
                      ),
                      const SizedBox(height: 14),
                      _members(t, theme),
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _note(
    BuildContext context,
    String text, {
    bool bold = false,
    Key? key,
  }) => Container(
    key: key,
    width: double.infinity,
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: BoxDecoration(
      color: AppColors.warnBg,
      border: Border.all(color: AppColors.warnLine),
      borderRadius: BorderRadius.circular(10),
    ),
    child: Text(
      text,
      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
        fontSize: 14,
        color: const Color(0xFF4D3008),
        fontWeight: bold ? FontWeight.w600 : FontWeight.w400,
      ),
    ),
  );

  Widget _badge(AppLocalizations t) {
    final zakat = _r.fund == 'zakat';
    final none = _r.fund == null;
    final fg = none ? AppColors.red : AppColors.successStrongFg;
    final bg = none ? AppColors.dangerBg : AppColors.successStrongBg;
    final line = none ? AppColors.red : AppColors.successStrongLine;
    final label = zakat
        ? t.field_family_zakatEligible
        : none
        ? t.field_family_zakatNotEligible
        : t.field_family_sadaqah;
    return Container(
      key: const Key('fund-badge'),
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
      decoration: BoxDecoration(
        color: zakat || none ? bg : AppColors.neutralBg,
        border: Border.all(
          color: zakat || none ? line : AppColors.neutralFg,
          width: 1.5,
        ),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (zakat || none) ...[
            Text(
              '${t.field_family_zakat} ·',
              style: TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w700,
                color: fg,
              ),
            ),
            const SizedBox(width: 4),
            zakat
                ? TickMark(color: fg, size: 11, stroke: 3)
                : CrossMark(color: fg, size: 11, stroke: 3),
            const SizedBox(width: 3),
          ],
          Text(
            label,
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w800,
              color: zakat || none ? fg : AppColors.neutralFg,
            ),
          ),
        ],
      ),
    );
  }

  Widget _personCard(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    PersonInfo? collector,
  ) {
    final role = collector == null ? '' : roleLabel(t, collector.role);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              InkWell(
                key: const Key('family-photo'),
                onTap: _hasPhoto ? _openPhoto : null,
                borderRadius: BorderRadius.circular(10),
                child: PersonPhoto(
                  bytes: collector?.thumbnail,
                  width: 84,
                  height: 100,
                  radius: 10,
                  label: _hasPhoto ? t.field_family_photoOpen : null,
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      collector?.name ?? _r.name,
                      style: theme.textTheme.headlineLarge?.copyWith(
                        fontSize: 21,
                        color: AppColors.navy,
                        height: 1.1,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      [_r.ref, role].where((e) => e.isNotEmpty).join(' · '),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: AppColors.slate,
                      ),
                    ),
                    const SizedBox(height: 4),
                    _badge(t),
                  ],
                ),
              ),
            ],
          ),
          if (_hasPhoto)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                t.field_family_photoOpen,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.navy,
                  fontWeight: FontWeight.w600,
                ),
              ),
            )
          else
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                t.field_family_noPhoto,
                key: const Key('no-photo'),
                style: theme.textTheme.labelLarge?.copyWith(
                  color: AppColors.warnFg,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _distributionCard(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
    bool arabic,
    bool online,
    String? blocked,
    List<String> notes,
  ) {
    final dist = widget.dist;
    final sub = [
      dist.locationName,
      if (_r.stationName.isNotEmpty) _r.stationName,
    ].where((e) => e.isNotEmpty).join(' · ');
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.navy, width: 2),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            arabic ? t.field_family_today : t.field_family_today.toUpperCase(),
            style: TextStyle(
              fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
              fontSize: 12,
              letterSpacing: arabic ? 0 : 12 * 0.12,
              color: AppColors.brass,
            ),
          ),
          Text(
            dist.title,
            style: theme.textTheme.headlineLarge?.copyWith(
              fontSize: 19,
              color: AppColors.navy,
            ),
          ),
          if (sub.isNotEmpty)
            Text(
              sub,
              style: theme.textTheme.bodyMedium?.copyWith(
                fontSize: 14,
                color: AppColors.slate,
              ),
            ),
          if (_r.items.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              t.field_scan_give(itemsText(t, _r.items, arabic: arabic)),
              style: theme.textTheme.bodyMedium,
            ),
          ],
          if (notes.isNotEmpty) ...[
            const SizedBox(height: 12),
            Container(
              key: const Key('may-receive'),
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFFFBF3E6),
                border: Border.all(color: const Color(0xFFC98A2E), width: 2),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (var i = 0; i < notes.length; i++)
                    Text(
                      notes[i],
                      style: theme.textTheme.bodyMedium?.copyWith(
                        fontSize: 13,
                        color: const Color(0xFF4D3008),
                        fontWeight: i == 0 ? FontWeight.w800 : FontWeight.w400,
                      ),
                    ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 12),
          if (blocked != null)
            _blockedNote(context, t, blocked)
          else if (_marked != null)
            _markedCard(t, theme)
          else ...[
            if (_r.collector == null)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _note(context, t.field_family_noCollector),
              ),
            if (_open) ...[
              OpenAttemptNote(t.field_receipt_openAttempt),
              const SizedBox(height: 10),
            ] else if (_otherStation) ...[
              Text(
                t.field_scan_result_on_list_other_station_text(
                  _r.name,
                  _r.stationName,
                ),
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.red,
                ),
              ),
              const SizedBox(height: 8),
              TextField(
                key: const Key('station-reason'),
                controller: _reason,
                onChanged: (_) => setState(() {}),
                maxLines: null,
                keyboardType: TextInputType.text,
                inputFormatters: const [_ReasonLimit()],
                decoration: InputDecoration(
                  labelText: t.field_family_stationReason,
                  counterText: '${_reason.text.length}/${_ReasonLimit.max}',
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
            ],
            if (!_hasPhoto && _r.collector != null)
              Material(
                color: Colors.transparent,
                child: CheckboxListTile(
                  key: const Key('identity-check'),
                  value: _identity,
                  onChanged: (v) => setState(() => _identity = v ?? false),
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  title: Text(t.field_family_identity),
                ),
              ),
            _confirmButton(t),
            if (widget.dist.heldTrust &&
                widget.dist.heldReview &&
                _s.connection.online != true)
              Text(t.field_scan_heldReview),
            if (!widget.dist.heldTrust && _r.people.isNotEmpty)
              FutureBuilder<String?>(
                future: _program,
                builder: (context, state) {
                  final program = state.data;
                  if (program == null) return const SizedBox.shrink();
                  return TextButton.icon(
                    style: TextButton.styleFrom(
                      minimumSize: const Size.fromHeight(48),
                    ),
                    onPressed: _busy
                        ? null
                        : () => Navigator.of(context).push(
                            MaterialPageRoute<void>(
                              builder: (_) => AssistanceScreen(
                                services: _s,
                                session: widget.session,
                                dist: widget.dist,
                                recipient: _r,
                                programId: program,
                              ),
                            ),
                          ),
                    icon: const Icon(Icons.note_add_outlined),
                    label: Text(t.field_assistanceLog_title),
                  );
                },
              ),
            if (_heldOffline)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  t.field_scan_heldTrustOnline,
                  key: const Key('held-trust-online'),
                  style: theme.textTheme.labelLarge?.copyWith(
                    color: AppColors.dangerFg,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            if (!_canConfirm && _r.collector != null && !_heldOffline)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  key: const Key('confirm-hint'),
                  !(_hasPhoto ? _viewed : _identity)
                      ? (_hasPhoto
                            ? t.field_family_photoMustOpen
                            : t.field_family_identityNeeded)
                      : t.field_family_stationReasonNeeded,
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.slate,
                  ),
                ),
              ),
            const SizedBox(height: 12),
            if (_denying)
              _denyForm(t)
            else
              Row(
                children: [
                  Expanded(
                    child: _markButton(
                      key: const Key('mark-denied'),
                      text: t.field_family_aidDenied,
                      color: AppColors.red,
                      enabled: online && !_busy,
                      onPressed: () => setState(() => _denying = true),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: _markButton(
                      key: const Key('mark-absent'),
                      text: t.field_family_notPresent,
                      color: AppColors.ink2,
                      enabled: online && !_busy,
                      onPressed: () => _mark('absent'),
                    ),
                  ),
                ],
              ),
            if (!online)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  t.field_family_markOnlineOnly,
                  key: const Key('mark-online-only'),
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: AppColors.slate,
                  ),
                ),
              ),
            if (_markFailed)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  t.field_family_markFailed,
                  style: theme.textTheme.labelLarge?.copyWith(
                    color: AppColors.dangerFg,
                  ),
                ),
              ),
          ],
        ],
      ),
    );
  }

  Widget _confirmButton(AppLocalizations t) => FilledButton(
    key: const Key('confirm'),
    onPressed: _canConfirm ? _confirm : null,
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(60),
      backgroundColor: AppColors.navy,
      foregroundColor: AppColors.cream,
      disabledBackgroundColor: const Color(0xFFD9D4CA),
      disabledForegroundColor: const Color(0xFF4A4F5C),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    ),
    child: Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        TickMark(
          color: _canConfirm ? AppColors.cream : const Color(0xFF4A4F5C),
          size: 22,
        ),
        const SizedBox(width: 8),
        Flexible(
          child: Text(
            t.field_family_confirm,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
          ),
        ),
      ],
    ),
  );

  Widget _markButton({
    required Key key,
    required String text,
    required Color color,
    required bool enabled,
    required VoidCallback onPressed,
  }) => OutlinedButton(
    key: key,
    onPressed: enabled ? onPressed : null,
    style: OutlinedButton.styleFrom(
      minimumSize: const Size.fromHeight(50),
      foregroundColor: color,
      backgroundColor: AppColors.surface,
      side: BorderSide(
        color: color == AppColors.red ? AppColors.red : AppColors.divider,
      ),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    ),
    child: Text(
      text,
      textAlign: TextAlign.center,
      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
    ),
  );

  Widget _denyForm(AppLocalizations t) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: AppColors.dangerBg,
      borderRadius: BorderRadius.circular(10),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          t.field_family_denyReason,
          style: const TextStyle(
            fontWeight: FontWeight.w700,
            color: AppColors.red,
          ),
        ),
        const SizedBox(height: 6),
        DropdownButtonFormField<String>(
          key: const Key('deny-reason'),
          initialValue: _denyCode,
          isExpanded: true,
          icon: const DownChevron(),
          hint: Text(t.field_family_choose),
          decoration: const InputDecoration(
            filled: true,
            fillColor: AppColors.surface,
            border: OutlineInputBorder(),
          ),
          items: [
            for (final c in denyReasonCodes)
              DropdownMenuItem(value: c, child: Text(denyReasonLabel(t, c))),
          ],
          onChanged: (v) => setState(() => _denyCode = v),
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            Expanded(
              child: FilledButton(
                key: const Key('confirm-denial'),
                onPressed: _denyCode == null || _busy
                    ? null
                    : () => _mark('denied', reason: _denyCode),
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                  backgroundColor: AppColors.red,
                  foregroundColor: Colors.white,
                  disabledBackgroundColor: const Color(0xFFD9D4CA),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
                child: Text(t.field_family_confirmDenial),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: OutlinedButton(
                onPressed: () => setState(() {
                  _denying = false;
                  _denyCode = null;
                }),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                  backgroundColor: AppColors.surface,
                  foregroundColor: AppColors.ink,
                  side: const BorderSide(color: AppColors.divider),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
                child: Text(t.field_family_cancelDeny),
              ),
            ),
          ],
        ),
      ],
    ),
  );

  Widget _markedCard(AppLocalizations t, ThemeData theme) {
    final denied = _marked!.$1 == t.field_family_markedDenied;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          liveRegion: true,
          child: Container(
            key: const Key('marked'),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: denied ? AppColors.dangerBg : const Color(0xFFF4F1EA),
              border: Border.all(
                color: denied ? AppColors.red : const Color(0xFFB9B0A0),
                width: 2,
              ),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _marked!.$1,
                  style: TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w800,
                    color: denied ? AppColors.red : AppColors.ink2,
                  ),
                ),
                Text(
                  _marked!.$2,
                  style: TextStyle(
                    fontSize: 14,
                    color: denied ? AppColors.red : AppColors.ink2,
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        FilledButton(
          key: const Key('scan-next-family'),
          onPressed: () => Navigator.of(context).maybePop(),
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(52),
            backgroundColor: AppColors.navy,
            foregroundColor: AppColors.cream,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
          child: Text(
            t.field_family_scanNext,
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
          ),
        ),
      ],
    );
  }

  Widget _blockedNote(BuildContext context, AppLocalizations t, String code) {
    final text = switch (code) {
      'already_collected' => t.field_scan_result_already_collected_none(
        _r.name,
        _r.ref,
      ),
      'not_eligible_for_fund' => t.field_scan_result_not_eligible_for_fund_text(
        _r.name,
        _r.ref,
      ),
      _ => t.field_family_notWaiting_removed,
    };
    return Container(
      key: const Key('blocked'),
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.dangerBg,
        border: Border.all(color: AppColors.dangerLine),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        text,
        style: Theme.of(context).textTheme.bodyMedium
            ?.copyWith(color: AppColors.red),
      ),
    );
  }

  Widget _members(AppLocalizations t, ThemeData theme) {
    if (_r.people.isEmpty) return const SizedBox.shrink();
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            t.field_family_members(_r.people.length),
            style: theme.textTheme.bodyLarge?.copyWith(
              fontWeight: FontWeight.w800,
              color: AppColors.navy,
            ),
          ),
          for (final p in _r.people)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.only(top: 8),
              decoration: const BoxDecoration(
                border: Border(top: BorderSide(color: AppColors.lineSoft)),
              ),
              child: Text(
                t.field_family_member(p.name, roleLabel(t, p.role)),
                style: theme.textTheme.bodyMedium?.copyWith(fontSize: 14),
              ),
            ),
        ],
      ),
    );
  }
}
