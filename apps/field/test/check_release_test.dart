import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';

import '../tool/check_release.dart' as release;

void main() {
  final settings = {
    'API_BASE_URL': 'https://api.organization.org',
    'COGNITO_DOMAIN': 'login.organization.org',
    'COGNITO_CLIENT_ID': 'client123',
    'FIELD_SIGNING_PUBLIC_KEY': base64.encode(List.filled(32, 1)),
  };
  test('accept public settings and reject incomplete or extra fields', () {
    expect(release.validSettings(settings), isTrue);
    expect(release.validSettings({...settings, 'EXTRA': 'value'}), isFalse);
    for (final field in settings.keys) {
      expect(release.validSettings({...settings}..remove(field)), isFalse);
      expect(release.validSettings({...settings, field: ''}), isFalse);
    }
    expect(
      release.validSettings({...settings, 'FIELD_SIGNING_PUBLIC_KEY': 'AAAA'}),
      isFalse,
    );
  });
  test('reject unsafe origins and common test settings', () {
    for (final url in [
      'http://a.org',
      'https://localhost',
      'https://127.0.0.1',
      'https://staging.a.org',
      'https://origin-staging.a.org',
      'https://bms-staging-1.auth.us-east-1.amazoncognito.com',
      'https://user@a.org',
      'https://a.org?param',
      'https://a.org/login',
      'https://a.org#fragment',
    ]) {
      expect(release.validOrigin(url), isFalse, reason: url);
    }
  });
}
