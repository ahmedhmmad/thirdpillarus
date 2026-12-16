import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../theme.dart';

/// The small photo from the download, or the mockup's silhouette when the record has none.
class PersonPhoto extends StatelessWidget {
  const PersonPhoto({
    super.key,
    required this.bytes,
    this.width = 72,
    this.height = 72,
    this.radius = 12,
    this.label,
  });

  final Uint8List? bytes;
  final double width;
  final double height;
  final double radius;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final b = bytes;
    return Semantics(
      label: label,
      image: true,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(radius),
        child: SizedBox(
          width: width,
          height: height,
          child: b == null
              ? ColoredBox(
                  color: AppColors.gold,
                  child: CustomPaint(painter: _Silhouette()),
                )
              : Image.memory(
                  b,
                  fit: BoxFit.cover,
                  alignment: Alignment.topCenter,
                  gaplessPlayback: true,
                  errorBuilder: (_, _, _) => const ColoredBox(
                    color: AppColors.gold,
                    child: CustomPaint(painter: _Silhouette()),
                  ),
                ),
        ),
      ),
    );
  }
}

/// The head and shoulders of ScanDistribution.dc.html (a 40 x 40 drawing at 45% navy).
class _Silhouette extends CustomPainter {
  const _Silhouette();

  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 40;
    final paint = Paint()..color = AppColors.navy.withValues(alpha: 0.45);
    canvas.drawCircle(Offset(20 * k, 15 * k), 7.5 * k, paint);
    final path = Path()
      ..moveTo(5 * k, 40 * k)
      ..cubicTo(6.5 * k, 30.5 * k, 13 * k, 26 * k, 20 * k, 26 * k)
      ..cubicTo(27 * k, 26 * k, 33.5 * k, 30.5 * k, 35 * k, 40 * k)
      ..close();
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter old) => false;
}
