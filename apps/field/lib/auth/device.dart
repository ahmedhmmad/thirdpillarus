import 'dart:io';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../util/uuid.dart';

class DeviceDetails {
  const DeviceDetails({
    this.platform = 'android',
    required this.model,
    required this.osVersion,
  });
  final String platform;
  final String model;
  final String osVersion;
}

abstract class DeviceInfoSource {
  Future<DeviceDetails> read();
}

class PlatformDeviceInfoSource implements DeviceInfoSource {
  @override
  Future<DeviceDetails> read() async {
    final device = DeviceInfoPlugin();
    if (Platform.isIOS) {
      final info = await device.iosInfo;
      return DeviceDetails(
        platform: 'ios',
        model: info.model,
        osVersion: info.systemVersion,
      );
    }
    final info = await device.androidInfo;
    return DeviceDetails(
      platform: 'android',
      model: info.model,
      osVersion: info.version.release,
    );
  }
}

/// Who this phone is to the server: a UUID made at first use and kept in secure storage (plan call 11).
class DeviceIdentity {
  DeviceIdentity({
    FlutterSecureStorage? storage,
    DeviceInfoSource? info,
    String Function()? newId,
  }) : _storage =
           storage ??
           const FlutterSecureStorage(
             iOptions: IOSOptions(
               accessibility: KeychainAccessibility.first_unlock_this_device,
             ),
           ),
       _info = info ?? PlatformDeviceInfoSource(),
       _newId = newId ?? uuidV4;

  static const _name = 'bms_field_device_id';
  final FlutterSecureStorage _storage;
  final DeviceInfoSource _info;
  final String Function() _newId;
  Future<String>? _pending;

  Future<String> id() => _pending ??= _load();

  Future<String> _load() async {
    final existing = await _storage.read(key: _name);
    if (existing != null && existing.isNotEmpty) return existing;
    final id = _newId();
    await _storage.write(key: _name, value: id);
    return id;
  }

  /// The body of `POST /api/field/devices`.
  Future<Map<String, Object?>> registration(String appVersion) async {
    final details = await _info.read();
    return {
      'deviceId': await id(),
      'platform': details.platform,
      'model': _clip(details.model, 100),
      'osVersion': _clip(details.osVersion, 40),
      'appVersion': appVersion,
    };
  }

  static String _clip(String s, int max) {
    final t = s.trim();
    if (t.isEmpty) return 'unknown';
    return t.length <= max ? t : t.substring(0, max);
  }
}
