import AppKit
import Foundation
import Testing

@testable import Renewlet

private let testToken = "rlt_" + String(repeating: "a", count: 43)

@Test func requestIsScopedToItsSite() throws {
    let connection = try Connection(address: " https://example.org/home/ ", input: testToken)
    let request = connection.request(days: 14)
    #expect(request.url?.absoluteString == "https://example.org/home/api/public/v1/due?days=14")
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + testToken)
    #expect(try Connection(address: "https://example.org/home", input: "", previous: connection) == connection)
    #expect(throws: ConnectionError.token) {
        try Connection(address: "https://other.example.org", input: "", previous: connection)
    }
    #expect(throws: ConnectionError.token) {
        try Connection(address: "https://example.org", input: "rlt_invalid")
    }
    for address in [
        "http://example.org", "http://localhost.example.org", "https://user@example.org",
        "https://example.org?a=b", "https://example.org/#secret", "file:///tmp", "example.org",
    ] {
        #expect(throws: ConnectionError.address) { try Connection.siteURL(address) }
    }
    #expect(try Connection.siteURL("http://localhost:3000").port == 3000)
}

@Test func filterAndSortDueResponse() throws {
    let items = [
        ("b", "renewal", "active", "2026-12-18"),
        ("paused", "renewal", "paused", "2026-12-12"),
        ("trial", "trial", "trial", "2026-12-12"),
        ("expiry", "expiry", "active", "2026-12-12"),
        ("expired", "renewal", "expired", "2026-12-12"),
        ("cancelled", "renewal", "cancelled", "2026-12-12"),
        ("a", "renewal", "active", "2026-12-13"),
    ].map { id, type, status, date in
        """
        {"dueType":"\(type)","dueDate":"\(date)","subscription":{"id":"\(id)","name":"服务",
         "price":"12.000125","currency":"USD","autoRenew":\(id == "b"),"status":"\(status)","notes":"unused"}}
        """
    }
    let body = """
        {"ok":true,"data":{"items":[\(items.joined(separator: ","))]}}
        """
    let results = try PublicAPI.decode(Data(body.utf8), status: 200)
    #expect(results.map(\.id) == ["a", "b"])
    #expect(results.map(\.automatic) == [false, true])
    #expect(results.first?.amount == "$12.000125")
}

@Test func errorResponses() {
    for (status, reason) in [
        (200, ConnectionError.invalidData), (301, .redirect), (401, .denied),
        (403, .denied), (500, .unavailable),
    ] {
        #expect(throws: reason) { try PublicAPI.decode(Data("<html>".utf8), status: status) }
    }
}

@Test func calendarDatesUseLocalMidnight() throws {
    let due = try Renewal(id: "a", name: "音乐", price: "2.50", currency: "CNY", date: "2026-03-09", automatic: true)
    let now = try #require(ISO8601DateFormatter().date(from: "2026-03-08T16:30:00Z"))
    #expect(due.daysLeft(from: now, zone: try #require(TimeZone(identifier: "Asia/Shanghai"))) == 0)
    #expect(due.daysLeft(from: now, zone: try #require(TimeZone(identifier: "America/Los_Angeles"))) == 1)
    #expect(throws: ConnectionError.invalidData) {
        try Renewal(id: "b", name: "", price: "2", currency: "USD", date: "2026-02-29", automatic: false)
    }
}

private final class MemoryStorage: ConnectionStorage {
    var value: Connection?
    func load() -> Connection? { value }
    func save(_ connection: Connection) { value = connection }
    func remove() { value = nil }
}

@MainActor @Test(arguments: [Notification.Name.NSCalendarDayChanged, NSWorkspace.didWakeNotification])
func backgroundNotificationRefreshesWidget(_ name: Notification.Name) async throws {
    let storage = MemoryStorage()
    storage.value = try Connection(address: "https://example.org", input: testToken)
    let store = Store(storage: storage) { _, _ in [] }
    store.now = .distantPast
    let delegate = AppDelegate(store: store)
    let calendar = NotificationCenter()
    let workspace = NotificationCenter()
    delegate.observeRefreshNotifications(calendar: calendar, workspace: workspace)
    defer {
        calendar.removeObserver(delegate)
        workspace.removeObserver(delegate)
    }

    let center = name == .NSCalendarDayChanged ? calendar : workspace
    await Task.detached {
        dispatchPrecondition(condition: .notOnQueue(.main))
        center.post(name: name, object: nil)
    }.value

    let deadline = ContinuousClock.now + .seconds(2)
    while store.lastUpdate == nil && ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(10))
    }
    #expect(store.lastUpdate != nil)
    #expect(store.now > .distantPast)
}

@MainActor @Test func connectionLifecycle() async throws {
    let storage = MemoryStorage()
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = Store(storage: storage, defaults: defaults) { connection, _ in
        if connection.site.host == "bad.example.org" { throw ConnectionError.denied }
        return [
            try Renewal(id: "1", name: "测试", price: "100", currency: "CNY", date: "2099-01-01", automatic: false)
        ]
    }
    try await store.connect(address: "https://example.org", token: testToken, days: 7)
    #expect(store.items.count == 1)
    #expect(store.days == 7)
    do {
        try await store.connect(address: "https://bad.example.org", token: testToken, days: 14)
        Issue.record("Rejected credentials replaced the saved connection")
    } catch {
        #expect(error as? ConnectionError == .denied)
    }
    #expect(storage.value?.site.host == "example.org")
    #expect(store.days == 7)
    #expect(!store.busy)
    store.now = .distantFuture
    #expect(store.items.isEmpty)
    #expect(store.showLogos)
    store.showLogos = false
    store.hidden = true
    let restored = Store(storage: storage, defaults: defaults)
    #expect(restored.site == store.site)
    #expect(restored.hidden)
    #expect(!restored.showLogos)
    try store.disconnect()
    #expect(store.site == nil)
    #expect(storage.value == nil)
    #expect(store.lastUpdate == nil)
}

private actor MockServer {
    var count = 0
    func next() throws -> [Renewal] {
        count += 1
        switch count {
        case 1:
            return [
                try Renewal(id: "1", name: "服务", price: "99", currency: "USD", date: "2099-01-01", automatic: true)
            ]
        case 2: throw ConnectionError.unavailable
        default: throw ConnectionError.denied
        }
    }
}

@MainActor @Test func networkFailureKeepsLastDataButRevocationClearsIt() async throws {
    let server = MockServer()
    let storage = MemoryStorage()
    storage.value = try Connection(address: "https://example.org", input: testToken)
    let store = Store(storage: storage) { _, _ in try await server.next() }
    await store.refresh()
    let lastUpdate = store.lastUpdate
    await store.refresh()
    #expect(store.items.count == 1)
    #expect(store.failure == .unavailable)
    #expect(store.lastUpdate == lastUpdate)
    await store.refresh()
    #expect(store.failure == .denied)
    #expect(store.items.isEmpty)
    #expect(store.lastUpdate == nil)
}

@MainActor @Test func desktopWindowMouseEvents() async throws {
    _ = NSApplication.shared
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let storage = MemoryStorage()
    storage.value = try Connection(address: "https://example.org", input: testToken)
    let store = Store(storage: storage, defaults: defaults) { _, _ in
        [try Renewal(id: "1", name: "测试", price: "1", currency: "CNY", date: "2099-01-01", automatic: true)]
    }
    await store.refresh()
    let panel = DesktopPanel(store: store, defaults: defaults) {}
    defer { panel.close() }
    #expect(panel.level < .normal)
    #expect(!panel.hidesOnDeactivate)
    let content = try #require(panel.contentView)
    content.layoutSubtreeIfNeeded()

    func drag(x: CGFloat, y: CGFloat, dx: CGFloat, dy: CGFloat) throws {
        let start = NSPoint(x: panel.frame.minX + x, y: panel.frame.minY + y)
        func send(_ type: NSEvent.EventType, fraction: CGFloat) throws {
            let position = NSPoint(x: start.x + dx * fraction, y: start.y + dy * fraction)
            let event = try #require(
                NSEvent.mouseEvent(
                    with: type, location: panel.convertPoint(fromScreen: position),
                    modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: panel.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
            panel.sendEvent(event)
        }
        try send(.leftMouseDown, fraction: 0)
        try send(.leftMouseDragged, fraction: 0.5)
        try send(.leftMouseDragged, fraction: 1)
        try send(.leftMouseUp, fraction: 1)
        content.layoutSubtreeIfNeeded()
    }

    // Include the former dead zone above the title, a row, and empty space below it.
    for y in [panel.frame.height - 7, panel.frame.height - 26, panel.frame.height - 75, 100] {
        let before = panel.frame
        try drag(x: 80, y: y, dx: 10, dy: -6)
        #expect(panel.frame == before.offsetBy(dx: 10, dy: -6))
    }
    let moved = panel.frame
    try drag(x: 80, y: 100, dx: 1, dy: -2)
    #expect(panel.frame == moved)
    try drag(x: moved.width - 26, y: moved.height - 26, dx: 40, dy: -30)
    #expect(panel.frame == moved)
    try drag(x: 32, y: 19, dx: 50, dy: 30)
    #expect(panel.frame == moved)
    try drag(x: moved.width - 24, y: 19, dx: 10, dy: -10)
    let resized = panel.frame
    #expect(defaults.string(forKey: "desktopScreen") != nil)
    #expect(defaults.string(forKey: "desktopVisibleFrame") != nil)
    #expect(resized.maxY == moved.maxY)
    #expect(resized.width == moved.width + 10)
    #expect(resized.height == moved.height + 10)
    panel.setFrame(moved, display: false)
    panel.restore()
    #expect(panel.frame == resized)
    try drag(x: resized.width - 24, y: 19, dx: -500, dy: 500)
    #expect(panel.frame.size == panel.minSize)
}

private actor LoginServer {
    private(set) var requests = 0

    func fetch() throws -> [Renewal] {
        requests += 1
        switch requests {
        case 1: throw URLError(.notConnectedToInternet)
        case 2: throw URLError(.cannotFindHost)
        case 3: return []
        default: throw ConnectionError.denied
        }
    }
}

@MainActor @Test func networkRecoveryBypassesLongRefreshInterval() async throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let storage = MemoryStorage()
    storage.value = try Connection(address: "https://example.org", input: testToken)
    let server = LoginServer()
    let store = Store(storage: storage, defaults: defaults) { _, _ in try await server.fetch() }
    store.interval = 60
    await store.refresh()
    #expect(store.failure == .unavailable)
    #expect(store.retryingNetwork)
    await store.refreshIfNeeded(networkAvailable: true)
    #expect(await server.requests == 2)
    // DNS is still starting up. Recover even if there is no further network change.
    await store.refreshIfNeeded(at: Date().addingTimeInterval(65))
    #expect(await server.requests == 2)
    await store.refreshIfNeeded(at: Date().addingTimeInterval(125))
    #expect(store.lastUpdate != nil)
    #expect(store.failure == nil)
    await store.refreshIfNeeded(networkAvailable: true)
    await store.refreshIfNeeded(at: Date().addingTimeInterval(1800))
    #expect(await server.requests == 3)
    await store.refreshIfNeeded(at: Date().addingTimeInterval(3605))
    #expect(store.failure == .denied)
    await store.refreshIfNeeded(networkAvailable: true)
    await store.refreshIfNeeded(at: Date().addingTimeInterval(300))
    #expect(await server.requests == 4)
}

@MainActor @Test func transientScreenChangesPreserveDesktopPlacement() throws {
    _ = NSApplication.shared
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = Store(storage: MemoryStorage(), defaults: defaults)
    let large = DesktopPanel.Display(id: "external", bounds: NSRect(x: 0, y: 60, width: 1800, height: 1040))
    let small = DesktopPanel.Display(id: "built-in", bounds: NSRect(x: 0, y: 50, width: 1200, height: 750))
    let saved = NSRect(x: 1380, y: 726, width: 400, height: 350)
    defaults.set(NSStringFromRect(saved), forKey: "desktopFrame")
    let panel = DesktopPanel(store: store, defaults: defaults) {}
    defer { panel.close() }

    // A legacy frame just outside the visible area should slide into view without being replaced.
    let smaller = large.bounds.insetBy(dx: 30, dy: 30)
    panel.restore(on: [.init(id: "external", bounds: smaller)])
    #expect(panel.frame == saved.offsetBy(dx: -10, dy: -6))
    #expect(defaults.string(forKey: "desktopFrame") == NSStringFromRect(saved))

    defaults.set(large.id, forKey: "desktopScreen")
    defaults.set(NSStringFromRect(large.bounds), forKey: "desktopVisibleFrame")
    panel.restore(on: [small])
    #expect(panel.frame == NSRect(x: 780, y: 426, width: 400, height: 350))
    panel.restore(on: [small, large])
    #expect(panel.frame == saved)
    let shifted = DesktopPanel.Display(id: large.id, bounds: large.bounds.offsetBy(dx: -1800, dy: 20))
    panel.restore(on: [small, shifted])
    #expect(panel.frame == saved.offsetBy(dx: -1800, dy: 20))
    #expect(defaults.string(forKey: "desktopFrame") == NSStringFromRect(saved))

    panel.restore(reset: true)
    #expect(defaults.string(forKey: "desktopFrame") == NSStringFromRect(panel.frame))
    #expect(defaults.string(forKey: "desktopScreen") != large.id)
}
