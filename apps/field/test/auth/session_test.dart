import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final contact = DateTime.utc(2026, 12, 20, 8);
  Session at() => Session(
    userId: 'u1',
    name: 'Sami',
    token: 't',
    lastOnlineContact: contact,
  );
  // A distribution ending four days after the last contact.
  final end = contact.add(const Duration(days: 4));

  test('canOpenOffline: true 70 hours after the last online contact, before the distribution ends', () {
    expect(
      at().canOpenOffline(
        contact.add(const Duration(hours: 70)),
        distributionEnd: end,
      ),
      isTrue,
    );
  });

  test('canOpenOffline: false at 73 hours, even though the distribution has not ended', () {
    expect(
      at().canOpenOffline(
        contact.add(const Duration(hours: 73)),
        distributionEnd: end,
      ),
      isFalse,
    );
  });

  test('exactly 72 hours is still allowed ("at most 72 hours")', () {
    expect(
      at().canOpenOffline(
        contact.add(const Duration(hours: 72)),
        distributionEnd: end,
      ),
      isTrue,
    );
  });

  test('false once the distribution (day plus late window) has ended, however recent the contact', () {
    final shortEnd = contact.add(const Duration(hours: 10));
    expect(
      at().canOpenOffline(
        contact.add(const Duration(hours: 11)),
        distributionEnd: shortEnd,
      ),
      isFalse,
    );
    expect(
      at().canOpenOffline(
        contact.add(const Duration(hours: 9)),
        distributionEnd: shortEnd,
      ),
      isTrue,
    );
  });

  test(
    'false with no downloaded distribution (nothing to work on offline)',
    () {
      expect(at().canOpenOffline(contact, distributionEnd: null), isFalse);
    },
  );

  test('false when the clock is behind the last contact (treated as too long, like the app lock)', () {
    expect(
      at().canOpenOffline(
        contact.subtract(const Duration(hours: 1)),
        distributionEnd: end,
      ),
      isFalse,
    );
  });

  test('false when the phone never reached the server', () {
    final never = Session(userId: 'u', name: 'n', token: 't');
    expect(never.canOpenOffline(contact, distributionEnd: end), isFalse);
  });

  test('stays signed in without a distribution for the 12 hours a server session lasts', () {
    expect(
      at().withinServerSession(contact.add(const Duration(hours: 11))),
      isTrue,
    );
    expect(
      at().withinServerSession(contact.add(const Duration(hours: 13))),
      isFalse,
    );
  });

  group('distributionEnd', () {
    test('is the end of the distribution day when there is no late window', () {
      expect(distributionEnd(date: '2026-12-22'), DateTime(2026, 12, 23));
    });

    test('with a late window it is the end of the later day', () {
      expect(
        distributionEnd(date: '2026-12-22', lateUntil: '2026-12-24'),
        DateTime(2026, 12, 25),
      );
      expect(
        distributionEnd(date: '2026-12-22', lateUntil: '2026-12-21'),
        DateTime(2026, 12, 23),
      );
    });
  });

  test('latestDistributionEnd reads the downloaded headers; null when none', () async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    expect(await latestDistributionEnd(db), isNull);
    Future<void> add(String id, String header, {bool active = true}) => db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: id,
            headerJson: header,
            manifestJson: '{}',
            activatedAt: Value(active ? DateTime(2026, 12, 20) : null),
          ),
        );
    await add('p0', '{"date":"2027-01-30"}', active: false);
    expect(
      await latestDistributionEnd(db),
      isNull,
      reason:
          'a package still downloading is not usable, so it keeps nothing open',
    );
    await add('p1', '{"date":"2026-12-22"}');
    await add('p2', '{"date":"2026-12-21","lateUntil":"2026-12-26"}');
    expect(await latestDistributionEnd(db), DateTime(2026, 12, 27));
  });
}
