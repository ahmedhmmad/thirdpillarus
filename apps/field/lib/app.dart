import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
import 'intake/draft_store.dart';
import 'intake/intake_files.dart';
import 'intake/kit.dart';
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
import 'sync/hub_decisions.dart';
import 'sync/hub_identity.dart';
import 'sync/hub_network.dart';
import 'sync/hub_receiver.dart';
import 'scan/distribution_info.dart';
import 'sync/distribution_list.dart' show dayOf;
import 'sync/queue_entry.dart';
import 'sync/queue_sender.dart';
import 'sync/queue_recovery.dart';
import 'theme.dart';

/// Why this phone stopped being the hub without being asked to.
enum HubStop {
  /// The app was closed, or the hotspot or Wi-Fi it listened on went away: it can start again.
  interrupted,
  closed,
  replaced,
  countryChanged,

  /// Its country was locked: the list on this phone is deleted.
  locked,
}

/// The hub of [title] stopped: shown until it starts again or staff put it away.
class HubNotice {
  const HubNotice(this.distributionId, this.title, this.why);
  final String distributionId;
  final String title;
  final HubStop why;
}

typedef _Hosted = ({Session session, String title, InternetAddress address});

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
    Future<Directory> Function()? cacheDir,
    KeyStore? keys,
    Future<void> Function(String newKey)? rekey,
    HandoverStarter? startHandover,
    Confirm? confirm,
    this.hubAddresses = phoneWifiAddresses,
    bool? canHost,
    HubIdentities? hubIdentities,
  }) : // A named parameter cannot be private, so these two are not initializing formals.
       // ignore: prefer_initializing_formals
       _startHandover = startHandover,
       // ignore: prefer_initializing_formals
       _confirm = confirm,
       canHost = canHost ?? Platform.isAndroid,
       hubIdentities = hubIdentities ?? HubIdentities(),
       filesDir = filesDir ?? getApplicationSupportDirectory,
       clock = clock ?? DateTime.now,
       downloader = downloader ?? Downloader(api: api, db: db, clock: clock),
       wiper = Wiper(
         db: db,
         filesDir: filesDir ?? getApplicationSupportDirectory,
         cacheDir: cacheDir,
         keys: keys,
         api: api,
         rekey: rekey,
         clock: clock,
         hubIdentities: hubIdentities,
       ) {
    this.puller =
        puller ?? ChangesPuller(api: api, db: db, clock: clock, wiper: wiper);
    wiper.onChanged = _wiped;
    this.puller.beforePull ??= this.downloader.completePending;
    this.puller.afterPull ??= enforceRetention;
    this.puller.beforeLockdownWipe ??= _sendLast;
    this.puller.refreshKits ??= () => intakeKits.refreshAll();
    this.puller.refreshLockedKits ??= (token) =>
        intakeKits.refreshLocked(token);
    this.puller.onReachable = connection.report;
    this.puller.onFeed = _feedSaid;
    // Every HTTP answer (or none) tells whether the server is reachable, so the offline flag is never stale for long.
    api.onReachable = _serverReached;
    // Call: the queue is also sent when the phone regains a connection.
    connection.addListener(_connectionChanged);
    // Here and not on a screen: a hub also runs while the app is locked, when no screen of the app exists.
    signals.addListener(_signalled);
    sync.addListener(_hostingChanged);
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
  final HubIdentities hubIdentities;

  /// Only an Android phone can be the hub.
  final bool canHost;

  /// Where the hub of this phone may listen now, the best first.
  final Future<List<InternetAddress>> Function() hubAddresses;

  /// Asks the hub of a distribution (see [HubClient]).
  late final hub = HubClient(
    db,
    downloader.publicKey,
    clock,
    deviceId: api.deviceId,
    isOnline: () => connection.online == true,
    onAnswer: connection.reportHub,
  );

  /// Says that the hub on this phone stopped by itself, and why; null when there is nothing to say.
  final hubNotice = ValueNotifier<HubNotice?>(null);

  /// The server session ended while this phone is the hub: it goes on hosting and asks the lead to sign in again.
  final signInNeeded = ValueNotifier<bool>(false);

  _Hosted? _hosted;
  HubReceiver? _receiver;

  /// While [held] the hub of this phone takes nothing new and tells the other phones so. When this returns, what it was
  /// taking is saved. The hub goes on running, so letting go needs no new start.
  Future<void> holdHub(bool held) async {
    final receiver = _receiver;
    if (receiver == null) return;
    receiver.held = held;
    if (held) await db.transaction(() async {}); // after the one under way
  }

  /// The title of the distribution this phone is the hub of, or null.
  String? get hostedTitle => _hosted?.title;

  /// Starts the hub on this phone. False: this phone is not the hub its list names (download again to register it).
  /// Throws an [ApiError] when neither a hotspot nor Wi-Fi is on.
  Future<bool> startHub(
    String distributionId,
    Session session,
    HubIdentity identity,
  ) async {
    final country = session.countryId;
    if (country == null ||
        sync.country != country ||
        !canHost ||
        !session.leadCountryIds.contains(country)) {
      return false;
    }
    final address = (await hubAddresses()).firstOrNull;
    if (address == null) {
      throw const ApiError(code: 'hub_no_network', status: 409);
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
      onAccepted: () {
        queue.revision.value++;
        unawaited(flushQueue());
      },
    );
    final port = await receiver.listen(
      sync,
      address: address,
      identity: identity,
      port: hubPort,
      onStopped: () => unawaited(stopHub(HubStop.interrupted)),
    );
    if (port == null) return false;
    _receiver = receiver;
    _hosted = (
      session: session,
      title: (jsonDecode(active.headerJson) as Map)['title'] as String? ?? '',
      address: address,
    );
    hubNotice.value = null;
    connection.reportHub(true);
    await _keepServing(true);
    await db.setHubHosting(distributionId);
    return true;
  }

  /// Stops the hub on this phone. [why]: it was not staff who stopped it, so the phone says so.
  Future<void> stopHub([HubStop? why]) async {
    final id = sync.distribution;
    final hosted = _hosted;
    await sync.stopHosting();
    if (id == null) return;
    await db.setHubHosting(why == HubStop.interrupted ? id : null);
    if (why != null) hubNotice.value = HubNotice(id, hosted?.title ?? '', why);
  }

  /// Hosting ended, whoever ended it.
  void _hostingChanged() {
    if (sync.distribution != null || _hosted == null) return;
    _hosted = null;
    _receiver = null;
    _setSignInNeeded(false);
    connection.reportHub(false);
    unawaited(_keepServing(false));
  }

  static const _native = MethodChannel('us.thirdpillar.field/hub');

  /// The screen stays on, and if someone turns it off or opens another app, Android keeps this one running: without that
  /// it freezes the app and the other phones get no answer.
  Future<void> _keepServing(bool on) async {
    for (final method in ['keepScreenOn', 'keepServing']) {
      try {
        await _native.invokeMethod<void>(method, on);
      } on PlatformException {
        continue; // the hub works; the start instructions say to keep the app open
      } on MissingPluginException {
        continue;
      }
    }
  }

  /// The hub this phone was meant to be did not come back with the app: says so (see [hubNotice]).
  Future<void> noticeStoppedHub() async {
    if (sync.distribution != null || hubNotice.value != null) return;
    final id = await db.hubHosting();
    if (id == null) return;
    final dist = await DistributionInfo.load(db, id);
    if (dist == null || !const {'pending', 'scheduled'}.contains(dist.status)) {
      await db.setHubHosting(null);
      return;
    }
    if (sync.distribution != null) return; // started meanwhile
    hubNotice.value = HubNotice(id, dist.title, HubStop.interrupted);
  }

  void dismissHubNotice() {
    hubNotice.value = null;
    unawaited(db.setHubHosting(null));
  }

  void _signalled() {
    switch (signals.status) {
      case ApiStatus.deviceRevoked || ApiStatus.deviceWipe:
        unawaited(sync.stop());
      case ApiStatus.unauthorized when _hostsUnsigned:
        // The other phones depend on this one: it goes on, without the server, until the lead signs in again.
        _setSignInNeeded(true);
        signals.clear();
      case ApiStatus.ok:
        _wipeReport = null; // the person has read it and starts again
      default:
    }
  }

  /// Hosting goes on without a server session only as long as the app opens offline (72 hours).
  bool get _hostsUnsigned {
    final contact = _hosted?.session.lastOnlineContact;
    if (contact == null) return false;
    final since = clock().difference(contact);
    return !since.isNegative && since <= offlineSessionLimit;
  }

  void _setSignInNeeded(bool needed) {
    connection.hold(needed);
    signInNeeded.value = needed;
  }

  /// Someone signed in. The hub goes on only for the same person in the same country; another person's sign-in took its
  /// list away.
  Future<void> signedIn(Session session) async {
    final hosted = _hosted;
    if (hosted != null) {
      if (hosted.session.userId == session.userId &&
          hosted.session.countryId == session.countryId &&
          session.leadCountryIds.contains(session.countryId)) {
        _hosted = (
          session: session,
          title: hosted.title,
          address: hosted.address,
        );
      } else {
        await stopHub();
      }
    }
    _setSignInNeeded(false);
    // The phone is online (the sign-in just reached the server).
    connection.report(true);
    unawaited(intakeKits.refreshAll(force: true));
  }

  /// The changes feed ends the hub of this phone: its distribution is over, or another phone is the hub now.
  Future<void> _feedSaid(String distributionId, Changes changes) async {
    if (sync.distribution != distributionId) return;
    if (changes.wipe != null ||
        const {'closed', 'cancelled'}.contains(changes.status)) {
      await stopHub(
        changes.wipeReason == 'lockdown' ? HubStop.locked : HubStop.closed,
      );
      return;
    }
    final now = changes.hub;
    if (now == null) return;
    final active = await DistributionInfo.activePackage(db, distributionId);
    final mine = active == null ? null : jsonDecode(active.manifestJson)['hub'];
    if (mine is Map && mine['fingerprint'] != now.fingerprint) {
      await stopHub(HubStop.replaced);
    }
  }

  /// Looks after the hub between pulls: is the network it listens on still there, or, on another phone, does it answer.
  Future<void> _watchHub() async {
    try {
      final hosted = _hosted;
      if (hosted != null) {
        final id = sync.distribution;
        if (id != null &&
            await DistributionInfo.activePackage(db, id) == null) {
          return await stopHub(HubStop.closed);
        }
        if (!(await hubAddresses()).contains(hosted.address)) {
          await stopHub(HubStop.interrupted);
        }
        return;
      }
      await _askHubs();
    } on Object {
      return; // it is looked at again with the next pull
    }
  }

  /// Asks the hub of each distribution under way, so the mode on screen is right before a family is at the table, and so
  /// a phone that used it learns when it has sent everything.
  Future<void> _askHubs() async {
    final now = clock();
    for (final row in await db.select(db.distributions).get()) {
      if (row.activatedAt == null) continue;
      if (jsonDecode(row.manifestJson)['hub'] == null) continue;
      final dist = DistributionInfo.fromHeader(
        jsonDecode(row.headerJson) as Map<String, dynamic>,
      );
      if (dist.date.compareTo(dayOf(now)) > 0 ||
          dist.lastDay.compareTo(dayOf(now)) < 0) {
        continue;
      }
      if (connection.online == true && !await db.hubUsed(dist.id)) continue;
      final answer = await hub.check(dist.id);
      if (_hosted != null) return; // this phone became the hub meanwhile
      if (answer.status == HubStatus.thisPhone) connection.reportHub(false);
      if (answer.pending != null) return; // it answered
    }
  }

  late final ChangesPuller puller;

  /// What the phone needs to register families without internet, per country.
  late final intakeKits = IntakeKitStore(
    db: db,
    api: api,
    wiper: wiper,
    clock: clock,
    beforeLockdownWipe: _sendLast,
  );

  /// The registrations of families made on this phone, with their photos and signatures.
  late final intakeFiles = IntakeFileStore(
    db: db,
    filesDir: filesDir,
    clock: clock,
  );
  late final intakeDrafts = DraftStore(
    db: db,
    kits: intakeKits,
    files: intakeFiles,
    clock: clock,
    onFinished: () {
      queue.revision.value++;
      unawaited(flushQueue());
    },
  );
  late final intakeCamera = IntakeCamera(
    db: db,
    files: intakeFiles,
    camera: photoCamera,
    resizer: resizer,
    cacheDir: wiper.cacheDir,
  );

  /// Who has the registrations open. The app lock takes every screen away; after it the home opens them again for the same person.
  String? registeringFor;

  /// A photo the camera was taking when Android ended the app, once per start (see [IntakeCamera.recover]).
  Future<void> recoverPhoto() => _photoRecovery ??= intakeCamera.recover();
  Future<void>? _photoRecovery;

  /// Deletes distributions and the whole phone (plan call 17).
  final Wiper wiper;

  /// Goes up when the signed-in person's session row changed under them (the country was switched): the root reads it again.
  final sessionChanged = ValueNotifier<int>(0);

  /// Works in [country] from now on without signing out: the session keeps the user and the token, the list reloads, and the
  /// puller follows. The queue is untouched: each saved item carries its own country.
  Future<void> switchCountry(CountryOption country) async {
    if (sync.country != country.id) {
      if (sync.distribution != null) await stopHub(HubStop.countryChanged);
      await sync.stop();
    }
    await db.setSessionCountry(country.id, country.code);
    sessionChanged.value++;
  }

  /// Goes up when the person signed out (the wipe is done): the screen at the root goes back to sign-in.
  final signedOut = ValueNotifier<int>(0);

  void _wiped() {
    if (_hosted != null) unawaited(_watchHub());
    puller.revision.value++;
    queue.revision.value++;
  }

  /// A revoked phone or a wipe order (plan call 11): sends what can be sent one last time, then deletes everything and
  /// tells the server. [WipeReport.lost] counts what could not be sent and went with it. A revoke and an order may be
  /// heard together, and each shows its own screen: both get the one wipe. Asked again before the person starts again (the
  /// app lock dropped the screen), the report still says what the earlier wipe deleted and that the server was told.
  Future<WipeReport> wipeDevice(WipeReason reason) =>
      _wiping ??= _wipe(reason).whenComplete(() => _wiping = null);

  Future<WipeReport>? _wiping;
  WipeReport? _wipeReport;

  Future<WipeReport> _wipe(WipeReason reason) async {
    await sync.stop();
    await _resumeKeptToken();
    // Forced: the offline flag may be stale, and what is not sent now is lost with the wipe.
    await flushQueue(force: true);
    queue.cancelRetry();
    final report = await wiper.all(reason: reason);
    final before = _wipeReport ?? const WipeReport();
    return _wipeReport = WipeReport(
      lost: before.lost + report.lost,
      confirmed: before.confirmed || report.confirmed,
    );
  }

  /// With nobody signed in, the kept token takes the place of the session for the last send. The countries are those of
  /// the queue, so the handovers this phone took as a hub go too; the server decides whether to take them.
  Future<void> _resumeKeptToken() => db.transaction(() async {
    if (await db.currentSession() != null) return;
    final kept = await db.keptToken();
    if (kept == null) return;
    final countries = {
      for (final row in await db.select(db.queueItems).get())
        QueueEntry.fromRow(row).countryId ?? '',
    }..remove('');
    await db.saveSession(
      userId: kept.userId,
      name: '',
      token: kept.token,
      leadCountryIds: countries.toList(),
    );
  });

  /// With nobody signed in, asks with the kept token whether this phone was revoked or ordered wiped, or a country of its
  /// person is locked: that must reach it without a sign-in. Any other answer, or none, changes nothing.
  /// [signedIn]: ask also with a session on the phone, one that pulls nothing (its sign-in is over).
  Future<void> checkOrder({bool signedIn = false}) async {
    final session = await db.currentSession();
    if (session != null && !signedIn) return;
    final token = session?.token ?? (await db.keptToken())?.token;
    if (token == null) return;
    try {
      await api.get('/api/field/config', bearer: token, quiet: true);
    } on ApiUnreachable {
      return;
    } on ApiError catch (e) {
      if (e.code == 'country_locked') return clearLocked(token);
      if (!const {'device_revoked', 'device_wipe'}.contains(e.code)) return;
      if (signals.status == ApiStatus.ok) signals.report(e);
    }
  }

  /// Sends what the phone still holds of the locked countries and deletes their lists, asking with [token], whose sign-in
  /// is over. One at a time.
  Future<void> clearLocked(String token) => _clearing ??= puller
      .pullLocked(token)
      .whenComplete(() => _clearing = null);
  Future<void>? _clearing;

  /// The last send before a lockdown wipe. Forced: what is not sent now is lost with the wipe, and a hub whose sign-in is
  /// over counts as offline. With no session (a 401 may have ended it a moment ago) the kept token stands in for it, as
  /// for a wipe; a sign-in made meanwhile is left alone.
  Future<void> _sendLast() => _alone(() async {
    final resumed = await db.currentSession() == null;
    if (resumed) await _resumeKeptToken();
    final token = (await db.currentSession())?.token;
    try {
      // One already running may be failing (it began offline, or without a session): this send gets its own try after it.
      if (queue.running) await flushQueue(force: true);
      await flushQueue(force: true);
    } finally {
      if (resumed) await _endSession(token);
    }
  });

  /// The server ended the sign-in of [token]: its session goes, once a last send under way no longer needs it. Another
  /// sign-in made meanwhile stays.
  Future<void> sessionOver(String? token) => _alone(() => _endSession(token));

  Future<void> _endSession(String? token) => db.transaction(() async {
    if ((await db.currentSession())?.token == token) await db.endSession();
  });

  /// Runs [work] after the one before it, so the session is never taken away from under a last send.
  Future<void> _alone(Future<void> Function() work) async {
    while (_busy != null) {
      await _busy!.future;
    }
    final mine = _busy = Completer<void>();
    try {
      await work();
    } finally {
      _busy = null;
      mine.complete();
    }
  }

  Completer<void>? _busy;

  /// Signs out: deletes everything on the phone and sends the person back to sign-in. Callers have asked what to do with
  /// anything unsent first (see `signOutFlow`).
  ///
  /// [expected] is what the person was shown and agreed to. If something is unsent that was not there then (a handover
  /// saved while the dialog was open), nothing is deleted and false is returned, so the caller asks again. Whether it
  /// worked or not, the screen at the root re-reads the session (so a failed wipe cannot leave it on a signed-out home).
  Future<bool> signOut({Unsent? expected}) async {
    await holdHub(true);
    if (expected != null && await wiper.unsent() != expected) {
      await holdHub(false);
      return false;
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
  /// be is reported on the queue screen as deleted unsent. With nobody signed in, a revoke or a wipe order is asked about
  /// first: that wipe still sends what waits, and would delete the report unseen. A registration goes the same way, 14 days
  /// after its last change.
  Future<void> enforceRetention() async {
    final due = await wiper.expired(now: clock(), serverDate: api.serverDate);
    if (due.isEmpty && !await wiper.intakesExpired()) return;
    await checkOrder();
    if (const {
      ApiStatus.deviceRevoked,
      ApiStatus.deviceWipe,
    }.contains(signals.status)) {
      return;
    }
    await flushQueue();
    await wiper.wipeExpired(now: clock(), serverDate: api.serverDate);
    await wiper.intakes(expiredOnly: true);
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

  /// Sends the queue: handovers and denials, their files, then registrations, with backoff on network trouble. Triggers: after every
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
    if (now == false) unawaited(_watchHub());
  }

  bool _serverAnswers = false;

  void _serverReached(bool reachable) {
    if (reachable && !_serverAnswers) unawaited(_endHubBypass());
    _serverAnswers = reachable;
    connection.report(reachable);
  }

  /// An approval to work without the hub ends when the server answers again (a 5xx is no answer).
  Future<void> _endHubBypass() async {
    try {
      await db.clearHubBypass();
    } on Object {
      return; // Confirm ends it too, with the next answer it gets
    }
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
        hub: hub.send,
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
    // A save without an answer is listed on the queue screen and counted on the home screen.
    queue.revision.value++;
    return true;
  }

  late final sync = HubSession(
    pull: (country) {
      if (signInNeeded.value) {
        // Nothing to pull with, but an order or a country lock still reaches the hub.
        unawaited(checkOrder(signedIn: true));
      } else if (_clearing == null) {
        unawaited(puller.pullAll(country));
      }
      unawaited(_watchHub());
    },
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
    unawaited(_watchHub());
    if (signInNeeded.value) return;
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

  /// The person signed in has the registration form on this phone.
  bool _hasKit = false;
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
    // The app lock drops this tree too, and the other phones still need the hub.
    if (_s.sync.distribution == null) _s.stopSync();
    // A sign-out question that was open went with the tree, unanswered.
    unawaited(_s.holdHub(false));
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
    await _s.recoverPhoto();
    // Plan call 17: a distribution 14 days past its date is deleted at start and whenever the app comes back, by the
    // phone's clock (the server's date is used at each contact, see [AppServices.enforceRetention]).
    try {
      await _s.enforceRetention();
    } on Object {
      // Not being able to delete now must not keep the app from opening; it is tried again at the next start or pull.
    }
    final row = await _readSession();
    if (!mounted) return;
    setState(() => _loaded = true);
    if (row == null) unawaited(_s.checkOrder());
    if (row != null) await _s.noticeStoppedHub();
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
        unawaited(_s.checkOrder(signedIn: true));
      }
    }
  }

  /// The session, and what it may be opened offline for (see [_mayOpen]).
  Future<SessionRow?> _readSession() async {
    final row = await _s.db.currentSession();
    final end = await latestDistributionEnd(_s.db);
    final hasKit = row != null && await _s.db.hasIntakeKit(row.userId);
    if (mounted) {
      setState(() {
        _session = row == null ? null : Session.fromRow(row);
        _distributionEnd = end;
        _hasKit = hasKit;
      });
    }
    return row;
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
      // Back to sign-in. Only the session goes; the queue of handovers stays on the phone, and the token for a later order.
      _s.stopSync();
      await _s.sessionOver((await _s.db.currentSession())?.token);
      if (await _s.db.currentSession() == null && mounted) {
        setState(() => _session = null);
      }
      // An order heard meanwhile is not cleared with it.
      if (_s.signals.status == ApiStatus.unauthorized) _s.signals.clear();
      // Why the sign-in ended may be a revoke, a wipe order or a country lock.
      unawaited(_s.checkOrder());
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
  /// contact, whatever the server session says. With the registration form on the phone: those 72 hours. With neither there
  /// is no end to hold to, so a session the server can still have alive (12 hours) opens.
  bool _mayOpen(Session s) {
    final now = _s.clock();
    final end = _distributionEnd;
    return end == null && !_hasKit
        ? s.withinServerSession(now)
        : s.canOpenOffline(now, distributionEnd: end, hasKit: _hasKit);
  }

  /// The wipe after a sign-out is done: back to the sign-in screen with nothing of the last user.
  Future<void> _signedOut() async {
    _popToRoot();
    final row = await _readSession();
    if (!mounted) return;
    if (row != null && row.countryId != null) _s.startSync(row.countryId!);
  }

  /// The country was switched: the session is read again and the puller moves to the new country.
  Future<void> _sessionChanged() async {
    final row = await _readSession();
    if (!mounted) return;
    final country = row?.countryId;
    if (country != null) _s.startSync(country);
  }

  Future<void> _signIn() async {
    final result = await _s.signIn.run(
      chooseCountry: (options) => pickCountry(context, options),
    );
    _s.config = result.config;
    _s.signals.clear();
    await _s.signedIn(result.session);
    // What was saved offline can go now.
    unawaited(_s.flushQueue(retryBlocked: true));
    final end = await latestDistributionEnd(_s.db);
    final hasKit = await _s.db.hasIntakeKit(result.session.userId);
    if (!mounted) return;
    setState(() {
      _session = result.session;
      _distributionEnd = end;
      _hasKit = hasKit;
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
        lost: () async => (await (_s.db.select(
          _s.db.queueItems,
        )..where((t) => t.status.equalsValue(QueueStatus.lost))).get()).length,
        changes: _s.queue.revision,
        onRecover: () async => recovery.send(
          await _s.signIn.oauth.idToken().timeout(const Duration(minutes: 5)),
        ),
      );
    }
    return HomeScreen(session: session, services: _s, onSignIn: _signIn);
  }
}
