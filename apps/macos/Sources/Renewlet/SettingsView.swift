import ServiceManagement
import SwiftUI

struct SettingsView: View {
    @Bindable var store: Store
    let finish: () -> Void
    @State private var address: String
    @State private var days: Int
    @State private var token = ""
    @State private var error: String?
    @State private var confirmRemoval = false
    @State private var loginStatus = SMAppService.mainApp.status
    @State private var saving: Task<Void, Never>?

    init(store: Store, finish: @escaping () -> Void) {
        self.store = store
        self.finish = finish
        _address = State(initialValue: store.site?.absoluteString ?? "")
        _days = State(initialValue: store.days)
        _error = State(initialValue: store.failure?.errorDescription)
    }

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    TextField("站点地址", text: $address, prompt: Text("https://renewlet.example.com"))
                        .autocorrectionDisabled()
                    SecureField("API 令牌", text: $token, prompt: Text(store.site == nil ? "rlt_…" : "地址不变时留空沿用原令牌"))
                    Picker("查看范围", selection: $days) {
                        ForEach([7, 14, 30, 60, 90], id: \.self) { Text("未来 \($0) 天") }
                    }
                } header: {
                    Text("连接 Renewlet")
                } footer: {
                    HStack {
                        Text("在网页「设置 → Public API」创建只读令牌。\n验证通过后，连接信息保存在本机钥匙串。")
                        Spacer()
                        Button("打开网页设置") {
                            if let url = try? Connection.siteURL(address) {
                                NSWorkspace.shared.open(url.appending(path: "settings"))
                            } else {
                                error = ConnectionError.address.errorDescription
                            }
                        }
                    }
                }
                .disabled(saving != nil)

                Section("桌面偏好") {
                    Picker("自动刷新", selection: $store.interval) {
                        ForEach([5, 15, 30, 60], id: \.self) { Text("每 \($0) 分钟") }
                    }
                    Picker("外观", selection: $store.theme) {
                        Text("跟随系统").tag("system")
                        Text("浅色").tag("light")
                        Text("深色").tag("dark")
                    }
                    Slider(value: $store.opacity, in: 0.25...1) { Text("背景不透明度") }
                    Toggle("加载订阅图标", isOn: $store.showLogos)
                        .help("直接访问订阅中的图标链接，不发送 Renewlet 令牌。关闭后显示首字。")
                    Toggle("隐藏金额", isOn: $store.hidden)
                    Toggle(
                        "登录时启动",
                        isOn: Binding(
                            get: { loginStatus == .enabled || loginStatus == .requiresApproval },
                            set: { setLogin($0) }
                        ))
                    if loginStatus == .requiresApproval {
                        Button("前往系统设置允许登录项") { SMAppService.openSystemSettingsLoginItems() }
                    }
                }
            }
            .formStyle(.grouped)
            if let error {
                Text(error).font(.callout).foregroundStyle(.red).padding([.horizontal, .bottom])
            }
            Divider()
            HStack {
                if store.site != nil {
                    Button("断开连接", role: .destructive) { confirmRemoval = true }
                        .disabled(store.busy)
                        .confirmationDialog("删除本机保存的连接？", isPresented: $confirmRemoval) {
                            Button("删除连接", role: .destructive) {
                                do {
                                    try store.disconnect()
                                    finish()
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                }
                Spacer()
                if store.busy { ProgressView().controlSize(.small) }
                Button("关闭") {
                    saving?.cancel()
                    finish()
                }.keyboardShortcut(.cancelAction)
                Button("验证并保存") {
                    error = nil
                    saving = Task {
                        defer { saving = nil }
                        do {
                            try await store.connect(address: address, token: token, days: days)
                            token = ""
                            finish()
                        } catch {
                            self.error = (error as? ConnectionError ?? .unavailable).errorDescription
                        }
                    }
                }
                .disabled(store.busy || address.isEmpty)
                .keyboardShortcut(.defaultAction)
            }.padding(16)
        }
        .frame(width: 460, height: 568)
        .onDisappear { saving?.cancel() }
    }

    private func setLogin(_ enabled: Bool) {
        do {
            if enabled { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            error = nil
        } catch {
            self.error = "无法更新登录项。请将应用放入「应用程序」后重试。"
        }
        loginStatus = SMAppService.mainApp.status
    }
}
