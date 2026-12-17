import 'package:flutter/material.dart';

import '../app.dart';
import '../auth/session.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../scan/lookup_index.dart';
import '../scan/recipient_view.dart';
import '../theme.dart';
import '../widgets/marks.dart';
import '../widgets/mode_banner.dart';
import 'family_screen.dart';

/// "No phone or lost ID? Search manually": finds a family among the downloaded recipients by name (Arabic or Latin),
/// household reference or station, with no connection, and opens the family screen with `method: manual`.
class LookupScreen extends StatefulWidget {
  const LookupScreen({
    super.key,
    required this.session,
    required this.services,
    required this.dist,
    this.stationId,
  });

  final Session session;
  final AppServices services;
  final DistributionInfo dist;
  final String? stationId;

  @override
  State<LookupScreen> createState() => _LookupScreenState();
}

class _LookupScreenState extends State<LookupScreen> {
  LookupIndex? _index;
  bool _loaded = false;
  String _query = '';

  AppServices get _s => widget.services;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final index = await LookupIndex.load(_s.db, widget.dist);
    if (!mounted) return;
    setState(() {
      _index = index;
      _loaded = true;
    });
  }

  Future<void> _open(LookupEntry e) async {
    final view = await RecipientView.local(_s.db, widget.dist, e.id);
    if (view == null || !mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => FamilyScreen(
          session: widget.session,
          services: _s,
          dist: widget.dist,
          recipient: view,
          method: 'manual',
          stationId: widget.stationId,
          openedAt: _s.clock(),
        ),
      ),
    );
    if (mounted) await _load();
  }

  String _statusText(AppLocalizations t, String s) => switch (s) {
    'collected' => t.field_lookup_status_collected,
    'denied' => t.field_lookup_status_denied,
    'absent' => t.field_lookup_status_absent,
    _ => t.field_lookup_status_waiting,
  };

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final index = _index;
    final results = index == null || _query.trim().length < 2
        ? const <LookupEntry>[]
        : index.search(_query);
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.navy,
        foregroundColor: AppColors.cream,
        leading: IconButton(
          tooltip: MaterialLocalizations.of(context).backButtonTooltip,
          onPressed: () => Navigator.of(context).maybePop(),
          icon: const BackChevron(color: AppColors.cream),
        ),
        title: Text(
          t.field_lookup_title,
          style: theme.textTheme.headlineMedium?.copyWith(
            color: AppColors.cream,
          ),
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            ModeBanner(connection: _s.connection),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  if (_loaded && index == null)
                    Text(
                      t.field_lookup_noList,
                      key: const Key('lookup-no-list'),
                      style: theme.textTheme.bodyLarge?.copyWith(
                        color: AppColors.slate,
                      ),
                    )
                  else ...[
                    TextField(
                      key: const Key('lookup-field'),
                      autofocus: false,
                      onChanged: (v) => setState(() => _query = v),
                      decoration: InputDecoration(
                        labelText: t.field_lookup_label,
                        border: const OutlineInputBorder(),
                        filled: true,
                        fillColor: AppColors.surface,
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (_query.trim().length < 2)
                      Text(
                        t.field_lookup_prompt,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: AppColors.slate,
                        ),
                      )
                    else if (results.isEmpty)
                      Text(
                        t.field_lookup_none(_query.trim()),
                        key: const Key('lookup-none'),
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: AppColors.slate,
                        ),
                      )
                    else
                      for (final e in results)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: _Row(
                            entry: e,
                            status: _statusText(t, e.status),
                            onTap: () => _open(e),
                          ),
                        ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.entry, required this.status, required this.onTap});
  final LookupEntry entry;
  final String status;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    return Material(
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        key: Key('lookup-row-${entry.id}'),
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            border: Border.all(color: AppColors.line),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      entry.name,
                      style: theme.textTheme.bodyLarge?.copyWith(
                        fontWeight: FontWeight.w700,
                        color: AppColors.navy,
                      ),
                    ),
                    Text(
                      t.field_lookup_rowSub(entry.ref, entry.size),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: AppColors.slate,
                      ),
                    ),
                    if (entry.stationName.isNotEmpty)
                      Text(
                        t.field_lookup_station(entry.stationName),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: AppColors.slate,
                        ),
                      ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 4,
                ),
                decoration: BoxDecoration(
                  color: entry.status == 'waiting'
                      ? AppColors.infoBg
                      : AppColors.neutralBg,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  status,
                  style: theme.textTheme.labelLarge?.copyWith(
                    fontSize: 12,
                    color: entry.status == 'waiting'
                        ? AppColors.infoFg
                        : AppColors.neutralFg,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
