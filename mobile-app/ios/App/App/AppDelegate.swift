import UIKit
import UserNotifications
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    static weak var plugin: YssNativeSecurity?
    static var openLink: String?
    static var token: String?

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Self.token = token.map { String(format: "%02x", $0) }.joined()
        Self.plugin?.pushChanged()
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Self.token = nil
        Self.plugin?.pushChanged()
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        DispatchQueue.main.async {
            Self.plugin?.notifyListeners("pushForeground", data: [:])
            done([.banner, .list, .sound])
        }
    }

    static var lastOpened: String?
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        let data = info["data"] as? [String: Any]
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let raw = (info["deepLink"] as? String) ?? (data?["deepLink"] as? String),
              raw.hasPrefix("yssbot://open?"), raw.count <= 1024 else { done(); return }
        DispatchQueue.main.async {
            let identifier = response.notification.request.identifier
            guard Self.lastOpened != identifier else { done(); return }
            Self.lastOpened = identifier
            Self.openLink = raw
            Self.plugin?.pushOpened()
            done()
        }
    }


    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var shield: UIView?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let response = options.notificationResponse, let delegate = UIApplication.shared.delegate as? AppDelegate {
            delegate.userNotificationCenter(.current(), didReceive: response) {}
        }
        self.scene(scene, openURLContexts: options.urlContexts)
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        guard let url = contexts.first?.url, url.scheme?.lowercased() == "yssbot", url.host == "open" else { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }

    func sceneWillResignActive(_ scene: UIScene) {
        guard let window, shield == nil else { return }
        let cover = UIView(frame: window.bounds)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.backgroundColor = .systemBackground
        window.addSubview(cover)
        shield = cover
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        shield?.removeFromSuperview()
        shield = nil
    }
}
