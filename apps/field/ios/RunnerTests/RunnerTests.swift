import Flutter
import UIKit
import XCTest
import Network
@testable import Runner

class RunnerTests: XCTestCase {

  func testGatewayAcceptsOnlyPrivateIPv4() {
    func endpoint(_ ip: String) -> NWEndpoint {
      .hostPort(host: .ipv4(IPv4Address(ip)!), port: 443)
    }
    for ip in ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.43.1"] {
      XCTAssertEqual(AppDelegate.privateGateway([endpoint(ip)]), ip)
    }
    for ip in ["127.0.0.1", "172.15.0.1", "172.32.0.1", "203.0.113.1"] {
      XCTAssertNil(AppDelegate.privateGateway([endpoint(ip)]))
    }
    XCTAssertNil(AppDelegate.privateGateway([]))
    XCTAssertNil(AppDelegate.privateGateway([.hostPort(host: "example.invalid", port: 443)]))
  }

}
