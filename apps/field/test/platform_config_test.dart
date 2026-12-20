import 'dart:convert';
import 'dart:io';

import 'package:bms_field/env.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

void main() {
  test('API version matches the app and the iOS manifest is bundled', () {
    expect(
      File('pubspec.yaml').readAsStringSync(),
      contains('version: ${Env.appVersion}+'),
    );
    final project = File('ios/Runner.xcodeproj/project.pbxproj')
        .readAsStringSync();
    expect(project, contains('PrivacyInfo.xcprivacy in Resources'));
    final manifest = File('ios/Runner/PrivacyInfo.xcprivacy')
        .readAsStringSync();
    expect(manifest, contains('NSPrivacyCollectedDataTypePhotosorVideos'));
    expect(manifest, contains('NSPrivacyCollectedDataTypeDeviceID'));
    expect(manifest, contains('<key>NSPrivacyTracking</key><false/>'));
  });

  test('launcher resources cover all densities and iOS slots', () {
    const icons = 'ios/Runner/Assets.xcassets/AppIcon.appiconset';
    final spec =
        jsonDecode(File('$icons/Contents.json').readAsStringSync()) as Map;
    for (final row in spec['images'] as List) {
      final image = img.decodePng(
        File('$icons/${row['filename']}').readAsBytesSync(),
      )!;
      final size = double.parse((row['size'] as String).split('x').first);
      final scale = int.parse((row['scale'] as String).split('x').first);
      expect(image.width, size * scale);
      expect(image.height, image.width);
      expect(image.numChannels, 3);
    }
    for (final density in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      for (final name in ['field_foreground', 'launch_image', 'ic_launcher']) {
        expect(
          File('android/app/src/main/res/mipmap-$density/$name.png')
              .existsSync(),
          isTrue,
        );
      }
    }
  });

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
