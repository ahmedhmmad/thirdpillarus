import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:path_provider/path_provider.dart';

import 'api/client.dart';
import 'api/errors.dart';
import 'api/field_config.dart';
import 'auth/session.dart';
import 'auth/sign_in.dart';
import 'data/db.dart';
import 'data/key_store.dart';
import 'handover/confirm.dart';
import 'handover/handover_request.dart';
import 'handover/photo.dart';
import 'l10n/app_localizations.dart';
import 'screens/country_picker.dart';
import 'screens/device_blocked_screen.dart';
import 'scan/camera.dart';
import 'screens/home_screen.dart';
import 'screens/receipt_screen.dart';
import 'screens/sign_in_screen.dart';
import 'screens/update_required_screen.dart';
import 'security/app_lock.dart';
import 'security/app_lock_gate.dart';
import 'security/wiper.dart';
import 'sync/changes_puller.dart';
import 'sync/connection.dart';
import 'sync/downloader.dart';
import 'sync/file_uploader.dart';
import 'sync/hub_session.dart';
import 'sync/hub_client.dart';
import 'sync/hub_identity.dart';
import 'sync/hub_receiver.dart';
import 'scan/distribution_info.dart';
import 'sync/queue_sender.dart';
import 'sync/queue_recovery.dart';
import 'theme.dart';

/// What the running app is made of, built once at start (main.dart) or by a test.
class AppServices {
  AppServices({
    required this.db,
    required this.lock,
    required this.api,
    required this.signals,
    required this.signIn,
    DateTime Function()? clock,
    Downloader? downloader,
    ChangesPuller? puller,
    this.camera = const MobileScannerCamera(),
    this.photoCamera = const ImagePickerCamera(),
    this.resizer = const JpegResizer(),
    Future<Directory> Function()? filesDir,
    KeyStore? keys,
    Future<void> Function(String newKey)? rekey,
    HandoverStarter? startHandover,
    Confirm? confirm,
  }) : // A named parameter cannot be private, so these two are not initializing formals.
       // ignore: prefer_initializing_formals
       _startHandover = startHandover,
       // ignore: prefer_initializing_formals
       _confirm = confirm,
       filesDir = filesDir ?? getApplicationSupportDirectory,
       clock = clock ?? DateTime.now,
       downloader = downloader ?? Downloader(api: api, db: db, clock: clock),
       wiper = Wiper(
         db: db,
         filesDir: filesDir ?? getApplicationSupportDirectory,
         keys: keys,
         api: api,
         rekey: rekey,
         clock: clock,
       ) {
    this.puller =
        puller ?? ChangesPuller(api: api, db: db, clock: clock, wiper: wiper);
    wiper.onChanged = _wiped;
    this.puller.beforePull ??= this.downloader.completePending;
    this.puller.afterPull ??= enforceRetention;
    this.puller.beforeLockdownWipe ??= flushQueue;
    this.puller.onReachable = connection.report;
    // Every HTTP answer (or none) tells whether the server is reachable, so the offline flag is never stale for long.
    api.onReachable = connection.report;
    // Call: the queue is also sent when the phone regains a connection.
    connection.addListener(_connectionChanged);
  }

  final AppDatabase db;
  final language = ValueNotifier<Locale?>(null);
  Future<void> restoreLanguage() async {
    final saved = await (db.select(
      db.meta,
    )..where((m) => m.key.equals('ui.language'))).getSingleOrNull();
    if (saved != null && const {'ar', 'en'}.contains(saved.value)) {
      language.value = Locale(saved.value);
    }
  }

  Future<void> chooseLanguage(String code) async {
    if (!const {'ar', 'en'}.contains(code)) return;
    await db
        .into(db.meta)
        .insertOnConflictUpdate(
          MetaCompanion.insert(key: 'ui.language', value: code),
        );
    language.value = Locale(code);
  }

  final AppLock lock;
  final ApiClient api;
  final ApiSignals signals;
  final SignIn signIn;
  final DateTime Function() clock;
  final Downloader downloader;
  final hubIdentities = HubIdentities();

  Future<bool> startHub(
    String distributionId,
    Session session,
    HubIdentity identity,
  ) async {
    final country = session.countryId;
    if (country == null ||
        sync.country != country ||
        !Platform.isAndroid ||
        !session.leadCountryIds.contains(country)) {
      return false;
    }
    final active = await DistributionInfo.activePackage(db, distributionId);
    if (active == null) return false;
    final receiver = HubReceiver(
      db,
      countryId: country,
      distributionId: distributionId,
      managerId: session.userId,
      deviceId: await api.deviceId(),
      packageId: active.packageId,
      publicKey: downloader.publicKey,
      clock: clock,
    );
    return await receiver.listen(
          sync,
          address: InternetAddress.anyIPv4,
          identity: identity,
          port: hubPort,
        ) !=
        null;
  }

  late final ChangesPuller puller;

  /// Deletes distributions and the whole phone (plan call 17).
  final Wiper wiper;

  /// Goes up when the signed-in person's session row changed under them (the country was switched): the root reads it again.
  final sessionChanged = ValueNotifier<int>(0);

  /// Works in [country] from now on without signing out: the session keeps the user and the token, the list reloads, and the
  /// puller follows. The queue is untouched: each saved item carries its own country.
  Future<void> switchCountry(CountryOption country) async {
    if (sync.country != country.id) await sync.stop();
    await db.setSessionCountry(country.id, country.code);
    sessionChanged.value++;
  }

  /// Goes up when the person signed out (the wipe is done): the screen at the root goes back to sign-in.
  final signedOut = ValueNotifier<int>(0);

  void _wiped() {
    puller.revision.value++;
    queue.revision.value++;
  }

  /// A revoked phone or a wipe order (plan call 11): sends what can be sent one last time, then deletes everything and
  /// tells the server. [WipeReport.lost] counts what could not be sent and went with it.
  Future<WipeReport> wipeDevice(WipeReason reason) async {
    await sync.stop();
    // Forced: the offline flag may be stale, and what is not sent now is lost with the wipe.
    await flushQueue(force: true);
    queue.cancelRetry();
    return wiper.all(reason: reason);
  }

  /// Signs out: deletes everything on the phone and sends the person back to sign-in. Callers have asked what to do with
  /// anything unsent first (see `signOutFlow`).
  ///
  /// [expected] is what the person was shown and agreed to. If something is unsent that was not there then (a handover
  /// saved while the dialog was open), nothing is deleted and false is returned, so the caller asks again. Whether it
  /// worked or not, the screen at the root re-reads the session (so a failed wipe cannot leave it on a signed-out home).
  Future<bool> signOut({Unsent? expected}) async {
    if (expected != null) {
      final now = await wiper.unsent();
      if (now.waiting != expected.waiting ||
          now.rejected != expected.rejected ||
          now.files != expected.files) {
        return false;
      }
    }
    await sync.stop();
    queue.cancelRetry();
    try {
      await wiper.all(reason: WipeReason.signOut);
      signals.clear();
    } finally {
      signedOut.value++;
    }
    return true;
  }

  /// Plan call 17: a distribution is deleted 14 days after its date, synced or not, by the phone's clock and by the
  /// server's date at the next contact (the phone's clock may be wrong). What can be sent is sent first; what could not
  /// be is reported on the queue screen as deleted unsent.
  Future<void> enforceRetention() async {
    final due = await wiper.expired(now: clock(), serverDate: api.serverDate);
    if (due.isEmpty) return;
    await flushQueue();
    await wiper.wipeExpired(now: clock(), serverDate: api.serverDate);
  }

  /// Whether the server answered the last time the app asked (the mode banner on every field screen).
  final connection = ConnectionMode();

  /// Uploads the receipt files of handovers the server holds (call 8).
  /// Collection ids whose online POST may be in flight (shared by [confirm] and [uploader]).
  final inFlight = <String>{};

  late final FileUploader uploader = FileUploader(
    db: db,
    api: api,
    filesDir: filesDir,
    clock: clock,
    inFlight: inFlight,
    onReachable: connection.report,
  );

  /// Sends the queue of handovers and denials, then their files, with backoff on network trouble. Triggers: after every
  /// confirm, on regaining a connection, after sign-in and at start, and before an update (see [flushQueue]).
  late final QueueSender queue = QueueSender(
    db: db,
    api: api,
    clock: clock,
    files: uploader,
    isOnline: () => connection.online != false,
    onReachable: connection.report,
  );

  bool? _wasOnline;

  void _connectionChanged() {
    final now = connection.online;
    final regained = now == true && _wasOnline != true;
    _wasOnline = now;
    if (regained) unawaited(flushQueue());
  }

  /// Sends what is waiting and uploads what is ready. Safe to call at any time: a flush already running takes it over,
  /// and nothing happens with nobody signed in or while the phone knows it is offline.
  ///
  /// [retryBlocked]: files the server refused for who is sending (a 403) are asked again. Done at sign-in and when a
  /// person presses Send now, since either can change the answer.
  ///
  /// [force]: send even if the phone thinks it is offline (see [QueueSender.flush]).
  Future<void> flushQueue({
    bool retryBlocked = false,
    bool force = false,
  }) async {
    try {
      if (retryBlocked) await uploader.unblock();
      await queue.flush(force: force);
      // What the flush settled may have made a closed distribution safe to delete.
      await wiper.settledClosed();
    } on Object {
      // A flush must never break the screen that asked for it; what it could not do is still in the queue.
      return;
    }
  }

  /// The camera of the scan screen, behind an interface so tests use a fake.
  final QrCamera camera;

  /// The camera of the thumbprint photo and the resizer that shrinks it (call 8), behind interfaces so tests use fakes.
  final PhotoCamera photoCamera;
  final ImageResizer resizer;

  /// The app's private files directory: receipt files are written here and nowhere else (never the gallery).
  final Future<Directory> Function() filesDir;

  final HandoverStarter? _startHandover;
  final Confirm? _confirm;

  /// Confirms a handover online or offline (see [Confirm]).
  late final Confirm confirm =
      _confirm ??
      Confirm(
        db: db,
        api: api,
        filesDir: filesDir,
        clock: clock,
        onReachable: connection.report,
        onRecorded: () => unawaited(flushQueue()),
        hub: HubClient(db, downloader.publicKey, clock).send,
        inFlight: inFlight,
      );

  /// Where Confirm on the family screen leads: the receipt screen, unless a test replaces it.
  late final HandoverStarter startHandover =
      _startHandover ??
      (context, request) => openReceipt(context, this, request);

  /// The one way to start a handover: a held-trust distribution without a connection is refused here (returns false),
  /// so whatever [startHandover] does, it inherits the rule. Every handover starts through this.
  Future<bool> beginHandover(
    BuildContext context,
    HandoverRequest request,
  ) async {
    if (request.refusedOffline) return false;
    await startHandover(context, request);
    return true;
  }

  late final sync = HubSession(
    pull: (country) => unawaited(puller.pullAll(country)),
  );

  /// Starts the changes puller for the whole signed-in session: now and then every `changesIntervalSeconds` of the
  /// config as it stands (call this after [refreshConfig] has answered). Owned here, not by a screen, so it goes on
  /// while the scan screens are open.
  void startSync(String countryId) {
    sync.start(countryId, config.changesInterval);
  }

  void stopSync() {
    unawaited(sync.stop());
  }

  /// One explicit pull now (the scan screen does this each time the user comes back to it). Null country: signed out.
  Future<void> pullNow() async {
    final country = sync.country;
    if (country == null) return;
    await puller.pullAll(country);
  }

  /// The server's settings: the defaults until `GET /api/field/config` has answered (at sign-in and at every start).
  FieldConfig config = const FieldConfig.defaults();

  /// Tells the server about packages it has not heard are complete (a phone offline after activation, or the app killed
  /// between activation and the call). Offline or refused, it just stays for the next try.
  Future<void> retryPendingCompletes(String countryId) async {
    try {
      await downloader.completePending(countryId);
    } on Object {
      return;
    }
  }

  /// Asks the server for its settings again and applies them (the online timeout of the API client). Offline, or when the
  /// answer is a refusal (an update is required, the phone is blocked: the signals tell the screen at the root) or
  /// not what was expected, the settings stay as they were.
  Future<void> refreshConfig() async {
    try {
      final body = await api.get('/api/field/config');
      config = FieldConfig.fromJson(body as Map<String, dynamic>);
      api.timeout = config.onlineTimeout;
    } on ApiUnreachable {
      return;
    } on ApiError {
      return;
    } on TypeError {
      return;
    } on FormatException {
      return;
    }
  }
}

class BmsFieldApp extends StatelessWidget {
  const BmsFieldApp({super.key, this.locale, this.services});

  /// Null follows the phone's language (English when it is neither English nor Arabic).
  final Locale? locale;

  /// Null shows only the loading text (the golden test of the theme).
  final AppServices? services;

  @override
  Widget build(BuildContext context) {
    final services = this.services;
    if (services == null || locale != null) return _material(locale);
    return ValueListenableBuilder<Locale?>(
      valueListenable: services.language,
      builder: (_, selected, _) => _material(selected),
    );
  }

  Widget _material(Locale? locale) {
    final services = this.services;
    return MaterialApp(
      onGenerateTitle: (context) => AppLocalizations.of(context).field_appName,
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      locale: locale,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      supportedLocales: AppLocalizations.supportedLocales,
      builder: (context, child) {
        final code = Localizations.localeOf(context).languageCode;
        // The gate wraps the Navigator itself, so every pushed screen (Family, Scan, Receipt) is covered too: locked, the whole
        // Navigator is dropped, and no screen of the app, however deep, is built or visible. Unlocking builds it new.
        final app = services == null
            ? child!
            : AppLockGate(lock: services.lock, child: child!);
        return Theme(
          data: AppTheme.light(languageCode: code),
          child: app,
        );
      },
      home: services == null
          ? const _Loading()
          : SessionRoot(services: services),
    );
  }
}

class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Scaffold(body: Center(child: Text(t.common_loading)));
  }
}

/// Decides what the unlocked app shows: the Update required screen, the device screens, sign-in, or the signed-in home.
class SessionRoot extends StatefulWidget {
  const SessionRoot({super.key, required this.services});

  final AppServices services;

  @override
  State<SessionRoot> createState() => _SessionRootState();
}

class _SessionRootState extends State<SessionRoot> with WidgetsBindingObserver {
  Session? _session;
  DateTime? _distributionEnd;
  bool _loaded = false;

  /// An update is required and the phone is sending what it holds before saying so (see [_signalled]).
  bool _sendingBeforeUpdate = false;

  /// The flush for the current update gate is done (cleared when the signals leave the gate).
  bool _updateFlushed = false;

  AppServices get _s => widget.services;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _s.signals.addListener(_signalled);
    _s.signedOut.addListener(_signedOut);
    _s.sessionChanged.addListener(_sessionChanged);
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _s.signals.removeListener(_signalled);
    _s.signedOut.removeListener(_signedOut);
    _s.sessionChanged.removeListener(_sessionChanged);
    _s.stopSync();
    super.dispose();
  }

  /// Plan call 13 is judged again whenever the app comes back to the front: the clock has moved on while it was away,
  /// and the session and the downloaded distributions may have changed. (When the app lock closes, [AppLockGate] drops
  /// this whole subtree, so unlocking builds it new and it loads again.)
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _load();
  }

  Future<void> _load() async {
    // Plan call 17: a distribution 14 days past its date is deleted at start and whenever the app comes back, by the
    // phone's clock (the server's date is used at each contact, see [AppServices.enforceRetention]).
    try {
      await _s.enforceRetention();
    } on Object {
      // Not being able to delete now must not keep the app from opening; it is tried again at the next start or pull.
    }
    final row = await _s.db.currentSession();
    final end = await latestDistributionEnd(_s.db);
    if (!mounted) return;
    setState(() {
      _session = row == null ? null : Session.fromRow(row);
      _distributionEnd = end;
      _loaded = true;
    });
    // The server's settings are read again at every start and return, not only at sign-in.
    if (row != null) {
      await _s.refreshConfig();
      unawaited(_s.flushQueue());
      final country = row.countryId;
      if (country != null) await _s.retryPendingCompletes(country);
      if (!mounted) return;
      // The changes puller belongs to the signed-in session, not to a screen; the interval is the one the config
      // just answered. A session that may not open any more (call 13) pulls nothing.
      if (country != null && _mayOpen(Session.fromRow(row))) {
        _s.startSync(country);
      } else {
        _s.stopSync();
      }
    }
  }

  /// Whatever the root now shows (sign-in, Update required, Device blocked) must not sit under a screen that was pushed on
  /// top of the home (Family, Scan, Receipt): those are closed whenever the root state changes.
  void _popToRoot() {
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
  }

  Future<void> _signalled() async {
    if (_s.signals.status != ApiStatus.ok) _popToRoot();
    if (_s.signals.status == ApiStatus.unauthorized) {
      // Back to sign-in. Only the session goes; the queue of handovers stays on the phone.
      _s.stopSync();
      await _s.db.clearSession();
      _s.signals.clear();
      if (mounted) setState(() => _session = null);
    } else {
      // An update is required: the sync and the uploads stay open for an old app (the server's passthrough), so what the
      // phone holds is sent first and only then is Update required shown. One flush per arrival at this state: more 426s
      // while it runs (or a server that wrongly answers the sync with one) change nothing, so this cannot loop.
      if (_s.signals.status == ApiStatus.updateRequired) {
        if (!_sendingBeforeUpdate && !_updateFlushed) {
          _sendingBeforeUpdate = true;
          if (mounted) setState(() {});
          await _s.flushQueue();
          _updateFlushed = true;
          _sendingBeforeUpdate = false;
        }
      } else {
        _updateFlushed = false;
      }
      if (mounted) setState(() {});
    }
  }

  /// Plan call 13 when a distribution is downloaded: open only until its end and at most 72 hours after the last online
  /// contact, whatever the server session says. With nothing downloaded there is no end to hold to, so a session the
  /// server can still have alive (12 hours) opens.
  bool _mayOpen(Session s) {
    final now = _s.clock();
    final end = _distributionEnd;
    return end == null
        ? s.withinServerSession(now)
        : s.canOpenOffline(now, distributionEnd: end);
  }

  /// The wipe after a sign-out is done: back to the sign-in screen with nothing of the last user.
  Future<void> _signedOut() async {
    _popToRoot();
    final row = await _s.db.currentSession();
    final end = await latestDistributionEnd(_s.db);
    if (!mounted) return;
    setState(() {
      _session = row == null ? null : Session.fromRow(row);
      _distributionEnd = end;
    });
    if (row != null && row.countryId != null) _s.startSync(row.countryId!);
  }

  /// The country was switched: the session is read again and the puller moves to the new country.
  Future<void> _sessionChanged() async {
    final row = await _s.db.currentSession();
    if (!mounted) return;
    setState(() => _session = row == null ? null : Session.fromRow(row));
    final country = row?.countryId;
    if (country != null) _s.startSync(country);
  }

  Future<void> _signIn() async {
    final result = await _s.signIn.run(
      chooseCountry: (options) => pickCountry(context, options),
    );
    _s.config = result.config;
    _s.signals.clear();
    // The phone is online (the sign-in just reached the server): what was saved offline can go now.
    _s.connection.report(true);
    unawaited(_s.flushQueue(retryBlocked: true));
    final end = await latestDistributionEnd(_s.db);
    if (!mounted) return;
    setState(() {
      _session = result.session;
      _distributionEnd = end;
    });
    final country = result.session.countryId;
    if (country != null) _s.startSync(country);
  }

  @override
  Widget build(BuildContext context) {
    if (!_loaded) {
      return Scaffold(
        body: Center(child: Text(AppLocalizations.of(context).common_loading)),
      );
    }
    switch (_s.signals.status) {
      case ApiStatus.updateRequired:
        if (_sendingBeforeUpdate) return const SendingBeforeUpdateScreen();
        return UpdateRequiredScreen(minVersion: _s.signals.minVersion ?? '');
      case ApiStatus.deviceRevoked:
        return DeviceBlockedScreen(
          key: const ValueKey('device_revoked'),
          services: _s,
          error: const ApiError(code: 'device_revoked', status: 403),
        );
      case ApiStatus.deviceWipe:
        return DeviceBlockedScreen(
          key: const ValueKey('device_wipe'),
          services: _s,
          error: const ApiError(code: 'device_wipe', status: 410),
        );
      case ApiStatus.ok:
      case ApiStatus.unauthorized:
        break;
    }
    final session = _session;
    if (session == null || !_mayOpen(session)) {
      final recovery = QueueRecovery(_s.db, _s.api, _s.filesDir);
      return SignInScreen(
        onSignIn: _signIn,
        onLanguage: _s.chooseLanguage,
        hasPending: recovery.hasPending,
        onRecover: () async => recovery.send(
          await _s.signIn.oauth.idToken().timeout(const Duration(minutes: 5)),
        ),
      );
    }
    return HomeScreen(session: session, services: _s);
  }
}
