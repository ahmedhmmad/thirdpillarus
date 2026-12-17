import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Share of pixels that may differ before a golden fails. Goldens are made on Windows and checked on
/// Linux CI; the two rasterise text slightly differently (anti-aliasing), so an exact match would fail
/// on every CI run. 0.5% still catches a moved or missing element, a wrong colour or a wrong font.
const goldenTolerance = 0.005;

/// Family name -> asset files (same files and weights as pubspec.yaml and the web's fonts.css).
const _fonts = <String, List<String>>{
  'IBM Plex Sans Arabic': [
    'ibm-plex-sans-arabic-arabic-400-normal.ttf',
    'ibm-plex-sans-arabic-arabic-600-normal.ttf',
    'ibm-plex-sans-arabic-arabic-700-normal.ttf',
  ],
  'Source Sans 3': [
    'source-sans-3-latin-400-normal.ttf',
    'source-sans-3-latin-600-normal.ttf',
    'source-sans-3-latin-700-normal.ttf',
  ],
  'League Spartan': [
    'league-spartan-latin-600-normal.ttf',
    'league-spartan-latin-700-normal.ttf',
    'league-spartan-latin-800-normal.ttf',
  ],
  'Oswald': ['oswald-latin-500-normal.ttf', 'oswald-latin-600-normal.ttf'],
};

/// Tests draw boxes instead of glyphs unless the real fonts are loaded. The tests run from apps/field.
Future<void> loadAppFonts() async {
  for (final entry in _fonts.entries) {
    final loader = FontLoader(entry.key);
    for (final file in entry.value) {
      final bytes = File('assets/fonts/$file').readAsBytesSync();
      loader.addFont(Future.value(ByteData.sublistView(bytes)));
    }
    await loader.load();
  }
}

/// A [LocalFileComparator] that passes when at most [tolerance] of the pixels differ.
///
/// Linux draws text differently enough from Windows (0.7% to 5% of the pixels) that one image cannot
/// serve both. On Linux (CI) a golden `goldens/x.png` is read from, and written to, `goldens/linux/x.png`
/// when that file exists or goldens are being updated; elsewhere `goldens/x.png` is used. When a screen
/// changes, update the Windows images locally with `flutter test --update-goldens`, then take the Linux
/// images from the `field-linux-goldens` artifact of the failing CI run (see .github/workflows/ci.yml).
class TolerantGoldenComparator extends LocalFileComparator {
  TolerantGoldenComparator(super.testFile, {this.tolerance = goldenTolerance});

  final double tolerance;

  /// The Linux copy of [golden], or null when not on Linux or [golden] is not under a goldens folder.
  Uri? _linuxGolden(Uri golden) {
    if (!Platform.isLinux) return null;
    final path = basedir.resolveUri(golden).path;
    final at = path.lastIndexOf('/goldens/');
    if (at < 0) return null;
    return Uri.file(
      '${path.substring(0, at)}/goldens/linux/${path.substring(at + '/goldens/'.length)}',
    );
  }

  @override
  Future<List<int>> getGoldenBytes(Uri golden) {
    final linux = _linuxGolden(golden);
    if (linux != null && File.fromUri(linux).existsSync()) {
      return super.getGoldenBytes(linux);
    }
    return super.getGoldenBytes(golden);
  }

  @override
  Future<void> update(Uri golden, Uint8List imageBytes) {
    return super.update(_linuxGolden(golden) ?? golden, imageBytes);
  }

  @override
  Future<bool> compare(Uint8List imageBytes, Uri golden) async {
    final result = await GoldenFileComparator.compareLists(
      imageBytes,
      await getGoldenBytes(golden),
    );
    if (result.passed || result.diffPercent <= tolerance) {
      return true;
    }
    final error = await generateFailureOutput(result, golden, basedir);
    throw FlutterError(error);
  }
}

Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  TestWidgetsFlutterBinding.ensureInitialized();
  await loadAppFonts();
  final current = goldenFileComparator;
  if (current is LocalFileComparator) {
    goldenFileComparator = TolerantGoldenComparator(
      current.basedir.resolve('x.dart'),
    );
  }
  await testMain();
}
