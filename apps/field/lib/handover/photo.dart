import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:image_picker/image_picker.dart';

/// The most a receipt file may weigh (call 8; `MAX_COLLECTION_FILE_BYTES` on the server).
const maxReceiptFileBytes = 2097152;

/// Photos of a receipt are shrunk to this longest side and saved as JPEG at this quality (call 8).
const receiptPhotoLongestSide = 1600;
const receiptPhotoQuality = 80;

/// The phone's camera for the thumbprint photo, behind an interface so tests never touch a platform plugin.
abstract class PhotoCamera {
  /// Opens the camera and returns the picture's bytes, or null when the person backed out. The picture must not end up
  /// in the gallery.
  Future<Uint8List?> takePhoto();
}

/// Shrinks a photo for upload, behind an interface so tests need no real picture.
abstract class ImageResizer {
  /// A JPEG of [original] whose longest side is at most [receiptPhotoLongestSide] px, quality [receiptPhotoQuality]
  /// (lower only when that is still over [maxReceiptFileBytes]). Throws [ReceiptPhotoTooLarge] when it cannot get
  /// under the limit and [FormatException] when [original] is not a picture.
  Future<Uint8List> shrink(Uint8List original);
}

class ReceiptPhotoTooLarge implements Exception {
  const ReceiptPhotoTooLarge();
  @override
  String toString() => 'ReceiptPhotoTooLarge';
}

/// The system camera through `image_picker`. Android hands the picture over in the app's own cache (nothing goes to the
/// gallery); it is read and deleted at once.
class ImagePickerCamera implements PhotoCamera {
  const ImagePickerCamera();

  @override
  Future<Uint8List?> takePhoto() async {
    final shot = await ImagePicker().pickImage(
      source: ImageSource.camera,
      requestFullMetadata: false,
    );
    if (shot == null) return null;
    try {
      return await shot.readAsBytes();
    } finally {
      try {
        await File(shot.path).delete();
      } on Object {
        // The cache is the app's own; the system clears it.
      }
    }
  }
}

/// Resizes with the pure-Dart `image` package in a separate isolate (a 12 MP photo would stall the screen).
class JpegResizer implements ImageResizer {
  const JpegResizer();

  @override
  Future<Uint8List> shrink(Uint8List original) =>
      Isolate.run(() => shrinkJpeg(original));
}

/// The work of [JpegResizer], callable directly.
Uint8List shrinkJpeg(Uint8List original) {
  final decoded = img.decodeImage(original);
  if (decoded == null) throw const FormatException('not a picture');
  var picture = img.bakeOrientation(decoded);
  final longest = picture.width > picture.height
      ? picture.width
      : picture.height;
  if (longest > receiptPhotoLongestSide) {
    picture = picture.width >= picture.height
        ? img.copyResize(picture, width: receiptPhotoLongestSide)
        : img.copyResize(picture, height: receiptPhotoLongestSide);
  }
  for (var quality = receiptPhotoQuality; quality >= 40; quality -= 10) {
    final bytes = img.encodeJpg(picture, quality: quality);
    if (bytes.length <= maxReceiptFileBytes) return bytes;
  }
  throw const ReceiptPhotoTooLarge();
}
