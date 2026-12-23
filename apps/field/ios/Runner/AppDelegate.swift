import Flutter
import Network
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    guard let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "FieldGateway") else { return }
    let channel = FlutterMethodChannel(
      name: "us.thirdpillar.field/hub", binaryMessenger: registrar.messenger())
    channel.setMethodCallHandler { call, result in
      guard call.method == "gateway" else {
        result(FlutterMethodNotImplemented)
        return
      }
      // Resolve each time because the scanner can switch hotspots between scans.
      let monitor = NWPathMonitor(requiredInterfaceType: .wifi)
      var finished = false
      func finish(_ address: String?) {
        guard !finished else { return }
        finished = true
        monitor.pathUpdateHandler = nil
        monitor.cancel()
        result(address)
      }
      monitor.pathUpdateHandler = { path in
        finish(path.status == .satisfied ? AppDelegate.privateGateway(path.gateways) : nil)
      }
      monitor.start(queue: .main)
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish(nil) }
    }
  }

  // Discovery supplies an address only. Dart verifies the signed distribution's TLS pin.
  static func privateGateway(_ endpoints: [NWEndpoint]) -> String? {
    for endpoint in endpoints {
      guard case let .hostPort(.ipv4(ip), _) = endpoint else { continue }
      let bytes = Array(ip.rawValue)
      if bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1]))
          || (bytes[0] == 192 && bytes[1] == 168) {
        return bytes.map { String($0) }.joined(separator: ".")
      }
    }
    return nil
  }
}
