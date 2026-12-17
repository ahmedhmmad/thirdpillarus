import 'package:flutter_test/flutter_test.dart';

import 'journey_support.dart';

/// The Phase 3c handover journey, headless: the shared journey body against a fake API behind a `MockClient`. The same
/// body runs on a device from `integration_test/handover_test.dart`.
void main() {
  testWidgets(
    'download, scan a typed token, confirm with a signature, go offline, confirm another, come back online: both sent',
    (tester) async {
      final api = JourneyApi();
      final env = await JourneyEnv.start(api);
      addTearDown(() => tester.runAsync(env.close));
      await runHandoverJourney(tester, env);
    },
  );
}
