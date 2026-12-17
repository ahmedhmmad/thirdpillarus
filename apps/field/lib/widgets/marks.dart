import 'package:flutter/material.dart';

/// The tick and the cross of ScanDistribution.dc.html, drawn as the mockup's SVG paths (24 x 24 viewBox, round caps)
/// so they do not depend on an icon font.
class TickMark extends StatelessWidget {
  const TickMark({
    super.key,
    required this.color,
    this.size = 20,
    this.stroke = 2.5,
  });
  final Color color;
  final double size;
  final double stroke;

  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: _MarkPainter(color, stroke, tick: true),
  );
}

class CrossMark extends StatelessWidget {
  const CrossMark({
    super.key,
    required this.color,
    this.size = 20,
    this.stroke = 2.5,
  });
  final Color color;
  final double size;
  final double stroke;

  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: _MarkPainter(color, stroke, tick: false),
  );
}

class _MarkPainter extends CustomPainter {
  const _MarkPainter(this.color, this.stroke, {required this.tick});
  final Color color;
  final double stroke;
  final bool tick;

  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 24;
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke * k
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final path = Path();
    if (tick) {
      path
        ..moveTo(5 * k, 12 * k)
        ..lineTo(10 * k, 17 * k)
        ..lineTo(20 * k, 7 * k);
    } else {
      path
        ..moveTo(6 * k, 6 * k)
        ..lineTo(18 * k, 18 * k)
        ..moveTo(18 * k, 6 * k)
        ..lineTo(6 * k, 18 * k);
    }
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant _MarkPainter old) =>
      old.color != color || old.stroke != stroke || old.tick != tick;
}

/// The back chevron of ProfileMobile.dc.html (a "‹" that turns around in right-to-left).
class BackChevron extends StatelessWidget {
  const BackChevron({super.key, required this.color});
  final Color color;

  @override
  Widget build(BuildContext context) {
    final rtl = Directionality.of(context) == TextDirection.rtl;
    return CustomPaint(
      size: const Size(24, 24),
      painter: _ChevronPainter(color, rtl),
    );
  }
}

class _ChevronPainter extends CustomPainter {
  const _ChevronPainter(this.color, this.rtl);
  final Color color;
  final bool rtl;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final x1 = rtl ? 9.0 : 15.0;
    final x2 = rtl ? 15.0 : 9.0;
    final path = Path()
      ..moveTo(x1, 5)
      ..lineTo(x2, 12)
      ..lineTo(x1, 19);
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant _ChevronPainter old) =>
      old.color != color || old.rtl != rtl;
}

/// The arrow of a drop-down, drawn here so the screens do not depend on an icon font.
class DownChevron extends StatelessWidget {
  const DownChevron({super.key, this.color = const Color(0xFF4A5068)});
  final Color color;

  @override
  Widget build(BuildContext context) =>
      CustomPaint(size: const Size(20, 20), painter: _DownPainter(color));
}

class _DownPainter extends CustomPainter {
  const _DownPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(
      Path()
        ..moveTo(5, 8)
        ..lineTo(10, 13)
        ..lineTo(15, 8),
      paint,
    );
  }

  @override
  bool shouldRepaint(covariant _DownPainter old) => old.color != color;
}
