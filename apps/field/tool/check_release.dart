import 'dart:convert';
import 'dart:io';

// Only public client settings belong in the compiled app.
const fields = {
  'API_BASE_URL',
  'COGNITO_DOMAIN',
  'COGNITO_CLIENT_ID',
  'FIELD_SIGNING_PUBLIC_KEY',
};

bool validOrigin(String value, {bool allowHost = false}) {
  final input = allowHost && !value.contains('://') ? 'https://$value' : value;
  final uri = Uri.tryParse(input);
  if (uri == null ||
      uri.scheme != 'https' ||
      uri.hasQuery ||
      uri.hasFragment ||
      uri.userInfo.isNotEmpty ||
      uri.path.isNotEmpty ||
      input.contains('@')) {
    return false;
  }
  final labels = uri.host.split('.');
  return labels.length > 1 &&
      labels.every(
        (s) => RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$').hasMatch(s),
      ) &&
      RegExp(r'^[a-z]{2,}$').hasMatch(labels.last) &&
      !labels.any(
        const {
          'localhost',
          'local',
          'invalid',
          'test',
          'example',
          'demo',
        }.contains,
      ) &&
      // Also as a part of a name: a release is the production app and must never talk to the test system.
      !uri.host.contains('staging');
}

bool validSettings(Object? data) {
  if (data is! Map<String, dynamic> || data.length != fields.length) {
    return false;
  }
  for (final key in fields) {
    final value = data[key];
    if (value is! String || value.isEmpty || value.trim() != value) {
      return false;
    }
  }
  try {
    final key = base64.decode(data['FIELD_SIGNING_PUBLIC_KEY'] as String);
    return key.length == 32 &&
        key.any((byte) => byte != 0) &&
        validOrigin(data['API_BASE_URL'] as String) &&
        validOrigin(data['COGNITO_DOMAIN'] as String, allowHost: true) &&
        RegExp(r'^[a-zA-Z0-9_]+$')
            .hasMatch(data['COGNITO_CLIENT_ID'] as String);
  } on FormatException {
    return false;
  }
}

void main(List<String> args) {
  try {
    if (args.length == 1 &&
        validSettings(jsonDecode(File(args.single).readAsStringSync()))) {
      stdout.writeln(
        'Client settings passed structural checks. Confirm production identities separately.',
      );
      return;
    }
  } on Object {
    // File and parser exceptions can contain paths or configuration values.
  }
  stderr.writeln(
    'Release settings rejected. Check the four public fields in the release runbook.',
  );
  exitCode = 1;
}
