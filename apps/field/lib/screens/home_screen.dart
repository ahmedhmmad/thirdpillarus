import 'package:flutter/material.dart';

import '../app.dart';
import '../auth/session.dart';
import 'distributions_screen.dart';

/// The signed-in app: for now its only screen is the distributions list.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.session, required this.services});

  final Session session;
  final AppServices services;

  @override
  Widget build(BuildContext context) =>
      DistributionsScreen(session: session, services: services);
}
