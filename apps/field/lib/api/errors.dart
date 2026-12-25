import 'package:flutter/widgets.dart';

import '../l10n/app_localizations.dart';
import '../l10n/app_localizations_en.dart';
import '../l10n/error_texts.dart';
import '../widgets/latin_digits.dart' show isolatedDate;

final _date = RegExp(
  r'^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$',
);

/// The API refused: `{ error, message, params }`. [message] is English for logs only; people see [errorText].
class ApiError implements Exception {
  const ApiError({
    required this.code,
    required this.status,
    this.params = const {},
    this.message = '',
  });

  /// Reads an error body; anything that is not `{ error, ... }` JSON (a proxy page, say) becomes `http_<status>`.
  factory ApiError.fromBody(int status, Object? body) {
    if (body is Map && body['error'] is String) {
      final params = body['params'];
      return ApiError(
        code: body['error'] as String,
        status: status,
        params: params is Map ? Map<String, Object?>.from(params) : const {},
        message: body['message'] is String ? body['message'] as String : '',
      );
    }
    return ApiError(code: 'http_$status', status: status);
  }

  final String code;
  final int status;
  final Map<String, Object?> params;
  final String message;

  @override
  String toString() => 'ApiError($status $code)';
}

/// No answer: timeout, no connection or the server not reachable. Not a refusal.
class ApiUnreachable implements Exception {
  const ApiUnreachable(this.reason);
  final String reason;

  @override
  String toString() => 'ApiUnreachable($reason)';
}

String _param(AppLocalizations t, ApiError e, String name) {
  final v = e.params[name];
  if (v == null) return '';
  // Role and permission codes read as their names; everything else is shown as the server sent it.
  if (name == 'needsRole') {
    return '$v'
        .split(', ')
        .map(
          (role) => switch (role) {
            'country_manager' => t.field_role_countryManager,
            'case_worker' => t.field_role_caseWorker,
            'intake_only' => t.field_role_intakeOnly,
            _ => role,
          },
        )
        .join(', ');
  }
  if (name == 'missingPermission' && v == 'distributions') {
    return t.field_role_editDistributions;
  }
  if (name == 'needsPermission' && v == 'approve_overrides') {
    return t.field_role_approveOverrides;
  }
  if ((name == 'missingPermission' || name == 'needsPermission') &&
      v == 'assistance_log') {
    return t.field_role_logAssistance;
  }
  if ((name == 'missingPermission' || name == 'needsPermission') &&
      v == 'intake') {
    return t.field_role_registerFamilies;
  }
  final text = '$v';
  return t.localeName.startsWith('ar') && _date.hasMatch(text)
      ? isolatedDate(text)
      : text;
}

/// The text of [error] in the user's language, or null when the code has none (a proxy error, a code newer than this app).
String? knownErrorText(AppLocalizations t, ApiError error) =>
    errorTextFor(t, error.code, (name) => _param(t, error, name));

/// The ARB text `errors_<code>` filled from the params, or the generic error text. Never the raw code.
String errorText(BuildContext context, ApiError error) {
  final t = AppLocalizations.of(context);
  return knownErrorText(t, error) ?? t.common_error;
}

/// Whether `errors_<code>` exists, for the test that every ARB error is reachable from its code.
bool hasErrorText(String code) =>
    errorTextFor(AppLocalizationsEn(), code, (_) => '') != null;
