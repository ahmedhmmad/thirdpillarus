import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../app.dart';
import '../auth/session.dart';
import '../auth/sign_in.dart' show SignInCancelled;
import '../data/db.dart';
import '../env.dart';
import '../intake/draft_store.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../sync/connection.dart';
import '../sync/distribution_list.dart';
import '../sync/downloader.dart';
import '../sync/hub_decisions.dart' show pendingHandovers;
import '../theme.dart';
import '../widgets/latin_digits.dart';
import '../widgets/notice_banner.dart';
import '../widgets/notice_dialog.dart';
import 'country_picker.dart';
import 'intake/intake_home_screen.dart';
import 'intake/parts.dart';
import 'queue_screen.dart';
import 'scan_screen.dart';
import 'sign_in_screen.dart' show signInErrorText;
import 'sign_out_flow.dart';
import 'supervisor_pin.dart';

/// Today's and upcoming distributions with their download state (mockup gap: built from the rows of the web
/// DistributionsList: a white card per distribution on the cream page, status pill, progress bar, navy button).
/// Online it lists what the server says; offline it lists what is on the phone. A banner says when a downloaded
/// package is more than 24 hours old.
class DistributionsScreen extends StatefulWidget {
  const DistributionsScreen({
    super.key,
    required this.session,
    required this.services,
    this.navigation = false,
    this.onSignIn,
  });

  final Session session;
  final AppServices services;
  final bool navigation;

  /// Signs in again without leaving this screen (the hub phone, whose session ended while it hosts).
  final Future<void> Function()? onSignIn;

  @override
  State<DistributionsScreen> createState() => _DistributionsScreenState();
}

class _DistributionsScreenState extends State<DistributionsScreen> {
  List<DistributionEntry> _entries = const [];
  bool _loaded = false;
  bool _online = false;
  Object? _loadError;
  int _queued = 0;
  String _tab = 'home';
  int _loadId = 0;

  /// An unfinished registration of this person will soon be deleted.
  bool _expiring = false;
  DateTime? _lastSync;
  final _active = <String, (int, int)>{};
  final _errors = <String, Object>{};

  AppServices get _s => widget.services;
  String? get _country => widget.session.countryId;

  /// What this person may do in the country they work in.
  bool get _registers =>
      _country != null && widget.session.mayRegister(_country!);
  bool get _distributes =>
      _country == null || widget.session.mayDistribute(_country!);

  @override
  void initState() {
    super.initState();
    _load();
    if (widget.navigation && _registers) {
      if (_s.registeringFor == widget.session.userId) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) unawaited(_openRegistrations());
        });
      }
    }
    // The puller is the session's (AppServices), not this screen's. When a pull changed something the list is read again.
    _s.puller.revision.addListener(_load);
    _s.queue.revision.addListener(_countQueue);
    _s.uploader.revision.addListener(_countQueue);
    _hubState.addListener(_hubChanged);
    _countQueue();
  }

  late final _hubState = Listenable.merge([
    _s.sync,
    _s.hubNotice,
    _s.signInNeeded,
  ]);

  void _hubChanged() {
    if (mounted) setState(() {});
  }

  /// Everything the queue screen still has to say something about: what sign-out would warn of, and what was deleted unsent.
  Future<void> _countQueue() async {
    final unsent = await _s.wiper.unsent();
    final lost = await (_s.db.select(
      _s.db.queueItems,
    )..where((t) => t.status.equalsValue(QueueStatus.lost))).get();
    // An unfinished registration is not in the queue.
    final queued = unsent.total - unsent.drafts + lost.length;
    final drafts = _registers
        ? await _s.intakeDrafts.mine(widget.session.userId).first
        : const <DraftSummary>[];
    if (!mounted) return;
    setState(() {
      _queued = queued;
      _expiring = drafts.any((d) => d.expiring(_s.clock()));
    });
  }

  @override
  void didUpdateWidget(DistributionsScreen old) {
    super.didUpdateWidget(old);
    // The country was switched: list that country's distributions.
    if (old.session.countryId != widget.session.countryId) {
      _lastSync = null;
      _entries = const [];
      _tab = 'home';
      setState(() => _loaded = false);
      _load();
    }
  }

  Future<void> _switchCountry() async {
    final picked = await pickCountry(
      context,
      widget.session.countries,
      current: widget.session.countryId,
    );
    if (picked == null || picked.id == widget.session.countryId) return;
    await _s.switchCountry(picked);
  }

  @override
  void dispose() {
    _s.puller.revision.removeListener(_load);
    _s.queue.revision.removeListener(_countQueue);
    _s.uploader.revision.removeListener(_countQueue);
    _hubState.removeListener(_hubChanged);
    super.dispose();
  }

  Future<void> _account() async {
    final t = AppLocalizations.of(context);
    final current = Localizations.localeOf(context).languageCode;
    final choice = await showModalBottomSheet<String>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheet) => SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              t.field_home_account,
              style: Theme.of(sheet).textTheme.headlineMedium,
            ),
            const SizedBox(height: 12),
            Text(
              widget.session.name,
              style: Theme.of(sheet).textTheme.titleMedium,
            ),
            if (widget.session.countryCode != null)
              Text(widget.session.countryCode!),
            const Divider(height: 32),
            Text(
              t.field_home_language,
              style: Theme.of(sheet).textTheme.titleMedium,
            ),
            for (final code in ['en', 'ar'])
              ListTile(
                key: Key('language-$code'),
                contentPadding: EdgeInsets.zero,
                title: Text(
                  code == 'ar' ? t.field_home_arabic : t.field_home_english,
                ),
                selected: code == current,
                trailing: code == current ? const Icon(Icons.check) : null,
                onTap: () => Navigator.pop(sheet, code),
              ),
            const Divider(),
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.lock_outline),
              title: Text(t.field_home_lockNow),
              onTap: () => Navigator.pop(sheet, 'lock'),
            ),
            Text(
              t.field_home_version(Env.appVersion),
              style: Theme.of(sheet).textTheme.bodySmall,
            ),
          ],
        ),
      ),
    );
    if (!mounted || choice == null) return;
    if (choice == 'lock') {
      _s.lock.lock();
      return;
    }
    try {
      await _s.chooseLanguage(choice);
    } on Object {
      if (mounted) await showNotice(context, t.field_home_languageError);
    }
  }

  Future<void> _load() async {
    final loadId = ++_loadId;
    final country = _country;
    final now = _s.clock();
    final local = await localEntries(
      _s.db,
      now: now,
      maxAge: _s.config.packageMaxAge,
    );
    List<Map<String, dynamic>>? remote;
    var online = false;
    Object? error;
    if (!mounted || loadId != _loadId) return;
    // Somebody who only registers families has no list; what they need is the form, and it tells whether the server answers.
    if (!_distributes && !_s.signInNeeded.value) {
      unawaited(_s.intakeKits.refresh(country!));
    }
    // Without a session the server refuses everything; the banner already asks to sign in.
    if (country != null && !_s.signInNeeded.value && _distributes) {
      try {
        final body = await _s.api.get(
          '/api/field/distributions',
          headers: {'x-country-id': country},
          timeout: ApiClient.backgroundTimeout,
        ) as Map<String, dynamic>;
        remote = [
          for (final h in body['items'] as List) h as Map<String, dynamic>,
        ];
        online = true;
      } on ApiUnreachable {
        online = false;
      } on ApiError catch (e) {
        // A session that ended while this phone hosts leaves it working as if offline.
        online = !_s.signInNeeded.value;
        if (online) error = e;
      } on Object catch (e) {
        error = e;
      }
    }
    if (!mounted || loadId != _loadId || country != _country) return;
    if (country != null && _distributes) _s.connection.report(online);
    setState(() {
      if (remote != null) _lastSync = _s.clock();
      _entries = _distributes
          ? listEntries(remote: remote, local: local, now: now)
          : const [];
      _online = online;
      _loadError = error;
      _loaded = true;
    });
  }

  /// Asks how the hub is replaced: null (not), an empty reason (it was released), or why nobody can release it.
  Future<String?> _askTakeover(AppLocalizations t) async {
    final lost = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(t.field_hub_transfer),
        content: SingleChildScrollView(child: Text(t.field_hub_backupHelp)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(t.common_cancel),
          ),
          TextButton(
            key: const Key('hub-lost'),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(t.field_hub_lost),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(t.field_hub_transfer),
          ),
        ],
      ),
    );
    if (lost == null) return null;
    if (!lost) return '';
    if (!mounted) return null;
    var reason = '';
    return showDialog<String>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) => AlertDialog(
          title: Text(t.field_hub_lost),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(t.field_hub_lostWarning),
                const SizedBox(height: 12),
                TextField(
                  key: const Key('hub-lost-reason'),
                  maxLength: 500,
                  maxLines: null,
                  decoration: InputDecoration(
                    labelText: t.field_hub_lostReason,
                    border: const OutlineInputBorder(),
                  ),
                  onChanged: (v) => refresh(() => reason = v.trim()),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: Text(t.common_cancel),
            ),
            FilledButton(
              key: const Key('hub-lost-confirm'),
              onPressed: reason.length < 3
                  ? null
                  : () => Navigator.pop(ctx, reason),
              child: Text(t.field_hub_transfer),
            ),
          ],
        ),
      ),
    );
  }

  Future<bool> _askRelease(AppLocalizations t) async =>
      await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(t.field_hub_transfer),
          content: SingleChildScrollView(child: Text(t.field_hub_releaseHelp)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(t.common_cancel),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(t.field_hub_transfer),
            ),
          ],
        ),
      ) ??
      false;

  Future<void> _transfer(DistributionEntry entry) async {
    final country = _country;
    if (country == null || !_online || _active.containsKey(entry.id)) return;
    final t = AppLocalizations.of(context);
    final route = '/api/field/distributions/${entry.id}/supervisor-pin';
    final headers = {'x-country-id': country};
    setState(() => _active[entry.id] = (0, 0));
    var start = false;
    try {
      final active = await DistributionInfo.activePackage(_s.db, entry.id);
      if (active == null) throw const _HubFailed();
      // Null after a release: the server knows which hub was the last one.
      final previous =
          (jsonDecode(active.manifestJson)['hub'] as Map?)?['fingerprint']
              as String?;
      // Only the phone that holds the hub's key can release it; one that was signed out since takes over instead.
      final release =
          previous != null && await _s.hubIdentities.holds(entry.id, previous);
      if (!mounted || country != _country) return;
      if (release) {
        if (!await _askRelease(t) || !mounted || country != _country) return;
        if (_s.sync.distribution == entry.id) await _s.stopHub();
        await _s.flushQueue(force: true);
        await _s.db.transaction(() async {
          if (await pendingHandovers(_s.db, entry.id) > 0) {
            throw const ApiError(code: 'hub_queue_waiting', status: 409);
          }
          await _s.db.retireHub(entry.id, previous);
        });
        await _s.api.post(
          '$route/release',
          headers: headers,
          body: {'fingerprint': previous},
          timeout: ApiClient.backgroundTimeout,
        );
      } else {
        final reason = await _askTakeover(t);
        if (reason == null || !mounted || country != _country) return;
        final identity = await _s.hubIdentities.prepare(entry.id);
        if (await _s.db.hubRetired(entry.id, identity.fingerprint)) {
          throw const ApiError(code: 'hub_certificate_used', status: 409);
        }
        if (!mounted || country != _country) return;
        final approved = await approveSupervisor(
          context,
          _s,
          country,
          entry.id,
          action: t.field_hub_approveTransfer,
          onApproved: (supervisor, pin) async {
            if (!mounted || country != _country) throw const _HubFailed();
            await _s.api.post(
              '$route/takeover',
              headers: headers,
              body: {
                'previous': ?previous,
                'fingerprint': identity.fingerprint,
                'supervisorId': supervisor,
                'pin': pin,
                if (reason.isNotEmpty) 'lost': {'reason': reason},
              },
              timeout: ApiClient.backgroundTimeout,
            );
          },
        );
        if (approved == null) return;
        start = true;
      }
      // Not waited for: the new hub starts behind the message.
      if (mounted) {
        unawaited(
          showNotice(
            context,
            start ? t.field_hub_transferred : t.field_hub_released,
          ),
        );
      }
    } on Object catch (error) {
      if (mounted) {
        unawaited(
          showNotice(
            context,
            (error is ApiError ? knownErrorText(t, error) : null) ??
                t.field_hub_transferFailed,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _active.remove(entry.id));
    }
    if (mounted && start && country == _country) {
      await _download(entry, hosting: true);
    }
  }

  Future<void> _toggleHub(DistributionEntry entry) async {
    if (_s.sync.distribution == entry.id) {
      await _s.stopHub();
      return;
    }
    final t = AppLocalizations.of(context);
    final accepted = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(t.field_hub_start),
        content: SingleChildScrollView(child: Text(t.field_hub_instructions)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(t.common_cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(t.field_hub_start),
          ),
        ],
      ),
    );
    if (mounted && accepted == true) await _download(entry, hosting: true);
  }

  Future<void> _download(
    DistributionEntry entry, {
    bool hosting = false,
  }) async {
    final country = _country;
    if (country == null || _active.containsKey(entry.id)) return;
    setState(() {
      _errors.remove(entry.id);
      _active[entry.id] = (entry.done, entry.total);
    });
    try {
      final identity = hosting
          ? await _s.hubIdentities.prepare(entry.id)
          : null;
      if (!mounted || country != _country) return;
      if (identity != null &&
          await _s.startHub(entry.id, widget.session, identity)) {
        return;
      }
      if (!mounted || country != _country) return;
      await _s.downloader.download(
        entry.id,
        hubFingerprint: identity?.fingerprint,
        countryId: country,
        header: entry.header,
        onProgress: (done, total) {
          if (mounted) setState(() => _active[entry.id] = (done, total));
        },
      );
      if (identity != null &&
          mounted &&
          !await _s.startHub(entry.id, widget.session, identity)) {
        throw await _whyNotHub(entry.id, identity.fingerprint);
      }
    } on Object catch (e) {
      if (mounted) {
        setState(
          () => _errors[entry.id] = hosting && e is! ApiError
              ? const _HubFailed()
              : e,
        );
      }
    } finally {
      if (mounted) setState(() => _active.remove(entry.id));
    }
    await _load();
  }

  /// Why this phone did not become the hub although its list was just downloaded.
  Future<Object> _whyNotHub(String distributionId, String fingerprint) async {
    final row = await DistributionInfo.activePackage(_s.db, distributionId);
    final manifest = row == null
        ? const <String, dynamic>{}
        : jsonDecode(row.manifestJson) as Map<String, dynamic>;
    if (manifest['hubState'] == 'not_assigned') {
      return const ApiError(code: 'hub_registration_denied', status: 403);
    }
    final hub = manifest['hub'];
    if (hub is! Map || hub['fingerprint'] == fingerprint) {
      return const _HubFailed();
    }
    return ApiError(
      code: hub['deviceId'] == await _s.api.deviceId()
          ? 'hub_key_gone'
          : 'hub_in_use',
      status: 409,
    );
  }

  /// The registrations, kept as the open place until the person leaves them: the app lock closes them, and they come back.
  Future<void> _openRegistrations() async {
    _s.registeringFor = widget.session.userId;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => IntakeHomeScreen(services: _s, session: widget.session),
      ),
    );
    if (!mounted) return;
    _s.registeringFor = null;
    await _countQueue();
  }

  Future<void> _openQueue() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => QueueScreen(session: widget.session, services: _s),
      ),
    );
    if (mounted) await _countQueue();
  }

  Future<void> _openScan(DistributionEntry entry) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => ScanScreen(
          session: widget.session,
          services: _s,
          distributionId: entry.id,
        ),
      ),
    );
    if (mounted) await Future.wait([_load(), _countQueue()]);
  }

  String _downloadError(AppLocalizations t, Object e) {
    if (e is _HubFailed) return t.field_hub_failed;
    if (e is ManifestNotVerified) return t.field_download_notVerified;
    if (e is ChunkCorrupt) return t.field_download_corrupt;
    if (e is ApiUnreachable) return t.field_download_unreachable;
    if (e is ApiError) return knownErrorText(t, e) ?? t.field_download_failed;
    return t.field_download_failed;
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final now = _s.clock();
    final today = _entries.where((e) => isTodayOrLate(e, now)).toList();
    final upcoming = _entries.where((e) => !isTodayOrLate(e, now)).toList();
    final stale = _entries.any((e) => e.state == DownloadState.outOfDate);
    final home = widget.navigation && _tab == 'home';
    final tools = widget.navigation && _tab == 'tools';
    final destinations = [
      ('home', Icons.home_outlined, t.field_home_title),
      if (_distributes)
        ('distributions', Icons.inventory_2_outlined, t.field_dist_title),
      ('queue', Icons.cloud_upload_outlined, t.field_queue_title),
      if (_distributes) ('tools', Icons.wifi, t.field_home_tools),
    ];
    final open = destinations.firstWhere(
      (d) => d.$1 == _tab,
      orElse: () => destinations.first,
    );

    return Scaffold(
      bottomNavigationBar: !widget.navigation
          ? null
          : Material(
              color: AppColors.surface,
              child: SafeArea(
                top: false,
                child: Row(
                  children: [
                    for (final item in destinations)
                      Expanded(
                        child: Semantics(
                          selected: item == open,
                          child: TextButton(
                            key: Key('nav-${item.$1}'),
                            onPressed: () {
                              if (item.$1 == 'queue') {
                                unawaited(_openQueue());
                              } else {
                                setState(() => _tab = item.$1);
                              }
                            },
                            style: TextButton.styleFrom(
                              minimumSize: const Size(48, 56),
                              padding: const EdgeInsets.symmetric(
                                vertical: 6,
                                horizontal: 2,
                              ),
                              foregroundColor: item == open
                                  ? AppColors.navy
                                  : AppColors.slate,
                            ),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 14,
                                    vertical: 3,
                                  ),
                                  decoration: BoxDecoration(
                                    color: item == open
                                        ? AppColors.infoBg
                                        : Colors.transparent,
                                    borderRadius: BorderRadius.circular(16),
                                  ),
                                  child: Icon(item.$2, size: 21),
                                ),
                                Text(
                                  item.$3,
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: item == open
                                        ? FontWeight.bold
                                        : FontWeight.normal,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
      appBar: AppBar(
        backgroundColor: AppColors.navy,
        foregroundColor: AppColors.cream,
        title: Text(
          widget.navigation ? open.$3 : t.field_dist_title,
          style: theme.textTheme.headlineMedium?.copyWith(
            color: AppColors.cream,
          ),
        ),
        actions: [
          if (widget.session.countries.length > 1)
            TextButton.icon(
              key: const Key('switch-country'),
              onPressed: _switchCountry,
              style: TextButton.styleFrom(foregroundColor: AppColors.cream),
              icon: const Icon(Icons.public, size: 18),
              label: Text(widget.session.countryCode ?? t.field_country_switch),
            ),
          TextButton(
            onPressed: _load,
            style: TextButton.styleFrom(foregroundColor: AppColors.cream),
            child: Text(t.field_dist_refresh),
          ),
          SignOutButton(services: _s),
        ],
      ),
      body: SafeArea(
        child: !_loaded
            ? Center(child: Text(t.common_loading))
            : ListView(
                key: ValueKey(_tab),
                padding: const EdgeInsets.all(16),
                children: [
                  if (widget.navigation)
                    TextButton.icon(
                      key: const Key('open-account'),
                      onPressed: _account,
                      style: TextButton.styleFrom(
                        alignment: AlignmentDirectional.centerStart,
                        minimumSize: const Size(48, 48),
                        padding: EdgeInsets.zero,
                      ),
                      icon: const Icon(Icons.account_circle_outlined),
                      label: Text(t.field_home_signedInAs(widget.session.name)),
                    )
                  else
                    Text(
                      t.field_home_signedInAs(widget.session.name),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: AppColors.slate2,
                      ),
                    ),
                  const SizedBox(height: 8),
                  _ModeChip(connection: _s.connection),
                  const SizedBox(height: 12),
                  ..._hubBanners(t),
                  if (home) ...[
                    Row(
                      key: const Key('home-summary'),
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: _SummaryCard(
                            Icons.cloud_upload_outlined,
                            t.field_home_unsent,
                            '$_queued',
                            onTap: _openQueue,
                          ),
                        ),
                        if (_distributes) ...[
                          const SizedBox(width: 8),
                          Expanded(
                            child: _SummaryCard(
                              Icons.schedule,
                              t.field_home_lastSync,
                              _lastSync == null
                                  ? '—'
                                  : _lastSync!.toLocal().toString().substring(
                                      0,
                                      16,
                                    ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 12),
                    if (_registers) ...[
                      if (_expiring) ...[
                        NoticeBanner(
                          key: const Key('intake-expiring'),
                          text: t.field_intake_expiring,
                        ),
                        const SizedBox(height: 12),
                      ],
                      _RegisterCard(onOpen: _openRegistrations),
                      const SizedBox(height: 12),
                    ],
                  ],
                  if (tools) ...[
                    Container(
                      decoration: BoxDecoration(
                        color: AppColors.infoBg,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      padding: const EdgeInsets.all(14),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(
                            Icons.info_outline,
                            color: AppColors.infoFg,
                            size: 20,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              t.field_home_toolsHelp,
                              style: theme.textTheme.bodyMedium?.copyWith(
                                color: AppColors.infoFg,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                  ],
                  if (!widget.navigation && _queued > 0) ...[
                    OutlinedButton(
                      key: const Key('open-queue'),
                      onPressed: _openQueue,
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size.fromHeight(48),
                        foregroundColor: AppColors.navy,
                        side: const BorderSide(color: AppColors.navy),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      child: Text('${t.field_queue_title} ($_queued)'),
                    ),
                    const SizedBox(height: 12),
                  ],
                  if (stale) ...[
                    NoticeBanner(
                      key: const Key('stale-banner'),
                      text: t.field_dist_staleBanner(
                        _s.config.packageMaxAgeHours,
                      ),
                    ),
                    const SizedBox(height: 12),
                  ],
                  if (_country == null)
                    NoticeBanner(
                      tone: NoticeTone.danger,
                      text: t.field_dist_noCountry,
                    )
                  else if (_loadError != null)
                    NoticeBanner(
                      tone: NoticeTone.danger,
                      text: _loadError is ApiError
                          ? errorText(context, _loadError! as ApiError)
                          : t.common_error,
                    ),
                  if (_country != null &&
                      _distributes &&
                      _loadError == null &&
                      _entries.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Text(
                        t.field_dist_none,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.bodyLarge?.copyWith(
                          color: AppColors.slate,
                        ),
                      ),
                    ),
                  ..._section(t.field_dist_today, today, t),
                  ..._section(
                    t.field_dist_upcoming,
                    home ? upcoming.take(1).toList() : upcoming,
                    t,
                  ),
                ],
              ),
      ),
    );
  }

  /// What this phone does as the hub, wherever the distribution itself is in the list (or no longer is).
  List<Widget> _hubBanners(AppLocalizations t) {
    final hosted = _s.hostedTitle;
    final notice = _s.hubNotice.value;
    final stopped = notice == null
        ? null
        : _entries.where((e) => e.id == notice.distributionId).firstOrNull;
    return [
      for (final banner in [
        if (hosted != null)
          NoticeBanner(
            key: const Key('hub-running'),
            tone: NoticeTone.info,
            text: t.field_hub_running(hosted),
            actions: [
              TextButton(
                key: const Key('hub-running-stop'),
                onPressed: () => _s.stopHub(),
                child: Text(t.field_hub_stop),
              ),
            ],
          ),
        if (_s.signInNeeded.value)
          NoticeBanner(
            key: const Key('hub-sign-in'),
            text: t.field_hub_signInNeeded,
            actions: [
              if (widget.onSignIn != null)
                TextButton(
                  onPressed: _signIn,
                  child: Text(t.field_signin_button),
                ),
            ],
          ),
        if (notice != null)
          NoticeBanner(
            key: const Key('hub-stopped'),
            tone: NoticeTone.danger,
            text: switch (notice.why) {
              HubStop.interrupted => t.field_hub_stopped_interrupted(
                notice.title,
              ),
              HubStop.closed => t.field_hub_stopped_closed(notice.title),
              HubStop.replaced => t.field_hub_stopped_replaced(notice.title),
              HubStop.countryChanged => t.field_hub_stopped_countryChanged(
                notice.title,
              ),
              HubStop.locked => t.field_hub_stopped_locked(notice.title),
            },
            actions: [
              if (notice.why == HubStop.interrupted && stopped != null)
                TextButton(
                  key: const Key('hub-start-again'),
                  onPressed: _active.containsKey(stopped.id)
                      ? null
                      : () => _download(stopped, hosting: true),
                  child: Text(t.field_hub_startAgain),
                ),
              TextButton(
                key: const Key('hub-stopped-dismiss'),
                onPressed: _s.dismissHubNotice,
                child: Text(t.field_hub_dismiss),
              ),
            ],
          ),
      ]) ...[banner, const SizedBox(height: 12)],
    ];
  }

  Future<void> _signIn() async {
    final t = AppLocalizations.of(context);
    try {
      await widget.onSignIn!();
    } on SignInCancelled {
      return;
    } on Object catch (e) {
      if (mounted) await showNotice(context, signInErrorText(t, e));
      return;
    }
    if (mounted) await _load();
  }

  /// The server said the earlier hub was released: only a transfer makes this phone the hub.
  bool _takeoverNeeded(DistributionEntry e) => switch (_errors[e.id]) {
    ApiError(:final code) => const {
      'hub_takeover_needed',
      'hub_in_use',
      'hub_key_gone',
    }.contains(code),
    _ => false,
  };

  /// There is a hub to take over from, or there was one.
  bool _mayTransfer(DistributionEntry e) =>
      e.hasFieldPolicy && (e.hasHub || _takeoverNeeded(e));

  List<Widget> _section(
    String title,
    List<DistributionEntry> items,
    AppLocalizations t,
  ) {
    if (items.isEmpty) return const [];
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return [
      const SizedBox(height: 8),
      Text(
        arabic ? title : title.toUpperCase(),
        style: TextStyle(
          fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
          fontSize: 13,
          fontWeight: arabic ? FontWeight.w600 : FontWeight.w500,
          letterSpacing: arabic ? 0 : 13 * 0.12,
          color: AppColors.brass,
        ),
      ),
      const SizedBox(height: 8),
      for (final e in items)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: _EntryCard(
            details: widget.navigation,
            onTransfer: _online && _mayTransfer(e) ? () => _transfer(e) : null,
            transferNeeded: _takeoverNeeded(e),
            toolsOnly: widget.navigation && _tab == 'tools',
            entry: e,
            progress: _active[e.id],
            error: _errors[e.id] == null
                ? null
                : _downloadError(t, _errors[e.id]!),
            canDownload: _online && _s.sync.distribution != e.id,
            hosting: _s.sync.distribution == e.id,
            onHub:
                Theme.of(context).platform == TargetPlatform.android &&
                    widget.session.leadCountryIds.contains(_country) &&
                    const {'pending', 'scheduled'}.contains(e.status) &&
                    (_s.sync.distribution == null ||
                        _s.sync.distribution == e.id)
                ? () => _toggleHub(e)
                : null,
            onDownload: () => _download(e),
            onScan: () => _openScan(e),
            onPin: e.hasFieldPolicy && _online
                ? () => setupSupervisor(context, _s, widget.session, e.id)
                : null,
          ),
        ),
    ];
  }
}

/// Register a family, on the home of whoever may.
class _RegisterCard extends StatelessWidget {
  const _RegisterCard({required this.onOpen});
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return IntakeCard(
      key: const Key('register-card'),
      title: t.field_intake_title,
      children: [
        IntakeHint(t.field_intake_help),
        IntakePrimary(
          key: const Key('open-intake'),
          label: t.field_intake_title,
          onPressed: onOpen,
        ),
      ],
    );
  }
}

class _SummaryCard extends StatelessWidget {
  const _SummaryCard(this.icon, this.label, this.value, {this.onTap});
  final IconData icon;
  final String label;
  final String value;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Material(
    color: AppColors.surface,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(12),
      side: const BorderSide(color: AppColors.line),
    ),
    child: InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(icon, size: 16, color: AppColors.slate),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    label,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              value,
              textDirection: TextDirection.ltr,
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(color: AppColors.navy),
            ),
          ],
        ),
      ),
    ),
  );
}

class _ModeChip extends StatelessWidget {
  const _ModeChip({required this.connection});
  final ConnectionMode connection;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: connection,
    builder: (context, _) {
      final t = AppLocalizations.of(context);
      final (text, bg, fg) = switch (connection.mode) {
        FieldMode.online => (
          t.field_dist_mode_online,
          AppColors.successStrongBg,
          AppColors.successStrongFg,
        ),
        FieldMode.localNetwork => (
          t.field_dist_mode_localNetwork,
          AppColors.infoBg,
          AppColors.infoFg,
        ),
        FieldMode.offline => (
          t.field_dist_mode_offline,
          AppColors.warnBg,
          AppColors.warnFg,
        ),
      };
      return Align(
        alignment: AlignmentDirectional.centerStart,
        child: _Pill(
          key: const Key('connection-mode'),
          text: text,
          bg: bg,
          fg: fg,
        ),
      );
    },
  );
}

class _Pill extends StatelessWidget {
  const _Pill({
    super.key,
    required this.text,
    required this.bg,
    required this.fg,
  });
  final String text;
  final Color bg;
  final Color fg;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(
      color: bg,
      borderRadius: BorderRadius.circular(999),
    ),
    child: Text(
      text,
      style: Theme.of(context).textTheme.labelLarge
          ?.copyWith(color: fg, fontSize: 13),
    ),
  );
}

class _HubFailed implements Exception {
  const _HubFailed();
}

class _EntryCard extends StatelessWidget {
  final bool details;
  const _EntryCard({
    required this.details,
    required this.onTransfer,
    required this.transferNeeded,
    required this.toolsOnly,
    required this.entry,
    required this.progress,
    required this.error,
    required this.canDownload,
    required this.onDownload,
    required this.onScan,
    required this.onHub,
    required this.onPin,
    required this.hosting,
  });

  final DistributionEntry entry;
  final bool toolsOnly;

  /// Chunks received and in all while this phone is downloading it now.
  final (int, int)? progress;
  final String? error;
  final bool canDownload;
  final VoidCallback onDownload;
  final VoidCallback onScan;
  final VoidCallback? onHub;
  final VoidCallback? onTransfer;

  /// Starting the hub here just failed for want of a transfer: offered on every tab, not only among the tools.
  final bool transferNeeded;
  final VoidCallback? onPin;
  final bool hosting;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final address =
        (entry.header['location'] as Map?)?['address'] as String? ?? '';
    final stations = [
      for (final station in (entry.header['stations'] as List? ?? const []))
        if (station is Map && station['name'] is String)
          station['name'] as String,
    ];
    final busy = progress != null;
    final state = busy ? DownloadState.downloading : entry.state;
    final done = busy ? progress!.$1 : entry.done;
    final total = busy ? progress!.$2 : entry.total;

    final (label, bg, fg) = switch (state) {
      DownloadState.notDownloaded => (
        t.field_dist_state_notDownloaded,
        AppColors.neutralBg,
        AppColors.neutralFg,
      ),
      DownloadState.downloading => (
        t.field_dist_state_downloading(done, total),
        AppColors.infoBg,
        AppColors.infoFg,
      ),
      DownloadState.ready => (
        t.field_dist_state_ready,
        AppColors.successStrongBg,
        AppColors.successStrongFg,
      ),
      DownloadState.outOfDate => (
        t.field_dist_state_outOfDate,
        AppColors.warnBg,
        AppColors.warnFg,
      ),
    };
    final action = switch (state) {
      DownloadState.notDownloaded => t.field_dist_action_download,
      DownloadState.downloading => t.field_dist_action_resume,
      DownloadState.outOfDate => t.field_dist_action_again,
      DownloadState.ready => null,
    };
    final status = switch (entry.status) {
      'pending' => t.field_dist_status_pending,
      'scheduled' => t.field_dist_status_scheduled,
      'closed' => t.field_dist_status_closed,
      'cancelled' => t.field_dist_status_cancelled,
      final other => other,
    };

    return Container(
      key: Key('distribution-${entry.id}'),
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
            entry.title,
            style: theme.textTheme.titleMedium?.copyWith(color: AppColors.navy),
          ),
          const SizedBox(height: 4),
          Text(
            [
              entry.refCode,
              entry.locationName,
            ].where((s) => s.isNotEmpty).join(' · '),
            style: theme.textTheme.bodySmall?.copyWith(color: AppColors.slate2),
          ),
          const SizedBox(height: 2),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: Text(
              entry.date,
              textDirection: TextDirection.ltr,
              style: theme.textTheme.bodySmall?.copyWith(
                color: AppColors.slate2,
              ),
            ),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              _Pill(
                text: status,
                bg: AppColors.neutralBg,
                fg: AppColors.neutralFg,
              ),
              _Pill(key: Key('state-${entry.id}'), text: label, bg: bg, fg: fg),
            ],
          ),
          if (state == DownloadState.downloading && total > 0) ...[
            const SizedBox(height: 10),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: done / total,
                minHeight: 6,
                color: AppColors.navy,
                backgroundColor: AppColors.lineSoft,
              ),
            ),
          ],
          if (error != null) ...[
            const SizedBox(height: 10),
            Semantics(
              liveRegion: true,
              child: Text(
                error!,
                style: theme.textTheme.labelLarge?.copyWith(
                  color: AppColors.dangerFg,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
          if (entry.hubGap case final gap? when !hosting) ...[
            const SizedBox(height: 10),
            NoticeBanner(key: Key('hub-gap-${entry.id}'), text: gap.text(t)),
          ],
          if (details &&
              (stations.isNotEmpty ||
                  address.isNotEmpty ||
                  entry.lateUntil != null))
            Material(
              type: MaterialType.transparency,
              child: ExpansionTile(
                key: const Key('distribution-details'),
                tilePadding: EdgeInsets.zero,
                title: Text(t.field_home_details),
                expandedAlignment: AlignmentDirectional.centerStart,
                expandedCrossAxisAlignment: CrossAxisAlignment.start,
                childrenPadding: const EdgeInsets.only(bottom: 12),
                children: [
                  if (address.isNotEmpty) Text(address),
                  if (entry.lateUntil != null)
                    Text(t.field_home_lastDay(isolatedDate(entry.lateUntil!))),
                  if (stations.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      t.field_home_stations,
                      style: theme.textTheme.titleSmall,
                    ),
                    for (final station in stations) Text(station),
                  ],
                ],
              ),
            ),
          if (onPin != null)
            TextButton.icon(
              onPressed: busy ? null : onPin,
              style: TextButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              icon: const Icon(Icons.pin_outlined),
              label: Text(t.field_pin_setup),
            ),
          if (onHub != null)
            TextButton.icon(
              key: Key('hub-${entry.id}'),
              onPressed: busy ? null : onHub,
              style: TextButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              icon: Icon(
                hosting ? Icons.wifi_tethering_off : Icons.wifi_tethering,
              ),
              label: Text(hosting ? t.field_hub_stop : t.field_hub_start),
            ),
          if ((toolsOnly || transferNeeded) &&
              onHub != null &&
              onTransfer != null &&
              state == DownloadState.ready)
            TextButton.icon(
              onPressed: busy ? null : onTransfer,
              style: TextButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              icon: const Icon(Icons.swap_horiz),
              label: Text(t.field_hub_transfer),
            ),
          if (toolsOnly && state == DownloadState.ready && canDownload)
            OutlinedButton.icon(
              onPressed: busy ? null : onDownload,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              icon: const Icon(Icons.refresh),
              label: Text(t.field_dist_action_again),
            ),
          if (!toolsOnly && state == DownloadState.ready) ...[
            const SizedBox(height: 12),
            OutlinedButton(
              key: Key('scan-${entry.id}'),
              onPressed: onScan,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                foregroundColor: AppColors.navy,
                side: const BorderSide(color: AppColors.navy),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              child: Text(t.field_dist_action_scan),
            ),
          ],
          if (action != null) ...[
            const SizedBox(height: 12),
            FilledButton(
              onPressed: busy || !canDownload ? null : onDownload,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                backgroundColor: AppColors.navy,
                foregroundColor: AppColors.cream,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              child: Text(action),
            ),
          ],
        ],
      ),
    );
  }
}
