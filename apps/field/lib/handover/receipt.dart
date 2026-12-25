import 'dart:typed_data';

/// The kind of a registration's file in the `files` table: this and the file's id (see `IntakeFileStore`).
const intakeFilePrefix = 'intake:';

/// How the family acknowledged the handover (`receipt` of the collection: `signature`, `thumbprint` or `paper`).
sealed class Receipt {
  const Receipt();

  /// The collection's `receipt` value.
  String get kind;

  /// The files this receipt declares (`collection.files`); none for the paper sheet.
  List<ReceiptFile> get files;
}

/// One file of a receipt: its kind as the server names it (`signature`, `signature_strokes`, `thumbprint`), its bytes
/// and the content type the server expects for that kind (`collection-files.ts`).
class ReceiptFile {
  const ReceiptFile(this.kind, this.bytes);

  final String kind;
  final Uint8List bytes;

  String get contentType => contentTypeOf(kind);
  String get extension => switch (kind) {
    'signature' => 'png',
    'signature_strokes' => 'json',
    _ => 'jpg',
  };

  /// A file of a registration says it by the ending of its [path].
  static String contentTypeOf(String kind, {String path = ''}) =>
      switch (kind) {
        _ when kind.startsWith(intakeFilePrefix) =>
          path.contains('.png')
              ? 'image/png'
              : path.contains('.json')
              ? 'application/json'
              : 'image/jpeg',
        'signature' => 'image/png',
        'signature_strokes' => 'application/json',
        _ => 'image/jpeg',
      };
}

/// A signature drawn on the screen: the PNG and the stroke data (call 7: both are kept).
class SignatureReceipt extends Receipt {
  const SignatureReceipt({required this.png, required this.strokesJson});

  final Uint8List png;
  final Uint8List strokesJson;

  @override
  String get kind => 'signature';

  @override
  List<ReceiptFile> get files => [
    ReceiptFile('signature', png),
    ReceiptFile('signature_strokes', strokesJson),
  ];
}

/// A photo of the inked thumbprint, already resized (call 8: 1600 px, JPEG 80, at most 2 MB).
class ThumbprintReceipt extends Receipt {
  const ThumbprintReceipt(this.jpeg);

  final Uint8List jpeg;

  @override
  String get kind => 'thumbprint';

  @override
  List<ReceiptFile> get files => [ReceiptFile('thumbprint', jpeg)];
}

/// The family signed the printed sign sheet; its scan is attached on the web before the distribution closes.
class PaperReceipt extends Receipt {
  const PaperReceipt();

  @override
  String get kind => 'paper';

  @override
  List<ReceiptFile> get files => const [];
}
