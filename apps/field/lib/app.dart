import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'api/client.dart';
import 'api/errors.dart';
import 'auth/session.dart';
import 'auth/sign_in.dart';
import 'data/db.dart';
import 'l10n/app_localizations.dart';
import 'screens/device_blocked_screen.dart';
import 'screens/home_screen.dart';
import 'screens/sign_in_screen.dart';
import 'screens/update_required_screen.dart';
import 'security/app_lock.dart';
import 'security/app_lock_gate.dart';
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
  }) : clock = clock ?? DateTime.now;

  final AppDatabase db;
  final AppLock lock;
  final ApiClient api;
  final ApiSignals signals;
  final SignIn signIn;
  final DateTime Function() clock;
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
    return MaterialApp(
      onGenerateTitle: (context) => AppLocalizations.of(context).app_name,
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
        return Theme(
          data: AppTheme.light(languageCode: code),
          child: child!,
        );
      },
      // Locked, the gate builds nothing of the app: no sign-in, no session, no data.
      home: services == null
          ? const _Loading()
          : AppLockGate(
              lock: services.lock,
              child: SessionRoot(services: services),
            ),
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

class _SessionRootState extends State<SessionRoot> {
  Session? _session;
  DateTime? _distributionEnd;
  bool _loaded = false;

  AppServices get _s => widget.services;

  @override
  void initState() {
    super.initState();
    _s.signals.addListener(_signalled);
    _load();
  }

  @override
  void dispose() {
    _s.signals.removeListener(_signalled);
    super.dispose();
  }

  Future<void> _load() async {
    final row = await _s.db.currentSession();
    final end = await latestDistributionEnd(_s.db);
    if (!mounted) return;
    setState(() {
      _session = row == null ? null : Session.fromRow(row);
      _distributionEnd = end;
      _loaded = true;
    });
  }

  Future<void> _signalled() async {
    if (_s.signals.status == ApiStatus.unauthorized) {
      // Back to sign-in. Only the session goes; the queue of handovers stays on the phone.
      await _s.db.clearSession();
      _s.signals.clear();
      if (mounted) setState(() => _session = null);
    } else if (mounted) {
      setState(() {});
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

  Future<void> _signIn() async {
    final result = await _s.signIn.run();
    _s.signals.clear();
    final end = await latestDistributionEnd(_s.db);
    if (!mounted) return;
    setState(() {
      _session = result.session;
      _distributionEnd = end;
    });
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
        return UpdateRequiredScreen(minVersion: _s.signals.minVersion ?? '');
      case ApiStatus.deviceRevoked:
        return const DeviceBlockedScreen(
          error: ApiError(code: 'device_revoked', status: 403),
        );
      case ApiStatus.deviceWipe:
        return const DeviceBlockedScreen(
          error: ApiError(code: 'device_wipe', status: 410),
        );
      case ApiStatus.ok:
      case ApiStatus.unauthorized:
        break;
    }
    final session = _session;
    if (session == null || !_mayOpen(session)) {
      return SignInScreen(onSignIn: _signIn);
    }
    return HomeScreen(session: session);
  }
}
