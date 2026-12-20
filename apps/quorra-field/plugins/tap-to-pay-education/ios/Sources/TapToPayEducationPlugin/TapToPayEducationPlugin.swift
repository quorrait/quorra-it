import Foundation
import Capacitor
import UIKit
#if canImport(ProximityReader)
import ProximityReader
#endif

@objc(TapToPayEducationPlugin)
public class TapToPayEducationPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TapToPayEducationPlugin"
    public let jsName = "TapToPayEducation"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "showHowToTap", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hasNfc", returnType: CAPPluginReturnPromise)
    ]

    @objc func hasNfc(_ call: CAPPluginCall) {
        call.resolve(["hasNfc": true])
    }

    @objc func showHowToTap(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            Task {
                let presented = await self.presentHowToTap()
                call.resolve(["presented": presented])
            }
        }
    }

    @MainActor
    private func presentHowToTap() async -> Bool {
        #if canImport(ProximityReader)
        if #available(iOS 18.0, *) {
            do {
                let discovery = ProximityReaderDiscovery()
                let content = try await discovery.content(for: .payment(.howToTap))
                guard var top = bridge?.viewController else { return false }
                while let presented = top.presentedViewController {
                    top = presented
                }
                try await discovery.presentContent(content, from: top)
                return true
            } catch {
                return false
            }
        }
        #endif
        return false
    }
}
