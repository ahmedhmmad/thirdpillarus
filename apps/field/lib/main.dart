import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import 'api/client.dart';
import 'app.dart';
import 'auth/device.dart';
import 'auth/sign_in.dart';
import 'data/db.dart';
import 'data/key_store.dart';
import 'env.dart';
import 'l10n/app_localizations.dart';
import 'security/app_lock.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final AppServices services;
  try {
    services = await _start();
  } catch (e) {
    // The saved data cannot be opened (for instance KeyStoreCorrupt): stop, say so, and touch nothing.
    runApp(_StartFailed(error: e));
    return;
  }
  runApp(BmsFieldApp(services: services));
}

/// Opens the encrypted database, then builds what the app runs on. The lock is closed until the person unlocks it.
Future<AppServices> _start() async {
  final keys = KeyStore();
  final db = await openDatabase(keyStore: keys);
  final device = DeviceIdentity();
  final signals = ApiSignals();
  final api = ApiClient(
    baseUrl: Env.apiBaseUrl,
    httpClient: http.Client(),
    deviceId: device.id,
    appVersion: Env.appVersion,
    token: () async => (await db.currentSession())?.token,
    signals: signals,
  );
  final services = AppServices(
    db: db,
    lock: AppLock(LocalAuthAuthenticator()),
    keys: keys,
    cacheDir: getTemporaryDirectory,
    // A wipe replaces the database key; SQLCipher re-encrypts the open database under the new one first.
    rekey: (newKey) => db.customStatement('PRAGMA rekey = "x\'$newKey\'";'),
    api: api,
    signals: signals,
    signIn: SignIn(
      oauth: AppAuthFlow(),
      api: api,
      db: db,
      device: device,
      appVersion: Env.appVersion,
    ),
  );
  await services.restoreLanguage();
  return services;
}

class _StartFailed extends StatelessWidget {
  const _StartFailed({required this.error});

  final Object error;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Builder(
        builder: (context) => Scaffold(
          body: SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Center(
                child: Text(
                  AppLocalizations.of(context).field_startFailed,
                  textAlign: TextAlign.center,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
