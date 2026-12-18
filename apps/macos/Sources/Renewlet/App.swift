import Network
import SwiftUI

@main @MainActor
struct RenewletApp {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSWindowDelegate {
    private let store: Store
    private lazy var panel = DesktopPanel(store: store) { [weak self] in self?.showSettings() }
    private var settingsWindow: NSWindow?
    private var status: NSStatusItem?
    private let network = NWPathMonitor()

    init(store: Store = Store()) {
        self.store = store
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        configureMenu()
        panel.orderFrontRegardless()
        applyTheme()
        network.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor [weak self] in
                await self?.store.refreshIfNeeded(networkAvailable: true)
            }
        }
        network.start(queue: .main)
        observeRefreshNotifications()
        let timer = Timer(timeInterval: 60, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        timer.tolerance = 5
        RunLoop.main.add(timer, forMode: .common)
        if store.site == nil { showSettings() } else { refresh() }
    }

    func observeRefreshNotifications(
        calendar: NotificationCenter = .default, workspace: NotificationCenter = NSWorkspace.shared.notificationCenter
    ) {
        let selector = #selector(refreshAfterNotification(_:))
        workspace.addObserver(self, selector: selector, name: NSWorkspace.didWakeNotification, object: nil)
        calendar.addObserver(self, selector: selector, name: .NSCalendarDayChanged, object: nil)
    }

    // NotificationCenter invokes selectors on the posting thread, including at midnight.
    @objc nonisolated private func refreshAfterNotification(_ notification: Notification) {
        Task { @MainActor [weak self] in self?.refresh() }
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        panel.restore()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel.orderFrontRegardless()
        showSettings()
        return false
    }

    @objc private func tick() {
        Task { await store.refreshIfNeeded() }
    }

    @objc private func refresh() {
        store.now = Date()
        guard !store.busy, store.site != nil else { return }
        Task { await store.refresh() }
    }

    private func applyTheme() {
        switch store.theme {
        case "light": panel.appearance = NSAppearance(named: .aqua)
        case "dark": panel.appearance = NSAppearance(named: .darkAqua)
        default: panel.appearance = nil
        }
        withObservationTracking {
            _ = store.theme
        } onChange: { [weak self] in
            Task { @MainActor in self?.applyTheme() }
        }
    }

    @objc private func showSettings() {
        if settingsWindow == nil {
            let window = NSWindow(
                contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.title = "Renewlet 设置"
            window.isReleasedWhenClosed = false
            window.delegate = self
            let view = SettingsView(store: store) { [weak window] in window?.close() }
            window.contentView = NSHostingView(rootView: view)
            window.center()
            settingsWindow = window
        }
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        settingsWindow = nil
    }

    @objc private func showSite() { store.openSite() }
    @objc private func toggleAmounts() { store.hidden.toggle() }
    @objc private func togglePanel() {
        if panel.isVisible { panel.orderOut(nil) } else { panel.orderFrontRegardless() }
    }
    @objc private func resetPanel() {
        panel.restore(reset: true)
        panel.orderFrontRegardless()
    }
    @objc private func quit() { NSApp.terminate(nil) }

    private func configureMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(
            systemSymbolName: "calendar.badge.clock", accessibilityDescription: "Renewlet")
        item.button?.toolTip = "Renewlet · 即将续费"
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        status = item

        // Accessory apps still need responder-chain commands for text fields.
        let main = NSMenu()
        let edit = NSMenu(title: "编辑")
        let appMenu = NSMenu()
        main.addItem(withTitle: "Renewlet", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "关闭设置", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        appMenu.addItem(
            withTitle: "退出 Renewlet", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        main.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        NSApp.mainMenu = main
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        func add(_ title: String, _ action: Selector?, enabled: Bool = true) {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = self
            item.isEnabled = enabled
        }
        if store.site != nil {
            for item in store.items.prefix(5) {
                let price = store.hidden ? "" : "   \(item.amount)"
                add("\(item.label(from: store.now))   \(item.name.prefix(24))\(price)", #selector(showSite))
            }
            add("打开 Renewlet", #selector(showSite))
            add(store.busy ? "正在刷新…" : "立即刷新", #selector(refresh), enabled: !store.busy)
            menu.addItem(.separator())
        }
        add(store.hidden ? "显示金额" : "隐藏金额", #selector(toggleAmounts))
        add(panel.isVisible ? "隐藏小组件" : "显示小组件", #selector(togglePanel))
        add("重置位置和大小", #selector(resetPanel))
        add("设置…", #selector(showSettings))
        menu.addItem(.separator())
        add("退出 Renewlet", #selector(quit))
    }
}
