/// Build-time settings, passed with `--dart-define=NAME=value`.
class Env {
  const Env._();

  /// The app's own version, sent as X-App-Version and at device registration. Keep equal to `version:` in pubspec.yaml
  /// (a test checks it).
  static const appVersion = '0.1.0';

  static const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
  static const cognitoDomain = String.fromEnvironment('COGNITO_DOMAIN');
  static const cognitoClientId = String.fromEnvironment('COGNITO_CLIENT_ID');

  /// Ed25519 public key (base64) that verifies the signed offline package.
  static const fieldSigningPublicKey = String.fromEnvironment(
    'FIELD_SIGNING_PUBLIC_KEY',
  );
}
