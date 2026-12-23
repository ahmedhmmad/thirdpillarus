import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/scan_service.dart';
import 'package:bms_field/sync/hub_decisions.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';

import '../support/queue_support.dart' show openAttempt, uuid;
import '../support/scan_harness.dart';

/// "Already collected" is known when the card is read, not only at Save: the hub is asked with every scan.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  const card = 'tok-family';
  late ScanHarness h;
  final asked = <String>[];

  /// What the hub knows: recipient id to the answer; anything else is waiting.
  final known = <String, HubDecision>{};

  setUp(() async {
    asked.clear();
    known.clear();
    h = ScanHarness()..offline = true;
    // One family card for two members of a per-person distribution.
    await h.seed(
      unit: 'person',
      recipients: [
        for (final (id, name) in [('r1', 'Yousef'), ('r2', 'Lina')])
          recipientJson(id: id, name: name, tokens: [tokenJson(card)]),
      ],
    );
  });
  tearDown(() => h.close());

  Future<ScanOutcome> scan() async =>
      ScanService(
        db: h.db,
        api: h.api,
        ownerUserId: 'u1',
        clock: () => h.now!,
        checkHub: (distribution, recipient) async {
          expect(distribution, dId);
          asked.add(recipient);
          return known[recipient] ?? const HubDecision(HubStatus.waiting);
        },
      ).scan(
        dist: (await DistributionInfo.load(h.db, dId))!,
        countryId: 'c1',
        raw: card,
      );

  HubDecision collected(String id) => HubDecision(
    HubStatus.alreadyCollected,
    collectionId: id,
    staff: 'Omar K.',
    station: 'Hall B',
    at: '2026-12-20T08:30:00.000Z',
  );

  test('who collected through the hub is skipped for the next member, and the last one shows who and when', () async {
    known['r1'] = collected('a');
    final first = await scan();
    expect((first.result, first.recipient!.id), ('on_list', 'r2'));
    expect(asked, ['r1', 'r2']);

    known['r2'] = collected('b');
    final second = await scan();
    expect(second.result, 'already_collected');
    expect(second.previous!.staff, 'Omar K.');
    expect(second.previous!.station, 'Hall B');
    expect(asked, ['r1', 'r2', 'r2'], reason: 'r1 is noted here');
    final denial = (await h.db.queueFor('u1')).single;
    expect(denial.payloadJson, contains('already_collected'));
  });

  test('without an answer of the hub the list on this phone decides', () async {
    known['r1'] = const HubDecision(HubStatus.unreachable, required: true);
    expect((await scan()).recipient!.id, 'r1');
    known['r1'] = const HubDecision.refused('hub_list_old');
    expect((await scan()).recipient!.id, 'r1');
  });

  test(
    'this person’s own handover without an answer opens to be finished',
    () async {
      await openAttempt(h.db, n: 1);
      known['r1'] = collected(uuid(1));
      final out = await scan();
      expect((out.result, out.recipient!.id), ('on_list', 'r1'));
    },
  );

  group('online', () {
    setUp(() {
      h.offline = false;
      h.scanAnswers({
        'result': 'on_list',
        'recipient': {'id': 'r1', 'displayName': 'Yousef'},
      });
    });

    test('the hub is not asked while it holds nothing', () async {
      expect((await scan()).source, ScanSource.online);
      expect(asked, isEmpty);
    });

    test(
      'while it may hold handovers the server lacks, it is asked too',
      () async {
        await h.db.setHubUsed(dId, used: true);
        expect((await scan()).source, ScanSource.online);
        known['r1'] = collected('a');
        final out = await scan();
        expect((out.source, out.recipient!.id), (ScanSource.local, 'r2'));
      },
    );
  });
}
