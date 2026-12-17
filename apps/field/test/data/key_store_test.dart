import 'package:bms_field/data/key_store.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const name = 'bms_field_database_key';
  final hex64 = RegExp(r'^[0-9a-f]{64}$');

  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test(
    'makes a 64 hex key when none exists and returns the same one after',
    () async {
      final first = await KeyStore().databaseKey();
      expect(first, matches(hex64));
      expect(await KeyStore().databaseKey(), first);
    },
  );

  test('two concurrent first calls make one key, not two', () async {
    final store = KeyStore();
    final keys = await Future.wait([store.databaseKey(), store.databaseKey()]);
    expect(keys[0], keys[1]);
    expect(await KeyStore().databaseKey(), keys[0]);
  });

  test(
    'a stored key that is not 64 hex chars is never replaced: it throws',
    () async {
      for (final bad in ['short', 'z' * 64, 'a' * 63, '', 'a' * 65]) {
        FlutterSecureStorage.setMockInitialValues({name: bad});
        await expectLater(
          KeyStore().databaseKey(),
          throwsA(isA<KeyStoreCorrupt>()),
          reason: 'value "$bad"',
        );
        // Still there, untouched.
        expect(await const FlutterSecureStorage().read(key: name), bad);
      }
    },
  );

  test('the error says what happened and who to tell', () async {
    FlutterSecureStorage.setMockInitialValues({name: 'junk'});
    try {
      await KeyStore().databaseKey();
      fail('should throw');
    } on KeyStoreCorrupt catch (e) {
      expect(e.toString(), contains('not replaced'));
    }
  });

  test('reset forgets the key so the next call makes a new one', () async {
    final store = KeyStore();
    final first = await store.databaseKey();
    await store.reset();
    expect(await store.databaseKey(), isNot(first));
  });

  group('rotating the key survives a kill at any point', () {
    const pendingName = 'bms_field_database_key_pending';
    const storage = FlutterSecureStorage();

    test('the new key is stored as pending before the rekey, and the key replaces it after', () async {
      final store = KeyStore();
      final old = await store.databaseKey();
      String? during;
      String? mainDuring;
      await store.rotate((newKey) async {
        during = await storage.read(key: pendingName);
        mainDuring = await storage.read(key: name);
        expect(newKey, during);
      });
      expect(
        mainDuring,
        old,
        reason: 'the old key stays until the rekey is done',
      );
      expect(await storage.read(key: pendingName), isNull);
      expect(await storage.read(key: name), during);
      expect(await KeyStore().databaseKey(), during);
    });

    test(
      'a failed rekey drops the pending key and keeps the old one',
      () async {
        final store = KeyStore();
        final old = await store.databaseKey();
        await expectLater(
          store.rotate((_) async => throw StateError('disk full')),
          throwsA(isA<StateError>()),
        );
        expect(await storage.read(key: pendingName), isNull);
        expect(await KeyStore().databaseKey(), old);
      },
    );

    test('killed after the rekey, before the key was stored: the next open uses the pending key and promotes it', () async {
      final old = 'a' * 64;
      final fresh = 'b' * 64;
      FlutterSecureStorage.setMockInitialValues({
        name: old,
        pendingName: fresh,
      });
      final tried = <String>[];
      final opened = await KeyStore().openRecovering((key) async {
        tried.add(key);
        if (key == old) throw StateError('file is not a database');
        return 'db';
      });
      expect(opened, 'db');
      expect(tried, [old, fresh]);
      expect(await storage.read(key: name), fresh);
      expect(await storage.read(key: pendingName), isNull);
    });

    test('killed before the rekey: the old key opens, the stale pending key is dropped', () async {
      final old = 'a' * 64;
      FlutterSecureStorage.setMockInitialValues({
        name: old,
        pendingName: 'c' * 64,
      });
      final opened = await KeyStore().openRecovering((key) async => key);
      expect(opened, old);
      expect(await storage.read(key: pendingName), isNull);
      expect(await storage.read(key: name), old);
    });

    test('with no pending key a failing open throws as before', () async {
      await expectLater(
        KeyStore().openRecovering((_) async => throw StateError('bad')),
        throwsA(isA<StateError>()),
      );
    });
  });
}
