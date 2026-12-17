import 'package:flutter/material.dart';

import '../format.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../scan/recipient_view.dart';
import '../scan/scan_service.dart';
import '../theme.dart';
import '../widgets/marks.dart';
import '../widgets/person_photo.dart';

/// The card each scan result opens (ScanDistribution.dc.html): the match card for On the list and At another station,
/// the alert with the person for Not on the list, and the centred red circle for the others. Every refusal says why
/// and what or who is needed.
class ScanResultCard extends StatelessWidget {
  const ScanResultCard({
    super.key,
    required this.outcome,
    required this.dist,
    required this.onOpenFamily,
    required this.onNext,
  });

  final ScanOutcome outcome;
  final DistributionInfo dist;

  /// On the list and At another station: go on to the family screen.
  final VoidCallback onOpenFamily;

  /// Back to the scanner.
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    switch (outcome.result) {
      case 'on_list':
      case 'on_list_other_station':
        return _Match(
          outcome: outcome,
          dist: dist,
          onOpenFamily: onOpenFamily,
          onNext: onNext,
        );
      case 'not_on_list':
        return _NotListed(outcome: outcome, onNext: onNext);
      default:
        return _Blocked(outcome: outcome, onNext: onNext);
    }
  }
}

class _Tick extends StatelessWidget {
  const _Tick({required this.bad, required this.text});
  final bool bad;
  final String text;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      bad
          ? const CrossMark(color: AppColors.red)
          : const TickMark(color: AppColors.navy),
      const SizedBox(width: 8),
      Expanded(
        child: Text(
          text,
          style: Theme.of(context).textTheme.bodyMedium?.copyWith(
            fontSize: 15,
            color: bad ? AppColors.red : AppColors.ink,
          ),
        ),
      ),
    ],
  );
}

class _Primary extends StatelessWidget {
  const _Primary({super.key, required this.text, required this.onPressed});
  final String text;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => FilledButton(
    onPressed: onPressed,
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(52),
      backgroundColor: AppColors.navy,
      foregroundColor: AppColors.cream,
      disabledBackgroundColor: const Color(0xFFD9D4CA),
      disabledForegroundColor: const Color(0xFF4A4F5C),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
    ),
    child: Text(
      text,
      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
    ),
  );
}

class _Secondary extends StatelessWidget {
  const _Secondary({required this.text, required this.onPressed});
  final String text;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => OutlinedButton(
    onPressed: onPressed,
    style: OutlinedButton.styleFrom(
      minimumSize: const Size.fromHeight(48),
      backgroundColor: AppColors.surface,
      foregroundColor: AppColors.ink,
      side: const BorderSide(color: AppColors.divider),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
    ),
    child: Text(
      text,
      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
    ),
  );
}

/// The household line under a name: "TP-GZ-00418 · household of 5".
String householdLine(AppLocalizations t, RecipientView r) =>
    t.field_scan_householdOf(r.ref, r.size);

class _Match extends StatelessWidget {
  const _Match({
    required this.outcome,
    required this.dist,
    required this.onOpenFamily,
    required this.onNext,
  });
  final ScanOutcome outcome;
  final DistributionInfo dist;
  final VoidCallback onOpenFamily;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final r = outcome.recipient!;
    final other = outcome.result == 'on_list_other_station';
    final notes = [
      for (final m in r.mayReceive)
        if (mayReceiveText(t, m) != null) mayReceiveText(t, m)!,
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          key: const Key('result-card'),
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: AppColors.surface,
            border: Border.all(color: AppColors.navy, width: 2),
            borderRadius: BorderRadius.circular(14),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                other
                    ? t.field_scan_result_on_list_other_station_title
                    : t.field_scan_result_on_list_title,
                style: theme.textTheme.labelLarge?.copyWith(
                  color: other ? AppColors.red : AppColors.brass,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  PersonPhoto(bytes: r.collector?.thumbnail),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          r.name,
                          style: theme.textTheme.bodyLarge?.copyWith(
                            fontSize: 18,
                            fontWeight: FontWeight.w700,
                            color: AppColors.navy,
                          ),
                        ),
                        Text(
                          householdLine(t, r),
                          style: theme.textTheme.bodyMedium?.copyWith(
                            fontSize: 14,
                            color: AppColors.slate,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              Text(
                t.field_scan_checkPhoto,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: AppColors.slate,
                ),
              ),
              const SizedBox(height: 14),
              _Tick(bad: false, text: t.field_scan_checks_onList),
              const SizedBox(height: 8),
              _Tick(bad: false, text: t.field_scan_checks_idActive),
              const SizedBox(height: 8),
              _Tick(bad: false, text: t.field_scan_checks_notCollected),
              const SizedBox(height: 8),
              _Tick(
                bad: false,
                text: r.fund == 'zakat'
                    ? t.field_scan_checks_zakat
                    : t.field_scan_checks_sadaqah,
              ),
              if (other) ...[
                const SizedBox(height: 8),
                _Tick(
                  bad: true,
                  text: t.field_scan_checks_otherStation(r.stationName),
                ),
              ],
              if (notes.isNotEmpty) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppColors.warnBg,
                    border: Border.all(color: AppColors.warnLine),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (var i = 0; i < notes.length; i++)
                        Text(
                          notes[i],
                          style: theme.textTheme.bodyMedium?.copyWith(
                            fontSize: 14,
                            color: const Color(0xFF4D3008),
                            fontWeight: i == 0
                                ? FontWeight.w700
                                : FontWeight.w400,
                          ),
                        ),
                    ],
                  ),
                ),
              ],
              if (r.items.isNotEmpty) ...[
                const SizedBox(height: 14),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppColors.tile,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    t.field_scan_give(itemsText(t, r.items, arabic: arabic)),
                    style: theme.textTheme.bodyMedium?.copyWith(fontSize: 15),
                  ),
                ),
              ],
            ],
          ),
        ),
        if (other) ...[
          const SizedBox(height: 12),
          _Banner(
            text: t.field_scan_result_on_list_other_station_text(
              r.name,
              r.stationName,
            ),
          ),
        ],
        const SizedBox(height: 14),
        _Primary(
          key: const Key('open-family'),
          text: t.field_scan_openFamily,
          onPressed: onOpenFamily,
        ),
        const SizedBox(height: 10),
        _Secondary(text: t.field_scan_cancel, onPressed: onNext),
      ],
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: AppColors.warnBg,
      border: Border.all(color: AppColors.warnLine),
      borderRadius: BorderRadius.circular(10),
    ),
    child: Text(
      text,
      style: Theme.of(context).textTheme.bodyMedium
          ?.copyWith(fontSize: 14, color: const Color(0xFF4D3008)),
    ),
  );
}

class _NotListed extends StatelessWidget {
  const _NotListed({required this.outcome, required this.onNext});
  final ScanOutcome outcome;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final r = outcome.recipient;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          liveRegion: true,
          child: Container(
            key: const Key('result-card'),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.dangerBg,
              border: Border.all(color: AppColors.dangerLine),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Padding(
                  padding: EdgeInsets.only(top: 2),
                  child: CrossMark(color: AppColors.red),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        t.field_scan_result_not_on_list_title,
                        style: theme.textTheme.bodyLarge?.copyWith(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                          color: AppColors.red,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        t.field_scan_result_not_on_list_text,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          fontSize: 14,
                          color: const Color(0xFF5C1A0D),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        if (r != null) ...[
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.surface,
              border: Border.all(color: AppColors.line),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Row(
              children: [
                const PersonPhoto(bytes: null),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        r.name,
                        style: theme.textTheme.bodyLarge?.copyWith(
                          fontSize: 18,
                          fontWeight: FontWeight.w700,
                          color: AppColors.navy,
                        ),
                      ),
                      Text(
                        householdLine(t, r),
                        style: theme.textTheme.bodyMedium?.copyWith(
                          fontSize: 14,
                          color: AppColors.slate,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
        if (outcome.source == ScanSource.local) ...[
          const SizedBox(height: 12),
          Text(
            t.field_scan_queuedNote,
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate),
          ),
        ],
        const SizedBox(height: 14),
        _Primary(
          key: const Key('scan-next'),
          text: t.field_scan_backToScanner,
          onPressed: onNext,
        ),
      ],
    );
  }
}

class _Blocked extends StatelessWidget {
  const _Blocked({required this.outcome, required this.onNext});
  final ScanOutcome outcome;
  final VoidCallback onNext;

  (String, String) _texts(AppLocalizations t) {
    final r = outcome.recipient;
    final name = r?.name ?? '';
    final ref = r?.ref ?? '';
    switch (outcome.result) {
      case 'already_collected':
        final p = outcome.previous;
        final at = formatClock(p?.at);
        final full =
            at.isNotEmpty &&
            (p?.station ?? '').isNotEmpty &&
            (p?.staff ?? '').isNotEmpty;
        final text = full
            ? t.field_scan_result_already_collected_full(
                name,
                ref,
                at,
                p!.station!,
                p.staff!,
              )
            : at.isNotEmpty
            ? t.field_scan_result_already_collected_atOnly(name, ref, at)
            : t.field_scan_result_already_collected_none(name, ref);
        return (t.field_scan_result_already_collected_title, text);
      case 'revoked':
        return (
          t.field_scan_result_revoked_title,
          t.field_scan_result_revoked_text,
        );
      case 'not_valid_for_distribution':
        return (
          t.field_scan_result_not_valid_for_distribution_title,
          t.field_scan_result_not_valid_for_distribution_text,
        );
      case 'not_eligible_for_fund':
        return (
          t.field_scan_result_not_eligible_for_fund_title,
          t.field_scan_result_not_eligible_for_fund_text(name, ref),
        );
      default:
        return (
          t.field_scan_result_unknown_token_title,
          t.field_scan_result_unknown_token_text,
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final (title, text) = _texts(t);
    return Column(
      key: const Key('result-card'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 8),
        Center(
          child: Container(
            width: 96,
            height: 96,
            decoration: const BoxDecoration(
              color: AppColors.dangerBg,
              shape: BoxShape.circle,
            ),
            child: const Center(
              child: CrossMark(color: AppColors.red, size: 48),
            ),
          ),
        ),
        const SizedBox(height: 16),
        Semantics(
          liveRegion: true,
          child: Text(
            title,
            textAlign: TextAlign.center,
            style: theme.textTheme.headlineLarge?.copyWith(
              fontSize: 26,
              color: AppColors.red,
            ),
          ),
        ),
        const SizedBox(height: 16),
        Text(
          text,
          textAlign: TextAlign.center,
          style: theme.textTheme.bodyLarge?.copyWith(color: AppColors.slate),
        ),
        if (outcome.result == 'already_collected') ...[
          const SizedBox(height: 16),
          Text(
            t.field_scan_result_already_collected_needsLead,
            textAlign: TextAlign.center,
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate),
          ),
        ],
        if (outcome.source == ScanSource.local) ...[
          const SizedBox(height: 12),
          Text(
            t.field_scan_queuedNote,
            textAlign: TextAlign.center,
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate),
          ),
        ],
        const SizedBox(height: 24),
        _Primary(
          key: const Key('scan-next'),
          text: t.field_scan_next,
          onPressed: onNext,
        ),
      ],
    );
  }
}
