import AVFoundation
import Capacitor
import LocalAuthentication
import Security
import Speech
import UIKit

final class YssBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(YssNativeSecurity())
    }
}

@objc(YssNativeSecurity)
public final class YssNativeSecurity: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YssNativeSecurity"
    public let jsName = "YssNativeSecurity"
    public let pluginMethods = [
        "secureSet", "secureGet", "secureDelete", "verifyBiometric",
        "startSpeechRecognition", "stopSpeechRecognition", "cancelSpeechRecognition"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let engine = AVAudioEngine()
    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var session = UUID()
    private var installed = false
    private var auth: LAContext?

    public override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(suspend),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @objc private func suspend() {
        auth?.invalidate()
        resetSpeech()
    }

    private func query(_ call: CAPPluginCall) -> [String: Any]? {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing key")
            return nil
        }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "com.yss.bot.mobile",
            kSecAttrAccount as String: key
        ]
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let base = query(call) else { return }
        guard let data = call.getString("value")?.data(using: .utf8) else {
            call.reject("Missing value")
            return
        }
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(base.merging(update) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { call.reject("安全存储写入失败"); return }
        call.resolve(["ok": true])
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard var base = query(call) else { return }
        base[kSecReturnData as String] = true
        base[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(base as CFDictionary, &result)
        if status == errSecItemNotFound { call.resolve(["value": NSNull()]); return }
        guard status == errSecSuccess, let data = result as? Data,
            let value = String(data: data, encoding: .utf8) else {
            call.reject("安全存储不可用，请解锁设备后重试")
            return
        }
        call.resolve(["value": value])
    }

    @objc func secureDelete(_ call: CAPPluginCall) {
        guard let base = query(call) else { return }
        let status = SecItemDelete(base as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("无法删除本机记录")
            return
        }
        call.resolve(["ok": true])
    }

    @objc func verifyBiometric(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.auth == nil, UIApplication.shared.applicationState == .active else {
                call.reject("请回到前台重新核验")
                return
            }
            let context = LAContext()
            let fallback = call.getBool("allowDevicePasscode") ?? false
            let policy: LAPolicy = fallback ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
            context.touchIDAuthenticationAllowableReuseDuration = 0
            if !fallback { context.localizedFallbackTitle = "" }
            var reason: NSError?
            guard context.canEvaluatePolicy(policy, error: &reason) else {
                call.resolve(["verified": false, "reason": reason?.localizedDescription ?? "当前无法进行身份核验"])
                return
            }
            self.auth = context
            let message = [call.getString("title") ?? "身份核验", call.getString("subtitle") ?? ""].joined(separator: " · ")
            context.evaluatePolicy(policy, localizedReason: message) { ok, error in
                DispatchQueue.main.async {
                    self.auth = nil
                    context.invalidate()
                    guard ok else {
                        call.resolve(["verified": false, "reason": error?.localizedDescription ?? "核验已取消"])
                        return
                    }
                    call.resolve(["verified": true, "attestationId": UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()])
                }
            }
        }
    }

    @objc func startSpeechRecognition(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.resetSpeech()
            let token = self.session
            SFSpeechRecognizer.requestAuthorization { status in
                guard status == .authorized else { call.reject("permission_denied"); return }
                AVAudioSession.sharedInstance().requestRecordPermission { ok in
                    DispatchQueue.main.async {
                        guard ok else { call.reject("permission_denied"); return }
                        guard self.session == token else { call.reject("cancelled"); return }
                        self.listen(call, token: token)
                    }
                }
            }
        }
    }

    private func listen(_ call: CAPPluginCall, token: UUID) {
        guard let recognizer, recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            call.reject("unsupported")
            return
        }
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement)
            try audio.setActive(true)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                resetSpeech()
                call.reject("unsupported")
                return
            }
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            self.request = request
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            installed = true
            engine.prepare()
            try engine.start()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                DispatchQueue.main.async {
                    guard let self, self.session == token else { return }
                    if let result {
                        self.notifyListeners(result.isFinal ? "speechFinal" : "speechPartial",
                            data: ["text": result.bestTranscription.formattedString])
                        if result.isFinal { self.resetSpeech(); return }
                    }
                    if error != nil {
                        self.notifyListeners("speechError", data: ["code": "failed", "message": "未能识别，请重新录音或输入文字。"])
                        self.resetSpeech()
                    }
                }
            }
            call.resolve(["started": true])
        } catch {
            resetSpeech()
            call.reject("无法使用麦克风")
        }
    }

    private func finishAudio() {
        if engine.isRunning { engine.stop() }
        if installed { engine.inputNode.removeTap(onBus: 0); installed = false }
        if let request {
            request.endAudio()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        request = nil
    }

    private func resetSpeech() {
        session = UUID()
        finishAudio()
        task?.cancel()
        task = nil
    }

    @objc func stopSpeechRecognition(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.task == nil { self.resetSpeech() } else { self.finishAudio() }
            call.resolve()
        }
    }

    @objc func cancelSpeechRecognition(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.resetSpeech(); call.resolve() }
    }
}
