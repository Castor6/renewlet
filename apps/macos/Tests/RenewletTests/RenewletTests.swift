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
    store.hidden = true
    let restored = Store(storage: storage, defaults: defaults)
    #expect(restored.site == store.site)
    #expect(restored.hidden)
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

@MainActor @Test func desktopLayoutAndHandles() throws {
    _ = NSApplication.shared
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let store = Store(storage: MemoryStorage(), defaults: defaults)
    let panel = DesktopPanel(store: store, defaults: defaults) {}
    defer { panel.close() }
    #expect(panel.level < .normal)
    #expect(!panel.hidesOnDeactivate)
    let content = try #require(panel.contentView)
    content.layoutSubtreeIfNeeded()
    func handles(_ view: NSView) -> [WindowHandle.Handle] {
        if let handle = view as? WindowHandle.Handle { return [handle] }
        return view.subviews.flatMap { handles($0) }
    }
    let regions = handles(content)
    let drag = try #require(regions.first { !$0.resize })
    let grip = try #require(regions.first { $0.resize })
    #expect(drag.bounds.width > 100)
    #expect(grip.bounds.height >= 20)
    let old = panel.frame
    let anchor = NSPoint(x: old.midX, y: old.maxY - 20)
    drag.applyDrag(to: panel, from: old, start: anchor, point: .init(x: anchor.x + 30, y: anchor.y - 20))
    let moved = panel.frame
    #expect(moved.origin == old.offsetBy(dx: 30, dy: -20).origin)
    grip.applyDrag(to: panel, from: moved, start: anchor, point: .init(x: anchor.x + 10, y: anchor.y - 10))
    let resized = panel.frame
    #expect(resized.maxY == moved.maxY)
    #expect(resized.width == old.width + 10)
    #expect(resized.height == old.height + 10)
    panel.savePosition()
    panel.setFrame(old, display: false)
    panel.restore()
    #expect(panel.frame == resized)
    grip.applyDrag(to: panel, from: resized, start: anchor, point: .init(x: anchor.x - 500, y: anchor.y + 500))
    #expect(panel.frame.size == panel.minSize)
}
