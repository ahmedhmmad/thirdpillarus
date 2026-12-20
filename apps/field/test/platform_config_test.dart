import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('iOS hub discovery and both permission prompts are bundled', () {
    final source = File('ios/Runner/AppDelegate.swift').readAsStringSync();
    expect(source, contains('us.thirdpillar.field/hub'));
    expect(source, contains('NWPathMonitor(requiredInterfaceType: .wifi)'));
    for (final path in [
      'Info.plist',
      'ar.lproj/InfoPlist.strings',
      'en.lproj/InfoPlist.strings',
    ]) {
      expect(
        File('ios/Runner/$path').readAsStringSync(),
        contains('NSLocalNetworkUsageDescription'),
      );
    }
  });

  test('Android releases never fall back to the debug certificate', () {
    final build = File('android/app/build.gradle.kts').readAsStringSync();
    expect(build, isNot(contains('getByName("debug")')));
    expect(build, contains('rootProject.file("key.properties")'));
    expect(build, contains('validateFieldReleaseSigning'));
  });
}
