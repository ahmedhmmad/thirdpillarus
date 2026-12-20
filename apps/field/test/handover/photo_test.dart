import 'dart:math';
import 'dart:typed_data';

import 'package:bms_field/handover/photo.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

Uint8List jpeg(int w, int h, {bool noise = false}) {
  final p = img.Image(width: w, height: h);
  final r = Random(7);
  for (final px in p) {
    px
      ..r = noise ? r.nextInt(256) : (px.x * 255 ~/ w)
      ..g = noise ? r.nextInt(256) : (px.y * 255 ~/ h)
      ..b = noise ? r.nextInt(256) : 90;
  }
  return Uint8List.fromList(img.encodeJpg(p, quality: 95));
}

void main() {
  test('removes camera metadata after orientation correction', () {
    final source = img.Image(width: 120, height: 80);
    source.exif.imageIfd.orientation = 6;
    source.exif.imageIfd.make = 'TestCamera';
    final out = img.decodeJpg(shrinkJpeg(img.encodeJpg(source)))!;
    expect(out.width, 80);
    expect(out.exif.imageIfd.make, isNull);
  });
  test('a landscape photo is shrunk to 1600 px on its longest side and stays a JPEG', () {
    final out = shrinkJpeg(jpeg(3200, 2000));
    expect(out.sublist(0, 2), [0xFF, 0xD8]);
    final d = img.decodeJpg(out)!;
    expect(d.width, 1600);
    expect(d.height, 1000);
    expect(out.length, lessThanOrEqualTo(maxReceiptFileBytes));
  });

  test('a portrait photo is shrunk by its height', () {
    final d = img.decodeJpg(shrinkJpeg(jpeg(1500, 3000)))!;
    expect(d.height, 1600);
    expect(d.width, 800);
  });

  test('a photo that is already small is not enlarged', () {
    final d = img.decodeJpg(shrinkJpeg(jpeg(800, 600)))!;
    expect((d.width, d.height), (800, 600));
  });

  test('a busy photo still ends up under 2 MB', () {
    final out = shrinkJpeg(jpeg(2400, 2400, noise: true));
    expect(out.length, lessThanOrEqualTo(maxReceiptFileBytes));
    expect(img.decodeJpg(out)!.width, 1600);
  });

  test('bytes that are not a picture are refused', () {
    expect(
      () => shrinkJpeg(Uint8List.fromList([1, 2, 3, 4])),
      throwsFormatException,
    );
  });

  test('the isolate resizer gives the same result', () async {
    final out = await const JpegResizer().shrink(jpeg(2000, 1000));
    expect(img.decodeJpg(out)!.width, 1600);
  });
}
