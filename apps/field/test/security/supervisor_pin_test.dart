import 'package:bms_field/security/supervisor_pin.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  const scope = SupervisorScope('country', 'dist', 'manager', 'device');
  const other = SupervisorScope('country', 'other', 'manager', 'device');
  const pin = '031729';
  test('PIN verification is scoped and the persisted record never contains the PIN', () async {
    final store = SupervisorPins();
    await store.enroll(scope, pin);
    expect(await store.check(scope, pin), PinResult.accepted);
    expect(await store.check(other, pin), PinResult.missing);
    final values = await const FlutterSecureStorage().readAll();
    expect(values.values.any((s) => s.contains(pin)), isFalse);
  });

  test(
    'a fifth failure locks the device across restarts and repeat enrollment',
    () async {
      final store = SupervisorPins();
      await store.enroll(scope, pin);
      final outcomes = await Future.wait(
        List.generate(6, (_) => store.check(scope, '123456')),
      );
      expect(outcomes.where((r) => r == PinResult.wrong), hasLength(4));
      expect(outcomes.where((r) => r == PinResult.locked), hasLength(2));
      final restarted = SupervisorPins();
      expect(await restarted.check(scope, pin), PinResult.locked);
      expect(await restarted.enroll(scope, pin), isFalse);
      expect(await restarted.check(scope, pin), PinResult.locked);
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );

  test('enrolling again replaces the record, so a lost answer or a new PIN is no dead end', () async {
    final store = SupervisorPins();
    expect(await store.enroll(scope, pin), isTrue);
    expect(await store.enroll(scope, pin), isTrue, reason: 'same PIN again');
    expect(await store.enroll(scope, '555111'), isTrue);
    expect(await store.check(scope, pin), PinResult.wrong);
    expect(await store.check(scope, '555111'), PinResult.accepted);
  });

  test(
    'a replaced PIN opens a locked phone; the locked one does not',
    () async {
      final store = SupervisorPins();
      await store.enroll(scope, pin);
      for (var i = 0; i < 5; i++) {
        await store.check(scope, '123456');
      }
      expect(await store.enroll(scope, pin), isFalse);
      expect(await store.enroll(scope, '555111'), isTrue);
      expect(await store.check(scope, '555111'), PinResult.accepted);
    },
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
