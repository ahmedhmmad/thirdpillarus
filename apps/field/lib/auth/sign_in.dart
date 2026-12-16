import 'package:flutter_appauth/flutter_appauth.dart';

import '../api/client.dart';
import '../api/field_config.dart';
import '../data/db.dart';
import '../env.dart';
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

  static const redirectUrl = 'us.thirdpillar.field://auth';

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
/// refusal is thrown as it came (an [ApiError] names what is wrong) and stores nothing; the queue is never touched.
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

  /// The first country in which this user holds the `distributions` permission, or null.
  static String? _distributionCountry(Map<String, dynamic> me) {
    final countries = me['countries'];
    if (countries is! List) return null;
    for (final c in countries) {
      if (c is Map &&
          c['countryId'] is String &&
          c['permissions'] is List &&
          (c['permissions'] as List).contains('distributions')) {
        return c['countryId'] as String;
      }
    }
    return null;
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

  /// Countries where this user holds `approve_overrides` (a Country Manager): they may send saved handovers of others.
  static List<String> _leadCountries(Map<String, dynamic> me) {
    final countries = me['countries'];
    if (countries is! List) return const [];
    return [
      for (final c in countries)
        if (c is Map &&
            c['countryId'] is String &&
            c['permissions'] is List &&
            (c['permissions'] as List).contains('approve_overrides'))
          c['countryId'] as String,
    ];
  }

  Future<SignInResult> run() async {
    final idToken = await oauth.idToken();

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

    await api.post(
      '/api/field/devices',
      body: await device.registration(appVersion),
      bearer: token,
      timeout: _patience,
    );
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
    final countryId = _distributionCountry(me);
    final countryCode = _codeOf(me, countryId);
    final leadCountryIds = _leadCountries(me);
    final now = _clock();
    await db.saveSession(
      userId: exchanged['userId'] as String,
      name: name,
      token: token,
      lastOnlineContact: now,
      countryId: countryId,
      countryCode: countryCode,
      leadCountryIds: leadCountryIds,
    );
    api.timeout = config.onlineTimeout;
    return SignInResult(
      session: Session(
        userId: exchanged['userId'] as String,
        name: name,
        token: token,
        lastOnlineContact: now,
        countryId: countryId,
        countryCode: countryCode,
        leadCountryIds: leadCountryIds,
      ),
      config: config,
    );
  }
}
