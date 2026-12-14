import AVFoundation
import Capacitor
import LocalAuthentication
import Security
import Network
import CryptoKit
import DeviceCheck
import Speech
import UIKit
import UserNotifications

final class YssBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        let security = YssNativeSecurity()
        bridge?.registerPluginInstance(security)
        bridge?.registerPluginInstance(YssInteractionFeedback(security: security))
    }
}

@objc(YssInteractionFeedback)
public final class YssInteractionFeedback: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YssInteractionFeedback"
    public let jsName = "YssInteractionFeedback"
    public let pluginMethods = ["play"].compactMap { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    private weak var security: YssNativeSecurity?

    init(security: YssNativeSecurity) {
        super.init()
        self.security = security
    }

    @objc func play(_ call: CAPPluginCall) {
        let kind = call.getString("kind")
        DispatchQueue.main.async { [weak self] in
            defer { call.resolve() }
            guard UIApplication.shared.applicationState == .active,
                  self?.security?.canPlayFeedback == true else { return }
            switch kind {
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            default: break
            }
        }
    }
}

@objc(YssNativeSecurity)
public final class YssNativeSecurity: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YssNativeSecurity"
    public let jsName = "YssNativeSecurity"
    public let pluginMethods = [
        "discoverPairing", "cancelDiscovery", "hasPrivateWiFi",
        "scanPairing", "openSettings", "registerPush", "secureSet", "secureGet", "secureDelete", "verifyBiometric", "proveAction",
        "startSpeechRecognition", "stopSpeechRecognition", "cancelSpeechRecognition"
    ].compactMap { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let engine = AVAudioEngine()
    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var session = UUID()
    private var installed = false
    private var auth: LAContext?

    public override func load() {
        AppDelegate.plugin = self
        pushOpened()
        NotificationCenter.default.addObserver(self, selector: #selector(suspend),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @objc private func suspend() {
        discovery?.finish()
        scanner?.finish(nil)
        auth?.invalidate()
        auth = nil
        resetSpeech()
    }

    fileprivate var canPlayFeedback: Bool {
        !installed && task == nil && scanner == nil && auth == nil &&
            bridge?.viewController?.presentedViewController == nil
    }

    private var discovery: PairingDiscovery?

    @objc func hasPrivateWiFi(_ call: CAPPluginCall) {
        call.resolve(["available": PairingDiscovery.onWiFi()])
    }

    @objc func discoverPairing(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState != .background, let id = call.getString("id") else {
                call.reject("设备发现不可用。")
                return
            }
            self.discovery?.finish()
            let search = PairingDiscovery(id: id) { [weak owner = self] services in
                owner?.discovery = nil
                call.resolve(["services": services])
            }
            self.discovery = search
            search.start()
        }
    }

    @objc func cancelDiscovery(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.discovery?.id == call.getString("id") { self.discovery?.finish() }
            call.resolve()
        }
    }

    private weak var scanner: PairingScanner?

    @objc func scanPairing(_ call: CAPPluginCall) {
        AVCaptureDevice.requestAccess(for: .video) { allowed in
            DispatchQueue.main.async {
                guard allowed, let host = self.bridge?.viewController, self.scanner == nil,
                      host.presentedViewController == nil, UIApplication.shared.applicationState != .background
                else { call.reject("相机不可用，可输入设备码或粘贴配对链接。"); return }
                let camera = PairingScanner()
                camera.modalPresentationStyle = .fullScreen
                camera.complete = { code in
                    if let code { call.resolve(["uri": code]) }
                    else { call.reject("已退出扫码，可输入设备码或粘贴配对链接。") }
                }
                self.scanner = camera
                host.present(camera, animated: true)
            }
        }
    }

    func pushOpened() {
        guard let link = AppDelegate.openLink else { return }
        AppDelegate.openLink = nil
        notifyListeners("pushOpened", data: ["url": link], retainUntilConsumed: true)
    }

    func pushChanged() {
        notifyListeners("pushChanged", data: ["token": AppDelegate.token ?? ""], retainUntilConsumed: true)
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else {
                call.reject("无法打开系统设置")
                return
            }
            UIApplication.shared.open(url) { _ in call.resolve() }
        }
    }

    @objc func registerPush(_ call: CAPPluginCall) {
        let center = UNUserNotificationCenter.current()
        func register(_ allowed: Bool, unknown: Bool = false) {
            DispatchQueue.main.async {
                if allowed { UIApplication.shared.registerForRemoteNotifications() }
                call.resolve(["allowed": allowed, "unknown": unknown])
            }
        }
        if call.getBool("ask") == true {
            center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in register(granted) }
        } else {
            center.getNotificationSettings { settings in
                register([.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus), unknown: settings.authorizationStatus == .notDetermined)
            }
        }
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

    // An attachment is immutable. Its key is accessible only on this unlocked device.
    private func attachmentURL(_ base: [String: Any]) throws -> URL? {
        guard let id = base[kSecAttrAccount as String] as? String,
              id.range(of: "^yss_mobile_sec_v1:attachment_[a-f0-9]{32}$", options: .regularExpression) != nil else { return nil }
        let fm = FileManager.default
        var dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("PrivateAttachments", isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try dir.setResourceValues(attributes)
        return dir.appendingPathComponent(String(id.suffix(32)))
    }

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let base = query(call) else { return }
        guard let data = call.getString("value")?.data(using: .utf8) else {
            call.reject("Missing value")
            return
        }
        var stored = data
        var attachment: URL?
        do {
            attachment = try attachmentURL(base)
            if let file = attachment {
                let key = SymmetricKey(size: .bits256)
                let box = try AES.GCM.seal(data, using: key)
                guard let bytes = box.combined else { call.reject("附件加密失败"); return }
                try bytes.write(to: file, options: [.atomic, .completeFileProtection])
                stored = key.withUnsafeBytes { Data($0) }
            }
        } catch { call.reject("无法加密保存附件"); return }
        let update: [String: Any] = [
            kSecValueData as String: stored,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(base.merging(update) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { if let file = attachment { try? FileManager.default.removeItem(at: file) }; call.reject("安全存储写入失败"); return }
        call.resolve(["ok": true])
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard var base = query(call) else { return }
        base[kSecReturnData as String] = true
        base[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(base as CFDictionary, &result)
        if status == errSecItemNotFound { call.resolve(["value": NSNull()]); return }
        guard status == errSecSuccess, var data = result as? Data else { call.reject("请先解锁设备"); return }
        do {
            if let file = try attachmentURL(base) {
                let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
                data = try AES.GCM.open(box, using: SymmetricKey(data: data))
            }
        } catch { call.reject("附件校验失败，已保留原记录"); return }
        guard let value = String(data: data, encoding: .utf8) else {
            call.reject("安全存储不可用，请解锁设备后重试")
            return
        }
        call.resolve(["value": value])
    }

    @objc func secureDelete(_ call: CAPPluginCall) {
        guard let base = query(call) else { return }
        do {
            if let file = try attachmentURL(base), FileManager.default.fileExists(atPath: file.path) {
                try FileManager.default.removeItem(at: file)
            }
        } catch { call.reject("无法删除附件"); return }
        let status = SecItemDelete(base as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("无法删除本机记录")
            return
        }
        call.resolve(["ok": true])
    }

    private struct ActionChallenge: Decodable {
        let purpose, nonce, slot, publicKey, host, action, summary: String
    }

    // Only a non-exportable, biometric-only private key from this plugin's keychain
    // namespace can be certified. Never attest a key or an arbitrary hash supplied by JS.
    private func protectedKey(_ challenge: ActionChallenge, context: LAContext) throws -> SecKey {
        let tag = Data(("com.yss.bot.mobile.l3." + challenge.slot).utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tag,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecUseAuthenticationContext as String: context,
            kSecReturnRef as String: true
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecSuccess, let item { return item as! SecKey }
        guard status == errSecItemNotFound, challenge.publicKey.isEmpty,
              let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                  [.privateKeyUsage, .biometryCurrentSet], nil) else { throw ProofError.invalidKey }
        let attrs: [String: Any] = [
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecUseAuthenticationContext as String: context,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag,
                kSecAttrAccessControl as String: acl
            ] as [String: Any]
        ]
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, nil) else { throw ProofError.invalidKey }
        return key
    }

    private enum ProofError: Error { case invalidKey, invalidSession }

    @objc func proveAction(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.auth == nil, UIApplication.shared.applicationState == .active,
                  SecureEnclave.isAvailable, let raw = call.getString("challenge"),
                  raw.utf8.count <= 16_384,
                  let target = try? JSONDecoder().decode(ActionChallenge.self, from: Data(raw.utf8)),
                  target.purpose == "yss-mobile-action-v1",
                  ["approve_gui_single_foreground", "takeover_full_access_session"].contains(target.action),
                  target.slot.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                  target.nonce.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                call.reject("当前设备无法核实本笔操作，请在桌面原卡办理。")
                return
            }
            let context = LAContext()
            context.touchIDAuthenticationAllowableReuseDuration = 0
            context.localizedFallbackTitle = ""
            let reason = String((target.host + " · " + target.summary).prefix(220))
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
                call.reject("当前生物识别不可用，设备密码不能批准本笔操作。")
                return
            }
            self.auth = context
            defer {
                context.invalidate()
                if self.auth === context { self.auth = nil }
            }
            do {
                let ok = try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
                guard ok, self.auth === context, UIApplication.shared.applicationState != .background
                else { throw ProofError.invalidSession }
                context.interactionNotAllowed = true
                let key = try self.protectedKey(target, context: context)
                guard let publicKey = SecKeyCopyPublicKey(key),
                      let rawKey = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
                      target.publicKey.isEmpty || rawKey.base64EncodedString() == target.publicKey,
                      let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256,
                          Data(raw.utf8) as CFData, nil) as Data? else { throw ProofError.invalidKey }
                var result: [String: Any] = ["proof": target.nonce + "." + signature.base64EncodedString()]
                if target.publicKey.isEmpty {
                    let attest = DCAppAttestService.shared
                    guard attest.isSupported else {
                        call.reject("此设备无法证明应用来源，请在桌面原卡办理。")
                        return
                    }
                    let keyID = try await attest.generateKey()
                    let challenge = Data((raw + "\n" + rawKey.base64EncodedString()).utf8)
                    let attestation = try await attest.attestKey(keyID, clientDataHash: Data(SHA256.hash(data: challenge)))
                    result["enrollment"] = ["nonce": target.nonce, "keyId": keyID,
                        "publicKey": rawKey.base64EncodedString(), "attestation": attestation.base64EncodedString()]
                }
                guard self.auth === context, UIApplication.shared.applicationState != .background
                else { throw ProofError.invalidSession }
                call.resolve(result)
            } catch is LAError {
                call.reject("未完成本次生物识别。原操作未提交。")
            } catch ProofError.invalidKey {
                call.reject("本机核验密钥不可用或生物信息已变化，请回桌面核对设备授信。")
            } catch ProofError.invalidSession {
                call.reject("应用已离开前台，请核对原卡后重新核验。")
            } catch {
                call.reject("首次核验需要联网验证应用来源，请检查网络和应用签名。")
            }
        }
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
                    if self.auth === context { self.auth = nil }
                    context.invalidate()
                    guard ok else {
                        call.resolve(["verified": false, "reason": error?.localizedDescription ?? "核验已取消"])
                        return
                    }
                    call.resolve(["verified": true])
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

private final class PairingScanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let capture = AVCaptureSession()
    private let queue = DispatchQueue(label: "com.yss.bot.mobile.scan")
    private lazy var preview = AVCaptureVideoPreviewLayer(session: capture)
    var complete: ((String?) -> Void)?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
        let cancel = UIButton(type: .system)
        cancel.setTitle("取消扫码", for: .normal)
        cancel.tintColor = .white
        cancel.backgroundColor = .black
        cancel.layer.cornerRadius = 20
        cancel.translatesAutoresizingMaskIntoConstraints = false
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        view.addSubview(cancel)
        NSLayoutConstraint.activate([
            cancel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            cancel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            cancel.widthAnchor.constraint(equalToConstant: 132),
            cancel.heightAnchor.constraint(equalToConstant: 48)
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let output = AVCaptureMetadataOutput()
        guard complete != nil, let camera = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: camera), capture.canAddInput(input)
        else { finish(nil); return }
        capture.addInput(input)
        guard capture.canAddOutput(output) else { finish(nil); return }
        capture.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        queue.async { self.capture.startRunning() }
    }

    @objc private func close() { finish(nil) }

    func finish(_ code: String?) {
        guard let resolve = complete else { return }
        complete = nil
        queue.async { self.capture.stopRunning() }
        dismiss(animated: true) { resolve(code) }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        if let code = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue {
            finish(code)
        }
    }
}

// Browse names and DNS records only. A device code never enters the native discovery API,
// and matching several services never opens a socket to all of them.
private final class PairingDiscovery: NSObject, NetServiceDelegate {
    let id: String
    private var completion: (([[String: String]]) -> Void)?
    private var browser: NWBrowser?
    private var resolving = [String: NetService]()
    private var results = [String: String]()

    init(id: String, completion: @escaping ([[String: String]]) -> Void) {
        self.id = id
        self.completion = completion
        super.init()
    }

    func start() {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .wifi
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_yss-pair._tcp", domain: "local."), using: parameters)
        self.browser = browser
        browser.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.finish() }
        }
        browser.browseResultsChangedHandler = { [weak self] matches, _ in
            self?.resolve(matches)
        }
        browser.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.finish() }
    }

    private func resolve(_ matches: Set<NWBrowser.Result>) {
        guard completion != nil else { return }
        let names = Set(matches.compactMap { result -> String? in
            guard case .service(let name, _, _, _) = result.endpoint,
                  case .bonjour(let txt) = result.metadata, txt.dictionary["v"] == "1",
                  name.range(of: "^YSS-[A-F0-9]{8}$", options: .regularExpression) != nil else { return nil }
            return name
        })
        for name in Set(resolving.keys).subtracting(names) {
            resolving.removeValue(forKey: name)?.stop()
            results[name] = nil
        }
        for name in names.sorted().prefix(50) where resolving[name] == nil {
            let service = NetService(domain: "local.", type: "_yss-pair._tcp.", name: name)
            resolving[name] = service
            service.delegate = self
            service.resolve(withTimeout: 3)
        }
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        guard resolving[sender.name] === sender, (1...65535).contains(sender.port) else { return }
        for data in sender.addresses ?? [] where data.count >= MemoryLayout<sockaddr_in>.size {
            let addr = data.withUnsafeBytes { $0.loadUnaligned(as: sockaddr_in.self) }
            guard addr.sin_family == AF_INET, Self.onWiFi(addr.sin_addr.s_addr) else { continue }
            let ip = String(cString: inet_ntoa(addr.sin_addr))
            results[sender.name] = "ws://\(ip):\(sender.port)/direct"
            return
        }
    }

    static func onWiFi(_ remote: in_addr_t? = nil) -> Bool {
        func isPrivate(_ address: in_addr_t) -> Bool {
            let ip = UInt32(bigEndian: address)
            return ip >> 24 == 10 || ip >> 20 == 0xac1 || ip >> 16 == 0xc0a8
        }
        if let remote, !isPrivate(remote) { return false }
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0 else { return false }
        defer { freeifaddrs(head) }
        var current = head
        while let entry = current?.pointee {
            current = entry.ifa_next
            guard entry.ifa_flags & UInt32(IFF_UP | IFF_RUNNING) == UInt32(IFF_UP | IFF_RUNNING),
                  String(cString: entry.ifa_name) == "en0", let address = entry.ifa_addr,
                  address.pointee.sa_family == AF_INET, let mask = entry.ifa_netmask else { continue }
            let local = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
            guard isPrivate(local) else { continue }
            guard let remote else { return true }
            let bits = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
            if remote != local && bits != 0 && (local & bits) == (remote & bits) { return true }
        }
        return false
    }

    func finish() {
        guard let complete = completion else { return }
        completion = nil
        browser?.cancel()
        browser = nil
        for service in resolving.values {
            service.delegate = nil
            service.stop()
        }
        resolving.removeAll()
        complete(results.keys.sorted().map { ["name": $0, "url": results[$0]!] })
    }
}
