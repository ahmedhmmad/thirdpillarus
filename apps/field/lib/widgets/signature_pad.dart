import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../theme.dart';

/// The mockup's canvas is 1400 x 560 and the ink 6 wide in navy (SignatureFlow.dc.html); the saved PNG and the stroke
/// coordinates use that size whatever the size of the pad on the screen.
const signatureCanvasWidth = 1400.0;
const signatureCanvasHeight = 560.0;
const signatureLineWidth = 6.0;

/// One touch point of a stroke, in canvas coordinates, with the milliseconds since the first touch of the signature.
class StrokePoint {
  const StrokePoint(this.x, this.y, this.t);
  final double x;
  final double y;
  final int t;
}

/// What the pad has captured, as the two files of a signature receipt (call 7: the PNG and the stroke data).
class SignatureData {
  const SignatureData({required this.png, required this.strokesJson});
  final Uint8List png;
  final Uint8List strokesJson;
}

/// Holds the strokes of a [SignaturePad]; the receipt screen reads [hasInk] and calls [export] on save.
class SignaturePadController extends ChangeNotifier {
  final List<List<StrokePoint>> _strokes = [];
  Stopwatch? _clock;

  List<List<StrokePoint>> get strokes => _strokes;

  /// Ink counts once a finger has moved, as in the mockup (a stray tap is not a signature).
  bool get hasInk => _strokes.any((s) => s.length > 1);

  void begin(double x, double y) {
    _clock ??= Stopwatch()..start();
    _strokes.add([StrokePoint(x, y, _clock!.elapsedMilliseconds)]);
    notifyListeners();
  }

  void extend(double x, double y) {
    if (_strokes.isEmpty) return;
    _strokes.last.add(StrokePoint(x, y, _clock!.elapsedMilliseconds));
    notifyListeners();
  }

  void clear() {
    _strokes.clear();
    _clock = null;
    notifyListeners();
  }

  /// `{"v":1,"width":1400,"height":560,"lineWidth":6,"strokes":[[{"x":..,"y":..,"t":..},...],...]}`.
  Uint8List strokesJson() => Uint8List.fromList(
    utf8.encode(
      jsonEncode({
        'v': 1,
        'width': signatureCanvasWidth.toInt(),
        'height': signatureCanvasHeight.toInt(),
        'lineWidth': signatureLineWidth.toInt(),
        'strokes': [
          for (final s in _strokes)
            [
              for (final p in s)
                {
                  'x': double.parse(p.x.toStringAsFixed(1)),
                  'y': double.parse(p.y.toStringAsFixed(1)),
                  't': p.t,
                },
            ],
        ],
      }),
    ),
  );

  /// Draws the signature on white at 1400 x 560 and returns it with the stroke data.
  Future<SignatureData> export() async {
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    const size = Size(signatureCanvasWidth, signatureCanvasHeight);
    canvas.drawRect(Offset.zero & size, Paint()..color = AppColors.surface);
    paintStrokes(canvas, _strokes, 1);
    final image = await recorder.endRecording().toImage(
      signatureCanvasWidth.toInt(),
      signatureCanvasHeight.toInt(),
    );
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    return SignatureData(
      png: bytes!.buffer.asUint8List(),
      strokesJson: strokesJson(),
    );
  }
}

/// Paints [strokes] scaled by [scale]: round caps and joins, a lone touch as a dot.
void paintStrokes(
  Canvas canvas,
  List<List<StrokePoint>> strokes,
  double scale,
) {
  final line = Paint()
    ..color = AppColors.navy
    ..style = PaintingStyle.stroke
    ..strokeWidth = signatureLineWidth * scale
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round;
  final dot = Paint()..color = AppColors.navy;
  for (final s in strokes) {
    if (s.length == 1) {
      canvas.drawCircle(
        Offset(s.first.x * scale, s.first.y * scale),
        signatureLineWidth * scale / 2,
        dot,
      );
      continue;
    }
    final path = Path()..moveTo(s.first.x * scale, s.first.y * scale);
    for (final p in s.skip(1)) {
      path.lineTo(p.x * scale, p.y * scale);
    }
    canvas.drawPath(path, line);
  }
}

/// The signature area of SignatureFlow.dc.html: white, a 2 px dashed navy border, rounded 12, drawn on with a finger or
/// a stylus. It claims the touch at once, so a page that scrolls does not move while someone signs.
class SignaturePad extends StatelessWidget {
  const SignaturePad({
    super.key,
    required this.controller,
    required this.semanticLabel,
    this.height = 170,
  });

  final SignaturePadController controller;
  final String semanticLabel;
  final double height;

  @override
  Widget build(BuildContext context) => Semantics(
    label: semanticLabel,
    child: LayoutBuilder(
      builder: (context, box) {
        // As in the mockup, x and y are mapped separately: the pad is `width` x `height` on the screen and always
        // 1400 x 560 in the canvas, so a stroke at the bottom edge of the pad is at the bottom edge of the saved PNG.
        final sx = box.maxWidth / signatureCanvasWidth;
        final sy = height / signatureCanvasHeight;
        Offset toCanvas(Offset local) => Offset(
          (local.dx / sx).clamp(0, signatureCanvasWidth),
          (local.dy / sy).clamp(0, signatureCanvasHeight),
        );
        return RawGestureDetector(
          gestures: {
            EagerGestureRecognizer:
                GestureRecognizerFactoryWithHandlers<EagerGestureRecognizer>(
                  EagerGestureRecognizer.new,
                  (_) {},
                ),
          },
          child: Listener(
            behavior: HitTestBehavior.opaque,
            onPointerDown: (e) {
              final p = toCanvas(e.localPosition);
              controller.begin(p.dx, p.dy);
            },
            onPointerMove: (e) {
              final p = toCanvas(e.localPosition);
              controller.extend(p.dx, p.dy);
            },
            child: CustomPaint(
              key: const Key('signature-pad'),
              size: Size(box.maxWidth, height),
              painter: _PadPainter(controller, sx, sy),
            ),
          ),
        );
      },
    ),
  );
}

class _PadPainter extends CustomPainter {
  _PadPainter(this.controller, this.sx, this.sy) : super(repaint: controller);
  final SignaturePadController controller;
  final double sx;
  final double sy;

  @override
  void paint(Canvas canvas, Size size) {
    final box = RRect.fromRectAndRadius(
      Offset.zero & size,
      const Radius.circular(12),
    );
    canvas.drawRRect(box, Paint()..color = AppColors.surface);
    canvas.save();
    canvas.clipRRect(box);
    canvas.scale(sx, sy);
    paintStrokes(canvas, controller.strokes, 1);
    canvas.restore();
    _dash(canvas, box.deflate(1));
  }

  @override
  bool shouldRepaint(_PadPainter old) => old.sx != sx || old.sy != sy;
}

/// A white box with the same 2 px dashed navy border as the signature area (the mockup's photo and signature inputs).
class DashedBox extends StatelessWidget {
  const DashedBox({super.key, required this.child, this.padding});
  final Widget child;
  final EdgeInsetsGeometry? padding;

  @override
  Widget build(BuildContext context) => CustomPaint(
    painter: _DashedPainter(),
    child: Padding(padding: padding ?? EdgeInsets.zero, child: child),
  );
}

class _DashedPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final box = RRect.fromRectAndRadius(
      Offset.zero & size,
      const Radius.circular(12),
    );
    canvas.drawRRect(box, Paint()..color = AppColors.surface);
    _dash(canvas, box.deflate(1));
  }

  @override
  bool shouldRepaint(_DashedPainter old) => false;
}

void _dash(Canvas canvas, RRect rect) {
  final border = Paint()
    ..color = AppColors.navy
    ..style = PaintingStyle.stroke
    ..strokeWidth = 2;
  for (final metric in (Path()..addRRect(rect)).computeMetrics()) {
    var d = 0.0;
    while (d < metric.length) {
      canvas.drawPath(metric.extractPath(d, d + 6), border);
      d += 10;
    }
  }
}
