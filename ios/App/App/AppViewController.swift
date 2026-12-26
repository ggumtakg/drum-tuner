import UIKit
import WebKit
import Capacitor

@objc(AppViewController)
class AppViewController: CAPBridgeViewController {

    private let darkBg = UIColor(
        red: 8.0 / 255.0,
        green: 13.0 / 255.0,
        blue: 24.0 / 255.0,
        alpha: 1.0
    )

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = darkBg
        webView?.isOpaque = false
        webView?.backgroundColor = darkBg
        webView?.scrollView.backgroundColor = darkBg
        webView?.allowsBackForwardNavigationGestures = true
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(InternalAudioCapturePlugin())
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }
}
