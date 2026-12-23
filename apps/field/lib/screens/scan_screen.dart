import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../app.dart';
import '../auth/session.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../scan/classify.dart';
import '../scan/scan_service.dart';
import '../scan/token.dart';
import '../sync/distribution_list.dart' show dayOf;
import '../theme.dart';
import '../widgets/latin_digits.dart';
import '../widgets/marks.dart';
import '../widgets/mode_banner.dart';
import '../widgets/notice_banner.dart';
import 'family_screen.dart';
import 'lookup_screen.dart';
import 'scan_result_card.dart';

/// The scan screen of one downloaded distribution (ScanDistribution.dc.html): the count and progress, the camera, a
/// typed-token field, the station picker when there are several stations, the result card of each scan, and the
/// way to the manual search. It pulls the changes feed each time it is entered and each time the user comes back to it.
class ScanScreen extends StatefulWidget {
  const ScanScreen({
    super.key,
    required this.session,
    required this.services,
    required this.distributionId,
  });

  final Session session;
  final AppServices services;
  final String distributionId;

  @override
  State<ScanScreen> createState() => _ScanScreenState();
}

class _ScanScreenState extends State<ScanScreen> {
  DistributionInfo? _dist;
  bool _loaded = false;
  int _collected = 0;
  int _total = 0;
  String? _stationId;
  final _token = TextEditingController();
  bool _busy = false;
  bool _cameraUnavailable = false;
  String _lastHash = '';
  ScanOutcome? _outcome;
  String? _error;
  HubGap? _hubGap;

  AppServices get _s => widget.services;

  @override
  void initState() {
    super.initState();
    _s.puller.revision.addListener(_reloadCounts);
    _enter();
  }

  @override
  void dispose() {
    _s.puller.revision.removeListener(_reloadCounts);
    _token.dispose();
    super.dispose();
  }

  Future<void> _enter() async {
    final dist = await DistributionInfo.load(_s.db, widget.distributionId);
    if (!mounted) return;
    setState(() {
      _dist = dist;
      // With several stations nothing is chosen for the person: a scan is judged against the station they pick (see [_submit]).
      _stationId = null;
      _loaded = true;
    });
    await _reloadCounts();
    await _pull();
  }

  /// The explicit pull of plan call 15: on entering and on every return to this screen.
  Future<void> _pull() async {
    await _s.pullNow();
    await _reloadCounts();
  }

  Future<void> _reloadCounts() async {
    final facts = await ScanFacts.factsForPackage(_s.db, widget.distributionId);
    final row = await DistributionInfo.activePackage(
      _s.db,
      widget.distributionId,
    );
    if (!mounted) return;
    setState(() {
      _hubGap = row == null
          ? null
          : HubGap.of(jsonDecode(row.manifestJson) as Map, _s.clock());
      final live = facts.values.where((f) => f.status != 'removed');
      _total = live.length;
      _collected = live.where((f) => f.status == 'collected').length;
    });
  }

  ScanService get _service => ScanService(
    db: _s.db,
    api: _s.api,
    ownerUserId: widget.session.userId,
    ownerName: widget.session.name,
    countryId: _dist?.countryId ?? widget.session.countryId,
    countryCode: widget.session.countryCode,
    clock: _s.clock,
    onReachable: _s.connection.report,
    checkHub: _s.hub.check,
  );

  Future<void> _submit(String raw) async {
    final dist = _dist;
    final country = _dist?.countryId ?? widget.session.countryId;
    final value = raw.trim();
    if (country == null || value.isEmpty || _busy) return;
    final t = AppLocalizations.of(context);
    if (dist == null) {
      // The package is gone from the phone: nothing to check a card against.
      setState(() => _error = t.field_scan_noList);
      return;
    }
    if (dist.stations.length > 1 && _stationId == null) {
      // Not scanned, and not remembered as sent, so the same card scans again once a station is chosen.
      setState(() => _error = t.field_scan_pickStation);
      return;
    }
    _lastHash = hashToken(extractToken(value));
    _token.clear();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final outcome = await _service.scan(
        dist: dist,
        countryId: country,
        raw: value,
        stationId: _stationId,
      );
      if (!mounted) return;
      setState(() {
        _outcome = outcome;
      });
    } on HeldTrustOffline {
      if (mounted) setState(() => _error = t.field_scan_heldTrustOnline);
    } on NoLocalList {
      if (mounted) setState(() => _error = t.field_scan_noList);
    } on ApiError catch (e) {
      final text = knownErrorText(t, e) ?? t.common_error;
      if (mounted) setState(() => _error = text);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _back() async {
    setState(() {
      _outcome = null;
      _error = null;
      _lastHash = '';
    });
    await _pull();
  }

  Future<void> _openFamily() async {
    final outcome = _outcome;
    final dist = _dist;
    if (outcome == null || dist == null || outcome.recipient == null) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => FamilyScreen(
          session: widget.session,
          services: _s,
          dist: dist,
          recipient: outcome.recipient!,
          method: 'scan',
          tokenHash: outcome.tokenHash,
          stationId: _stationId,
          openedAt: _s.clock(),
        ),
      ),
    );
    if (mounted) await _back();
  }

  Future<void> _openLookup() async {
    final dist = _dist;
    if (dist == null) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => LookupScreen(
          session: widget.session,
          services: _s,
          dist: dist,
          stationId: _stationId,
        ),
      ),
    );
    if (mounted) await _pull();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final dist = _dist;
    final pct = _total == 0 ? 0.0 : (_collected / _total).clamp(0.0, 1.0);
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Container(
              color: AppColors.navy,
              padding: const EdgeInsets.fromLTRB(8, 10, 20, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      IconButton(
                        tooltip: MaterialLocalizations.of(context)
                            .backButtonTooltip,
                        onPressed: () => Navigator.of(context).maybePop(),
                        icon: const BackChevron(color: AppColors.cream),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              Localizations.localeOf(context).languageCode ==
                                      'ar'
                                  ? t.field_scan_eyebrow
                                  : t.field_scan_eyebrow.toUpperCase(),
                              style: TextStyle(
                                fontFamily:
                                    Localizations.localeOf(context)
                                            .languageCode ==
                                        'ar'
                                    ? AppFonts.arabic
                                    : AppFonts.label,
                                fontSize: 12,
                                letterSpacing: 12 * 0.12,
                                color: AppColors.gold,
                              ),
                            ),
                            Text(
                              dist?.title ?? (_loaded ? '' : t.common_loading),
                              style: theme.textTheme.bodyLarge?.copyWith(
                                color: AppColors.cream,
                                fontWeight: FontWeight.w700,
                                fontSize: 17,
                              ),
                            ),
                          ],
                        ),
                      ),
                      Semantics(
                        label: t.field_scan_progress(_collected, _total),
                        child: Directionality(
                          textDirection: TextDirection.ltr,
                          child: Text.rich(
                            key: const Key('count'),
                            TextSpan(
                              text: '$_collected',
                              style: TextStyle(
                                fontFamily: AppFonts.latinHead,
                                fontWeight: FontWeight.w800,
                                fontSize: 22,
                                color: AppColors.cream,
                              ),
                              children: [
                                TextSpan(
                                  text: ' / $_total',
                                  style: const TextStyle(
                                    fontSize: 14,
                                    fontWeight: FontWeight.w600,
                                    color: Color(0xFFE6DCCB),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Padding(
                    padding: const EdgeInsetsDirectional.only(start: 12),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(999),
                      child: LinearProgressIndicator(
                        value: pct,
                        minHeight: 6,
                        color: AppColors.gold,
                        backgroundColor: AppColors.cream.withValues(alpha: 0.2),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            ModeBanner(connection: _s.connection),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.all(20),
                children: [
                  if (_outcome == null)
                    ..._scanBody(context, t, theme)
                  else if (dist != null)
                    ScanResultCard(
                      outcome: _outcome!,
                      dist: dist,
                      onOpenFamily: _openFamily,
                      onNext: _back,
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _scanBody(
    BuildContext context,
    AppLocalizations t,
    ThemeData theme,
  ) {
    final dist = _dist;
    return [
      if (_hubGap case final gap?) ...[
        NoticeBanner(key: const Key('hub-gap'), text: gap.text(t)),
        const SizedBox(height: 12),
      ],
      if (dist != null && dist.date.compareTo(dayOf(_s.clock())) > 0) ...[
        NoticeBanner(
          key: const Key('not-started'),
          text: t.field_scan_notStarted(isolatedDate(dist.date)),
        ),
        const SizedBox(height: 12),
      ],
      if (dist != null && dist.stations.length > 1) ...[
        DropdownButtonFormField<String>(
          key: const Key('station-picker'),
          initialValue: _stationId,
          hint: Text(t.field_scan_yourStation),
          isExpanded: true,
          icon: const DownChevron(),
          decoration: InputDecoration(
            labelText: t.field_scan_yourStation,
            border: const OutlineInputBorder(),
          ),
          items: [
            for (final s in dist.stations)
              DropdownMenuItem(value: s.id, child: Text(s.name)),
          ],
          onChanged: (v) => setState(() {
            _stationId = v;
            _error = null;
          }),
        ),
        const SizedBox(height: 12),
      ],
      Container(
        height: 330,
        decoration: BoxDecoration(
          color: const Color(0xFF0B1027),
          borderRadius: BorderRadius.circular(16),
        ),
        clipBehavior: Clip.antiAlias,
        child: Stack(
          alignment: Alignment.center,
          children: [
            if (!_cameraUnavailable)
              Positioned.fill(
                child: _s.camera.view(
                  onCode: (raw) {
                    if (hashToken(extractToken(raw)) != _lastHash) {
                      unawaited(_submit(raw));
                    }
                  },
                  onUnavailable: () {
                    if (mounted) setState(() => _cameraUnavailable = true);
                  },
                ),
              ),
            IgnorePointer(
              child: Container(
                width: 210,
                height: 210,
                decoration: BoxDecoration(
                  border: Border.all(color: AppColors.gold, width: 3),
                  borderRadius: BorderRadius.circular(18),
                ),
              ),
            ),
            Positioned(
              bottom: 14,
              left: 12,
              right: 12,
              child: Text(
                _cameraUnavailable
                    ? t.field_scan_cameraDenied
                    : t.field_scan_pointCamera,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.cream,
                  fontSize: 14,
                ),
              ),
            ),
          ],
        ),
      ),
      const SizedBox(height: 12),
      TextField(
        key: const Key('token-field'),
        controller: _token,
        textDirection: TextDirection.ltr,
        autocorrect: false,
        enableSuggestions: false,
        textInputAction: TextInputAction.search,
        onSubmitted: _submit,
        decoration: InputDecoration(
          labelText: t.field_scan_tokenLabel,
          helperText: t.field_scan_tokenHint,
          helperMaxLines: 2,
          border: const OutlineInputBorder(),
          filled: true,
          fillColor: AppColors.surface,
        ),
      ),
      const SizedBox(height: 12),
      FilledButton(
        key: const Key('look-up'),
        onPressed: _busy ? null : () => _submit(_token.text),
        style: FilledButton.styleFrom(
          minimumSize: const Size.fromHeight(52),
          backgroundColor: AppColors.navy,
          foregroundColor: AppColors.cream,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(10),
          ),
        ),
        child: Text(
          _busy ? t.field_scan_looking : t.field_scan_lookUp,
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
        ),
      ),
      if (_error != null) ...[
        const SizedBox(height: 12),
        Semantics(
          liveRegion: true,
          child: Container(
            key: const Key('scan-error'),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.dangerBg,
              border: Border.all(color: AppColors.dangerLine),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Text(
              _error!,
              style: theme.textTheme.labelLarge?.copyWith(
                color: AppColors.dangerFg,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ),
      ],
      const SizedBox(height: 8),
      TextButton(
        key: const Key('manual-search'),
        onPressed: _openLookup,
        style: TextButton.styleFrom(
          minimumSize: const Size.fromHeight(44),
          foregroundColor: AppColors.navy,
        ),
        child: Text(
          t.field_scan_manualLink,
          style: const TextStyle(fontWeight: FontWeight.w600),
        ),
      ),
    ];
  }
}
