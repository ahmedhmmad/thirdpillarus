import 'package:flutter/material.dart';

import '../auth/session.dart';
import '../l10n/app_localizations.dart';
import '../theme.dart';

/// Asks which country to work in, when the person may run distributions in several (at sign-in, and from the distributions
/// screen's app bar). Mockup gap: built from the app theme (navy and cream, the same rows as the station picker). Null: the
/// person closed it without choosing.
Future<CountryOption?> pickCountry(
  BuildContext context,
  List<CountryOption> options, {
  String? current,
}) {
  final t = AppLocalizations.of(context);
  final theme = Theme.of(context);
  return showDialog<CountryOption>(
    context: context,
    builder: (context) => SimpleDialog(
      key: const Key('country-picker'),
      backgroundColor: AppColors.cream,
      title: Text(t.field_country_title),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 12),
          child: Text(
            t.field_country_hint,
            style: theme.textTheme.bodyMedium?.copyWith(color: AppColors.slate),
          ),
        ),
        for (final o in options)
          SimpleDialogOption(
            key: Key('country-${o.code}'),
            onPressed: () => Navigator.of(context).pop(o),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    t.field_country_option(o.code),
                    style: theme.textTheme.titleMedium,
                  ),
                ),
                if (o.id == current)
                  const Icon(Icons.check, color: AppColors.navy),
              ],
            ),
          ),
      ],
    ),
  );
}
