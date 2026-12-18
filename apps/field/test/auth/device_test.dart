import 'package:bms_field/auth/device.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _Info implements DeviceInfoSource {
  const _Info({this.platform = 'android'});
  final String platform;

  @override
  Future<DeviceDetails> read() async =>
      DeviceDetails(platform: platform, model: 'Pixel 7', osVersion: '14');
}

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test('the device id is a UUID made once, kept in secure storage and the same on every start', () async {
    final id = await DeviceIdentity(info: _Info()).id();
    expect(
      id,
      matches(
        RegExp(
          r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
        ),
      ),
    );
    expect(await DeviceIdentity(info: _Info()).id(), id);
  });

  test('concurrent first calls make one id', () async {
    final d = DeviceIdentity(info: _Info());
    final ids = await Future.wait([d.id(), d.id()]);
    expect(ids[0], ids[1]);
  });

  test('registration body has what POST /api/field/devices asks for', () async {
    final body = await DeviceIdentity(info: _Info()).registration('1.2.3');
    expect(body.keys.toSet(), {
      'deviceId',
      'platform',
      'model',
      'osVersion',
      'appVersion',
    });
    expect(body['platform'], 'android');
    expect(body['model'], 'Pixel 7');
    expect(body['appVersion'], '1.2.3');
  });

  test('an iOS device registers its native platform', () async {
    final body = await DeviceIdentity(info: const _Info(platform: 'ios'))
        .registration('1.2.3');
    expect(body['platform'], 'ios');
  });
}
