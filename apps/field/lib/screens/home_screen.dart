import 'package:flutter/material.dart';

import '../app.dart';
import '../auth/session.dart';
import 'distributions_screen.dart';

/// Keep the same distribution state while switching signed-in destinations.
class HomeScreen extends StatelessWidget {
  const HomeScreen({
    super.key,
    required this.session,
    required this.services,
    this.onSignIn,
  });

  final Session session;
  final AppServices services;
  final Future<void> Function()? onSignIn;

  @override
  Widget build(BuildContext context) => DistributionsScreen(
    session: session,
    services: services,
    navigation: true,
    onSignIn: onSignIn,
  );
}
