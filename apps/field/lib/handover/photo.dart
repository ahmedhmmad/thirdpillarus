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

/// The small fact on the phone that says whose photo the open camera is taking, in case Android ends the app meanwhile. The camera
/// gives a lost photo back only once, so whoever recovers one reads only its own note: a registration's starts with `intake/`
/// (`IntakeCamera`), any other is a handover's.
const pendingShotKey = 'camera.pending';

/// The phone's camera for the thumbprint photo, behind an interface so tests never touch a platform plugin.
abstract class PhotoCamera {
  /// Opens the camera and returns the picture's bytes, or null when the person backed out. The picture must not end up
  /// in the gallery.
  Future<Uint8List?> takePhoto();

  /// A photo whose result was lost because Android ended the app while the camera was open (it calls back after the
  /// restart), or null. Read once: asking again gives null.
  Future<Uint8List?> recoverLostPhoto();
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

/// The system camera through `image_picker`. On Android the plugin (image_picker_android 0.8.13+25,
/// `ImagePickerDelegate.createTemporaryWritableFile`) creates the capture file in `activity.getCacheDir()` and hands it to
/// the camera app through its own FileProvider (`cache-path`): app-private storage, not Pictures or the gallery. The file
/// is read and deleted at once, whatever happens.
class ImagePickerCamera implements PhotoCamera {
  const ImagePickerCamera();

  @override
  Future<Uint8List?> takePhoto() async {
    final shot = await ImagePicker().pickImage(
      source: ImageSource.camera,
      requestFullMetadata: false,
    );
    return shot == null ? null : _readAndDelete(shot);
  }

  @override
  Future<Uint8List?> recoverLostPhoto() async {
    try {
      final lost = await ImagePicker().retrieveLostData();
      final file = lost.file;
      if (lost.isEmpty || file == null) return null;
      return await _readAndDelete(file);
    } on Object {
      return null;
    }
  }

  Future<Uint8List> _readAndDelete(XFile shot) async {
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
  // Only pixels cross into the new JPEG, after baking camera orientation.
  picture = img.Image.fromBytes(
    width: picture.width,
    height: picture.height,
    bytes: picture.getBytes(order: img.ChannelOrder.rgb).buffer,
    order: img.ChannelOrder.rgb,
  );
  for (var quality = receiptPhotoQuality; quality >= 40; quality -= 10) {
    final bytes = img.encodeJpg(picture, quality: quality);
    if (bytes.length <= maxReceiptFileBytes) return bytes;
  }
  throw const ReceiptPhotoTooLarge();
}
