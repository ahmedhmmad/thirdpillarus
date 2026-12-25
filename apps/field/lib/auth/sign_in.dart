import 'package:flutter/foundation.dart';
import 'package:flutter_appauth/flutter_appauth.dart';

import '../api/client.dart';
import '../api/field_config.dart';
import '../data/db.dart';
import '../env.dart';
import '../sync/downloader.dart' show deleteAllDistributionData;
import 'device.dart';
import 'session.dart';

/// The person closed the Cognito page without signing in. Not an error to show.
class SignInCancelled implements Exception {
  const SignInCancelled();
}

/// The build has no Cognito settings (no `--dart-define`).
class NotConfigured implements Exception {
  const NotConfigured();
}

/// Gets a Cognito ID token (the hosted UI, Authorization Code with PKCE).
abstract class OAuthFlow {
  Future<String> idToken();
}

class AppAuthFlow implements OAuthFlow {
  AppAuthFlow({
    FlutterAppAuth? appAuth,
    this.domain = Env.cognitoDomain,
    this.clientId = Env.cognitoClientId,
  }) : _appAuth = appAuth ?? const FlutterAppAuth();

  /// The Android release is another app than the test build (android/app/build.gradle.kts), so the browser can only
  /// return to the one that asked. iOS has one identity, the production one.
  static String redirectFor({
    required bool release,
    required TargetPlatform platform,
  }) => !release && platform == TargetPlatform.android
      ? 'us.thirdpillar.field.test://auth'
      : 'us.thirdpillar.field://auth';

  static String get redirectUrl =>
      redirectFor(release: kReleaseMode, platform: defaultTargetPlatform);

  final FlutterAppAuth _appAuth;
  final String domain;
  final String clientId;

  @override
  Future<String> idToken() async {
    if (domain.isEmpty || clientId.isEmpty) throw const NotConfigured();
    final host = domain.startsWith('http') ? domain : 'https://$domain';
    try {
      final result = await _appAuth.authorizeAndExchangeCode(
        AuthorizationTokenRequest(
          clientId,
          redirectUrl,
          // Local sign-out cannot clear the browser's managed login session.
          promptValues: const ['login'],
          serviceConfiguration: AuthorizationServiceConfiguration(
            authorizationEndpoint: '$host/oauth2/authorize',
            tokenEndpoint: '$host/oauth2/token',
          ),
          scopes: const ['openid', 'email', 'profile'],
        ),
      );
      final token = result.idToken;
      if (token == null || token.isEmpty) {
        throw StateError('Cognito returned no ID token');
      }
      return token;
    } on FlutterAppAuthUserCancelledException {
      throw const SignInCancelled();
    }
  }
}

class SignInResult {
  const SignInResult({required this.session, required this.config});
  final Session session;
  final FieldConfig config;
}

/// Signs in: Cognito, then `POST /api/auth/exchange` as client `field`, `POST /api/field/devices`, `GET /api/me` and
/// `GET /api/field/config`. Only when all of them answer is the session stored, with this online contact's time. Any
/// refusal is thrown as it came (an [ApiError] names what is wrong) and stores no session; the queue is never touched. Once
/// the phone is registered its token is kept (see [AppDatabase.keepToken]): a blocked phone sends and confirms with it.
class SignIn {
  SignIn({
    required this.oauth,
    required this.api,
    required this.db,
    required this.device,
    required this.appVersion,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final OAuthFlow oauth;
  final ApiClient api;
  final AppDatabase db;
  final DeviceIdentity device;
  final String appVersion;
  final DateTime Function() _clock;

  /// A slow connection must not fail the sign-in as an online scan would.
  static const _patience = Duration(seconds: 30);

  /// Every country in which this user holds [permission].
  static List<String> _countriesWith(
    Map<String, dynamic> me,
    String permission,
  ) {
    final countries = me['countries'];
    if (countries is! List) return const [];
    return [
      for (final c in countries)
        if (c is Map &&
            c['countryId'] is String &&
            c['permissions'] is List &&
            (c['permissions'] as List).contains(permission))
          c['countryId'] as String,
    ];
  }

  /// The short code the server gives [countryId] ("GZ").
  static String? _codeOf(Map<String, dynamic> me, String? countryId) {
    final countries = me['countries'];
    if (countries is! List || countryId == null) return null;
    for (final c in countries) {
      if (c is Map && c['countryId'] == countryId && c['code'] is String) {
        final code = c['code'] as String;
        return code.isEmpty ? null : code;
      }
    }
    return null;
  }

  /// [chooseCountry] is asked when more than one country qualifies; it returns the one to work in (null: the person gave up, which
  /// is a [SignInCancelled]). Without it the first country is taken.
  Future<SignInResult> run({
    Future<CountryOption?> Function(List<CountryOption> options)? chooseCountry,
  }) async {
    // Bound only the browser step. A late callback must never start an exchange.
    final idToken = await oauth.idToken().timeout(const Duration(minutes: 5));

    final exchanged = await api.post(
      '/api/auth/exchange',
      body: {
        'idToken': idToken,
        'client': 'field',
        'deviceId': await device.id(),
      },
      auth: false,
      timeout: _patience,
    ) as Map<String, dynamic>;
    final token = exchanged['token'] as String;
    final userId = exchanged['userId'] as String;

    await api.post(
      '/api/field/devices',
      body: await device.registration(appVersion),
      bearer: token,
      timeout: _patience,
    );
    // Before /me: its refusal of a blocked phone starts the wipe at once. After the registration: a person refused there
    // must not replace the token of the phone's owner.
    await db.keepToken(userId, token);
    final me = await api.get(
      '/api/me',
      bearer: token,
      timeout: _patience,
    ) as Map<String, dynamic>;
    final config = FieldConfig.fromJson(
      await api.get('/api/field/config', bearer: token, timeout: _patience)
          as Map<String, dynamic>,
    );

    final nameAr = me['name_ar'] as String?;
    final name = (me['locale'] == 'ar' && nameAr != null && nameAr.isNotEmpty)
        ? nameAr
        : me['name_en'] as String;
    final distributing = _countriesWith(me, 'distributions');
    final registering = _countriesWith(me, 'intake');
    // In the order the server names them, a country with both once.
    final options = [
      for (final c in switch (me['countries']) {
        final List countries => countries,
        _ => const [],
      })
        if (c is Map &&
            (distributing.contains(c['countryId']) ||
                registering.contains(c['countryId'])))
          CountryOption(
            id: c['countryId'] as String,
            code: c['code'] is String ? c['code'] as String : '',
          ),
    ];
    var countryId = options.isEmpty ? null : options.first.id;
    if (options.length > 1 && chooseCountry != null) {
      final chosen = await chooseCountry(options);
      if (chosen == null) throw const SignInCancelled();
      countryId = chosen.id;
    }
    final countryCode = _codeOf(me, countryId);
    // A Country Manager holds this one: they may host a distribution hub.
    final leadCountryIds = _countriesWith(me, 'approve_overrides');
    final now = _clock();
    // Another person's downloaded lists and registration form never stay on the phone for the next one: they are deleted
    // before anything is shown. (The queue and the unfinished registrations stay: they have owner rules of their own, and
    // what is unsent still belongs to whoever saved it.)
    if (await db.lastUserId() != userId) {
      await deleteAllDistributionData(db);
      await db.delete(db.intakeKits).go();
    }
    await db.setLastUserId(userId);
    await db.saveSession(
      userId: userId,
      name: name,
      token: token,
      lastOnlineContact: now,
      countryId: countryId,
      countryCode: countryCode,
      leadCountryIds: leadCountryIds,
      countriesJson: CountryOption.listToJson(options),
      intakeCountryIds: registering,
      distributionCountryIds: distributing,
    );
    api.timeout = config.onlineTimeout;
    return SignInResult(
      session: Session(
        userId: userId,
        name: name,
        token: token,
        lastOnlineContact: now,
        countryId: countryId,
        countryCode: countryCode,
        leadCountryIds: leadCountryIds,
        countries: options.length > 1 ? options : const [],
        intakeCountryIds: registering,
        distributionCountryIds: distributing,
      ),
      config: config,
    );
  }
}
