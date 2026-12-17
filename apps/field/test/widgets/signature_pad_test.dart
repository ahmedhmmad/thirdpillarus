import 'dart:convert';
import 'dart:ui' as ui;

import 'package:bms_field/widgets/signature_pad.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    'strokes at the bottom and right edges of the pad are in the exported PNG',
    (tester) async {
      final c = SignaturePadController();
      addTearDown(c.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.topLeft,
              child: SizedBox(
                width: 332,
                child: SignaturePad(controller: c, semanticLabel: 'pad'),
              ),
            ),
          ),
        ),
      );
      final box = tester.getTopLeft(find.byKey(const Key('signature-pad')));
      // Near the bottom-right corner of a 332 x 170 pad.
      final g = await tester.startGesture(box + const Offset(300, 160));
      await g.moveBy(const Offset(20, 6));
      await g.moveBy(const Offset(6, 0));
      await g.up();
      await tester.pump();
      expect(c.hasInk, isTrue);

      final data = await tester.runAsync(c.export);
      final strokes = jsonDecode(utf8.decode(data!.strokesJson)) as Map;
      final pts = ((strokes['strokes'] as List).single as List).cast<Map>();
      final maxY = pts
          .map((p) => (p['y'] as num).toDouble())
          .reduce((a, b) => a > b ? a : b);
      final maxX = pts
          .map((p) => (p['x'] as num).toDouble())
          .reduce((a, b) => a > b ? a : b);
      expect(maxY, greaterThan(500), reason: 'bottom of the 560 canvas');
      expect(maxX, greaterThan(1300), reason: 'right of the 1400 canvas');

      // The PNG has ink where the strokes say it is (the old code left everything below y = 440 out).
      final bytes = await tester.runAsync(() async {
        final codec = await ui.instantiateImageCodec(data.png);
        final img = (await codec.getNextFrame()).image;
        expect((img.width, img.height), (1400, 560));
        final raw = (await img.toByteData())!;
        bool inked(int x, int y) {
          final i = (y * 1400 + x) * 4;
          return raw.getUint8(i) < 100 &&
              raw.getUint8(i + 2) > 40; // navy, not white
        }

        var low = false;
        for (var y = 470; y < 560 && !low; y++) {
          for (var x = 0; x < 1400 && !low; x++) {
            low = inked(x, y);
          }
        }
        var right = false;
        for (var x = 1300; x < 1400 && !right; x++) {
          for (var y = 0; y < 560 && !right; y++) {
            right = inked(x, y);
          }
        }
        return (low, right);
      });
      expect(bytes!.$1, isTrue, reason: 'ink in the bottom 90 rows');
      expect(bytes.$2, isTrue, reason: 'ink in the right 100 columns');
    },
  );
}
