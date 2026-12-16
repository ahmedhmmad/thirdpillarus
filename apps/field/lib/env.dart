/// Build-time settings, passed with `--dart-define=NAME=value`.
class Env {
  const Env._();

  static const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
  static const cognitoDomain = String.fromEnvironment('COGNITO_DOMAIN');
  static const cognitoClientId = String.fromEnvironment('COGNITO_CLIENT_ID');

  /// Ed25519 public key (base64) that verifies the signed offline package.
  static const fieldSigningPublicKey = String.fromEnvironment(
    'FIELD_SIGNING_PUBLIC_KEY',
  );
}
