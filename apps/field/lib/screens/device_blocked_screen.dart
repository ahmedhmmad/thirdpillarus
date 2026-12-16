import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../l10n/app_localizations.dart';

/// A revoked phone (403 `device_revoked`) or one ordered wiped (410 `device_wipe`). Says why; Task 17 sends what can be
/// sent and does the wipe.
class DeviceBlockedScreen extends StatelessWidget {
  const DeviceBlockedScreen({super.key, required this.error});

  final ApiError error;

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
                const Icon(Icons.phonelink_erase, size: 48),
                const SizedBox(height: 16),
                Text(
                  t.field_deviceBlocked_title,
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
                const SizedBox(height: 8),
                Text(errorText(context, error), textAlign: TextAlign.center),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
