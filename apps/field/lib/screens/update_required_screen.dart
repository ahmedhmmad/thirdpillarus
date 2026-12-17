import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../l10n/app_localizations.dart';

/// The server asked for a newer app (426). The queue on the phone is kept and is sent first (Task 16).
class UpdateRequiredScreen extends StatelessWidget {
  const UpdateRequiredScreen({super.key, required this.minVersion});

  final String minVersion;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final body = errorText(
      context,
      ApiError(
        code: 'app_update_required',
        status: 426,
        params: {'minVersion': minVersion},
      ),
    );
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.system_update, size: 48),
                const SizedBox(height: 16),
                Text(
                  t.field_updateRequired_title,
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
                const SizedBox(height: 8),
                Text(body, textAlign: TextAlign.center),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Shown while the phone sends what it holds before it says an update is required (plan call 17's update gate).
class SendingBeforeUpdateScreen extends StatelessWidget {
  const SendingBeforeUpdateScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const LinearProgressIndicator(),
                const SizedBox(height: 16),
                Text(
                  t.field_updateRequired_sending,
                  key: const Key('update-sending'),
                  textAlign: TextAlign.center,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
