import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

/// The camera behind an interface, so tests inject a fake and never touch a platform plugin.
abstract class QrCamera {
  /// A live preview that calls [onCode] with each QR value it reads (the screen ignores repeats) and [onUnavailable]
  /// once when the camera cannot be opened (no permission, no camera).
  Widget view({
    required void Function(String raw) onCode,
    required VoidCallback onUnavailable,
  });
}

/// The phone's camera through `mobile_scanner`, QR codes only.
class MobileScannerCamera implements QrCamera {
  const MobileScannerCamera();

  @override
  Widget view({
    required void Function(String raw) onCode,
    required VoidCallback onUnavailable,
  }) => _MobileScannerView(onCode: onCode, onUnavailable: onUnavailable);
}

class _MobileScannerView extends StatefulWidget {
  const _MobileScannerView({required this.onCode, required this.onUnavailable});
  final void Function(String raw) onCode;
  final VoidCallback onUnavailable;

  @override
  State<_MobileScannerView> createState() => _MobileScannerViewState();
}

class _MobileScannerViewState extends State<_MobileScannerView> {
  final _controller = MobileScannerController(
    formats: const [BarcodeFormat.qrCode],
    facing: CameraFacing.back,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MobileScanner(
    controller: _controller,
    onDetect: (capture) {
      for (final b in capture.barcodes) {
        final v = b.rawValue;
        if (v != null && v.isNotEmpty) {
          widget.onCode(v);
          return;
        }
      }
    },
    errorBuilder: (context, error) {
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => widget.onUnavailable(),
      );
      return const SizedBox.shrink();
    },
  );
}
