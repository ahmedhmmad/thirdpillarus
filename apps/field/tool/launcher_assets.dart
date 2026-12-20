// Run with dart run tool/launcher_assets.dart from apps/field.
// Use the staff site's square artwork for launch screens. The small icon
// viewport contains only the tree because the wordmark is illegible at 20pt.
import 'dart:convert';
import 'dart:io';

import 'package:image/image.dart' as img;

const res = 'android/app/src/main/res';
const assets = 'ios/Runner/Assets.xcassets';

void main() {
  final brand = img.decodeWebP(
    File('../web/public/brand/logo-600.webp').readAsBytesSync(),
  )!;
  if (brand.width != 600 || brand.height != 600) {
    throw StateError('Review the tree viewport for the new source artwork');
  }
  final tree = img.copyCrop(brand, x: 80, y: 54, width: 380, height: 380);
  void resource(
    String path,
    int size, {
    bool splash = false,
    bool adaptive = false,
  }) {
    final side = splash ? size : (size * (adaptive ? 0.53 : 0.78)).round();
    final content = img.copyResize(
      splash ? brand : tree,
      width: side,
      height: side,
      interpolation: img.Interpolation.average,
    );
    final canvas = img.Image(width: size, height: size);
    img.fill(canvas, color: img.ColorRgb8(2, 21, 90));
    img.compositeImage(canvas, content, center: true);
    final out = File(path);
    out.parent.createSync(recursive: true);
    out.writeAsBytesSync(img.encodePng(canvas));
  }

  for (final e in {
    'mdpi': 1.0,
    'hdpi': 1.5,
    'xhdpi': 2.0,
    'xxhdpi': 3.0,
    'xxxhdpi': 4.0,
  }.entries) {
    final dir = '$res/mipmap-${e.key}';
    resource('$dir/ic_launcher.png', (48 * e.value).round());
    resource(
      '$dir/field_foreground.png',
      (108 * e.value).round(),
      adaptive: true,
    );
    resource('$dir/launch_image.png', (168 * e.value).round(), splash: true);
  }
  const icons = '$assets/AppIcon.appiconset';
  final spec =
      jsonDecode(File('$icons/Contents.json').readAsStringSync()) as Map;
  for (final row in spec['images'] as List) {
    final points = double.parse((row['size'] as String).split('x').first);
    final scale = int.parse((row['scale'] as String).split('x').first);
    resource('$icons/${row['filename']}', (points * scale).round());
  }
  for (final scale in [1, 2, 3]) {
    final suffix = scale == 1 ? '' : '@${scale}x';
    resource(
      '$assets/LaunchImage.imageset/LaunchImage$suffix.png',
      168 * scale,
      splash: true,
    );
  }
}
