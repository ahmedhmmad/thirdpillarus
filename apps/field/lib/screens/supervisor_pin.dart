import 'dart:convert';

import 'package:drift/drift.dart' show Value;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../app.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../security/supervisor_pin.dart';
import '../widgets/latin_digits.dart';
import '../widgets/notice_dialog.dart';

Future<String?> _enter(BuildContext context, String action) async {
  final t = AppLocalizations.of(context);
  var value = '';
  return showDialog<String>(
    context: context,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, refresh) => AlertDialog(
        title: Text(t.field_pin_enter),
        content: TextField(
          autofocus: true,
          obscureText: true,
          enableSuggestions: false,
          autocorrect: false,
          enableInteractiveSelection: false,
          keyboardType: TextInputType.number,
          textDirection: TextDirection.ltr,
          inputFormatters: [
            const LatinDigits(),
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(6),
          ],
          onChanged: (next) => refresh(() => value = next),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(t.common_cancel),
          ),
          FilledButton(
            onPressed: value.length == 6
                ? () => Navigator.pop(ctx, value)
                : null,
            child: Text(action),
          ),
        ],
      ),
    ),
  );
}

Future<String?> _choose(
  BuildContext context,
  Map<String, String> names, {
  String? why,
}) {
  final t = AppLocalizations.of(context);
  if (names.isEmpty) throw const ApiError(code: 'pin_missing', status: 403);
  return showDialog<String>(
    context: context,
    builder: (ctx) => SimpleDialog(
      title: Text(t.field_pin_choose),
      children: [
        if (why != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
            child: Text(why),
          ),
        for (final entry in names.entries)
          ListTile(
            title: Text(entry.value),
            onTap: () => Navigator.pop(ctx, entry.key),
          ),
        TextButton(
          onPressed: () => Navigator.pop(ctx),
          child: Text(t.common_cancel),
        ),
      ],
    ),
  );
}

Future<void> setupSupervisor(
  BuildContext context,
  AppServices services,
  Session session,
  String distribution,
) async {
  final t = AppLocalizations.of(context);
  final country = session.countryId!;
  final url = '/api/field/distributions/$distribution/supervisor-pin';
  final headers = {'x-country-id': country};
  final messenger = ScaffoldMessenger.of(context);
  try {
    final action = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: Text(t.field_pin_setup),
        children: [
          if (session.leadCountryIds.contains(country)) ...[
            ListTile(
              title: Text(t.field_pin_issue),
              onTap: () => Navigator.pop(ctx, 'issue'),
            ),
            ListTile(
              title: Text(t.field_pin_replace),
              subtitle: Text(t.field_pin_replaceHelp),
              onTap: () => Navigator.pop(ctx, 'replace'),
            ),
          ],
          ListTile(
            title: Text(t.field_pin_enroll),
            onTap: () => Navigator.pop(ctx, 'enroll'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(t.common_cancel),
          ),
        ],
      ),
    );
    if (action == null || !context.mounted) return;
    final device = await services.api.deviceId();
    if (!context.mounted) return;
    final String supervisor;
    final String name;
    final String pin;
    if (action != 'enroll') {
      final response = await services.api.post(
        url,
        headers: headers,
        body: {if (action == 'replace') 'replace': true},
        timeout: ApiClient.backgroundTimeout,
      );
      pin = (response as Map)['pin'] as String;
      supervisor = session.userId;
      name = session.name;
      if (!context.mounted) return;
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        // The PIN is never shown again: only OK closes it, not the back button.
        builder: (ctx) => PopScope(
          canPop: false,
          child: AlertDialog(
            title: Text(t.field_pin_keep),
            content: Text(
              pin,
              textDirection: TextDirection.ltr,
              textAlign: TextAlign.center,
              style: Theme.of(ctx).textTheme.headlineMedium,
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: Text(MaterialLocalizations.of(ctx).okButtonLabel),
              ),
            ],
          ),
        ),
      );
    } else {
      final response = await services.api.get(url, headers: headers);
      final names = {
        for (final item in (response as Map)['items'] as List)
          item['id'] as String: item['name'] as String,
      };
      if (!context.mounted) return;
      final chosen = await _choose(context, names);
      if (chosen == null || !context.mounted) return;
      supervisor = chosen;
      name = names[chosen]!;
      final entered = await _enter(context, t.field_pin_enroll);
      if (entered == null) return;
      pin = entered;
    }
    if (!context.mounted) return;
    final approval = await services.api.post(
      '$url/enroll',
      headers: headers,
      body: {'supervisorId': supervisor, 'pin': pin},
      timeout: ApiClient.backgroundTimeout,
    );
    if (approval is! Map || approval['supervisorId'] != supervisor) {
      throw const ApiError(code: 'pin_denied', status: 403);
    }
    final scope = SupervisorScope(country, distribution, supervisor, device);
    if (!await SupervisorPins().enroll(scope, pin)) {
      throw const ApiError(code: 'pin_locked', status: 423);
    }
    await services.db.transaction(() async {
      final active = await DistributionInfo.activePackage(
        services.db,
        distribution,
      );
      if (active == null) {
        throw const ApiError(code: 'pin_missing', status: 403);
      }
      final meta = jsonDecode(active.manifestJson) as Map<String, dynamic>;
      meta['supervisors'] = {...?meta['supervisors'] as Map?, supervisor: name};
      await (services.db.update(services.db.distributions)
            ..where((d) => d.packageId.equals(active.packageId)))
          .write(DistributionsCompanion(manifestJson: Value(jsonEncode(meta))));
    });
    if (context.mounted) {
      messenger.showSnackBar(SnackBar(content: Text(t.field_pin_ready)));
    }
  } on Object catch (e) {
    if (context.mounted) {
      await showNotice(
        context,
        (e is ApiError ? knownErrorText(t, e) : null) ?? t.field_pin_failed,
      );
    }
  }
}

/// Asks an enrolled supervisor for their PIN on this phone; null when nobody gave it. [why] is what they approve, said
/// above the names, and [action] the button's text.
Future<String?> approveSupervisor(
  BuildContext context,
  AppServices services,
  String country,
  String distribution, {
  String? why,
  String? action,
  Future<void> Function(String supervisor, String pin)? onApproved,
}) async {
  final active = await DistributionInfo.activePackage(
    services.db,
    distribution,
  );
  if (active == null || !context.mounted) return null;
  final names =
      (jsonDecode(active.manifestJson)['supervisors'] as Map?)
          ?.cast<String, String>() ??
      <String, String>{};
  final supervisor = await _choose(context, names, why: why);
  if (supervisor == null || !context.mounted) return null;
  final pin = await _enter(
    context,
    action ?? AppLocalizations.of(context).field_pin_verify,
  );
  if (pin == null) return null;
  final scope = SupervisorScope(
    country,
    distribution,
    supervisor,
    await services.api.deviceId(),
  );
  switch (await SupervisorPins().check(scope, pin)) {
    case PinResult.accepted:
      await onApproved?.call(supervisor, pin);
      return supervisor;
    case PinResult.locked:
      throw const ApiError(code: 'pin_locked', status: 423);
    case PinResult.missing:
      throw const ApiError(code: 'pin_missing', status: 403);
    case PinResult.wrong:
      throw const ApiError(code: 'pin_denied', status: 403);
  }
}
