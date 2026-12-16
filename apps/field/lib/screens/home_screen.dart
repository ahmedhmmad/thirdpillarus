import 'package:flutter/material.dart';

import '../auth/session.dart';
import '../l10n/app_localizations.dart';

/// Placeholder for the signed-in app: the distribution list comes in Task 12.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.session});

  final Session session;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(child: Text(t.field_home_signedInAs(session.name))),
      ),
    );
  }
}
