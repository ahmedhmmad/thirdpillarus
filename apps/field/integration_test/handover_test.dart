import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:integration_test/integration_test.dart';

import '../test/journey/journey_support.dart';

/// The Phase 3c handover journey on a device or emulator (`flutter test integration_test`): the same journey body as
/// `test/journey/handover_journey_test.dart`, but the fake API (replaying the answers recorded from the real API's journey
/// test, signed with a test key) is served from a Dart `HttpServer` inside the test and the app talks to it over a real
/// socket. The sign-in is skipped by writing the session into the database: the real API has no test sign-in path.
///
/// NOT RUN YET: this machine has no emulator (see docs/plans/2026-12-15-phase-3c-rulings.md, "Needs the user's decision").
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'download, scan a typed token, confirm with a signature, go offline, confirm another, come back online: both sent',
    (tester) async {
      final api = JourneyApi();
      final server = await api.serve();
      final env = await JourneyEnv.start(
        api,
        client: http.Client(),
        useMockStorage: false,
      );
      addTearDown(() async {
        await server.close(force: true);
        await env.close();
      });
      await runHandoverJourney(tester, env);
    },
  );
}
