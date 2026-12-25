import 'dart:convert';
import 'dart:io';

import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/env.dart';
import 'package:flutter/foundation.dart';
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
    expect(
      File('ios/Runner.xcodeproj/project.pbxproj').readAsStringSync(),
      contains(RegExp(r'knownRegions = \(\s*en,\s*ar,')),
    );
    final texts = {
      for (final lang in ['ar', 'en'])
        lang: File('ios/Runner/$lang.lproj/InfoPlist.strings')
            .readAsStringSync(),
    };
    for (final key in RegExp(
      'NS[A-Za-z]+UsageDescription',
    ).allMatches(File('ios/Runner/Info.plist').readAsStringSync())) {
      expect(texts['ar'], contains('"${key[0]}" = "'));
      expect(texts['en'], contains('"${key[0]}" = "'));
    }
    expect(texts['ar'], contains('الهاتف الرئيسي'));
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

  test('Android reaches the hub over Wi-Fi without moving the whole app there, and can keep the screen on', () {
    final source = File(
      'android/app/src/main/kotlin/us/thirdpillar/field/MainActivity.kt',
    ).readAsStringSync();
    for (final method in ['generate', 'wifiTunnel', 'keepScreenOn']) {
      expect(source, contains(RegExp('call.method [!=]= "$method"')));
    }
    expect(source, contains('network.socketFactory'));
    // Or the calls to the server would go to a Wi-Fi without internet.
    expect(source, isNot(contains('bindProcessToNetwork(')));
    expect(source, contains('InetAddress.getByName("127.0.0.1")'));
    expect(source, contains('FLAG_KEEP_SCREEN_ON'));
    expect(source, contains('FLAG_SECURE'));
  });

  test('Android keeps the hub serving when its screen locks', () {
    const main = 'android/app/src/main';
    final manifest = File('$main/AndroidManifest.xml').readAsStringSync();
    for (final permission in [
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_CONNECTED_DEVICE',
      // Android 14 starts a connectedDevice service only with one of these.
      'CHANGE_NETWORK_STATE',
      'WAKE_LOCK',
      'POST_NOTIFICATIONS',
    ]) {
      expect(manifest, contains('"android.permission.$permission"'));
    }
    expect(manifest, contains('android:name=".HubService"'));
    expect(manifest, contains('foregroundServiceType="connectedDevice"'));
    expect(manifest, contains('android:stopWithTask="true"'));
    final service = File('$main/kotlin/us/thirdpillar/field/HubService.kt')
        .readAsStringSync();
    expect(service, contains('PARTIAL_WAKE_LOCK'));
    expect(service, contains('createWifiLock'));
    for (final values in ['values', 'values-ar']) {
      final strings = File('$main/res/$values/field_strings.xml')
          .readAsStringSync();
      for (final key in [
        'field_hub_channel',
        'field_hub_on',
        'field_hub_keep',
      ]) {
        expect(strings, contains('name="$key"'));
      }
    }
  });

  test('the test app and the production app are two apps on one phone', () {
    final build = File('android/app/build.gradle.kts').readAsStringSync();
    for (final (release, id) in [
      (false, 'us.thirdpillar.field.test'),
      (true, 'us.thirdpillar.field'),
    ]) {
      expect(
        AppAuthFlow.redirectFor(
          release: release,
          platform: TargetPlatform.android,
        ),
        '$id://auth',
      );
      expect(
        build,
        contains('manifestPlaceholders["appAuthRedirectScheme"] = "$id"'),
      );
    }
    expect(build, contains('applicationId = "us.thirdpillar.field"'));
    expect(build, contains('applicationIdSuffix = ".test"'));
    // The names under the icons differ too, in both languages.
    for (final values in ['values', 'values-ar']) {
      final name = RegExp('name="field_app_name">([^<]+)<');
      String of(String set) => name
          .firstMatch(
            File('android/app/src/$set/res/$values/field_strings.xml')
                .readAsStringSync(),
          )!
          .group(1)!;
      expect(of('debug'), isNot(of('main')));
    }
    // iOS has one identity for now.
    expect(
      AppAuthFlow.redirectFor(release: true, platform: TargetPlatform.iOS),
      'us.thirdpillar.field://auth',
    );
  });

  test('Android releases never fall back to the debug certificate', () {
    final build = File('android/app/build.gradle.kts').readAsStringSync();
    expect(build, isNot(contains('getByName("debug")')));
    expect(build, contains('rootProject.file("key.properties")'));
    expect(build, contains('validateFieldReleaseSigning'));
  });
}
