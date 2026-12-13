import AppKit
import Observation

@MainActor @Observable
final class Store {
    private let storage: ConnectionStorage
    private let fetch: @Sendable (Connection, Int) async throws -> [Renewal]
    private let defaults: UserDefaults
    private var connection: Connection?
    private var renewals: [Renewal] = []
    private var lastAttempt = Date.distantPast
    private var retryMinutes: Int?
    private(set) var lastUpdate: Date?
    private(set) var failure: ConnectionError?
    private(set) var busy = false
    private(set) var days: Int
    var interval: Int { didSet { defaults.set(interval, forKey: "interval") } }
    var showLogos: Bool { didSet { defaults.set(showLogos, forKey: "showLogos") } }
    var hidden: Bool { didSet { defaults.set(hidden, forKey: "hidden") } }
    var opacity: Double { didSet { defaults.set(opacity, forKey: "opacity") } }
    var theme: String { didSet { defaults.set(theme, forKey: "theme") } }
    var retryingNetwork: Bool { retryMinutes != nil }
    var site: URL? { connection?.site }
    var now = Date()
    var items: [Renewal] { renewals.filter { $0.daysLeft(from: now) >= 0 } }

    init(
        storage: ConnectionStorage = Keychain(), defaults: UserDefaults = .standard,
        fetch: @escaping @Sendable (Connection, Int) async throws -> [Renewal] = PublicAPI.fetch
    ) {
        self.storage = storage
        self.fetch = fetch
        self.defaults = defaults
        defaults.register(defaults: [
            "showLogos": true, "interval": 30, "days": 30, "opacity": 0.8, "theme": "system",
        ])
        days = defaults.integer(forKey: "days")
        interval = defaults.integer(forKey: "interval")
        showLogos = defaults.bool(forKey: "showLogos")
        hidden = defaults.bool(forKey: "hidden")
        opacity = defaults.double(forKey: "opacity")
        theme = defaults.string(forKey: "theme") ?? "system"
        do { connection = try storage.load() } catch { failure = .keychain }
    }

    func connect(address: String, token: String, days: Int) async throws {
        guard !busy else { throw ConnectionError.unavailable }
        let next = try Connection(address: address, input: token, previous: connection)
        busy = true
        defer { busy = false }
        let results: [Renewal]
        do {
            results = try await fetch(next, days)
        } catch {
            if next == connection && !Task.isCancelled { recordFailure(error) }
            throw error
        }
        try Task.checkCancellation()
        if next != connection { try storage.save(next) }
        connection = next
        self.days = days
        defaults.set(days, forKey: "days")
        update(results)
    }

    func disconnect() throws {
        guard !busy else { throw ConnectionError.unavailable }
        try storage.remove()
        connection = nil
        failure = nil
        retryMinutes = nil
        renewals = []
        lastUpdate = nil
    }

    func refreshIfNeeded(at date: Date = Date(), networkAvailable: Bool = false) async {
        now = date
        if networkAvailable {
            guard retryingNetwork else { return }
        } else {
            // A path can become usable before the failed request finishes. Retry on the minute timer too.
            let minutes = min(interval, retryMinutes ?? interval)
            guard date.timeIntervalSince(lastAttempt) >= Double(minutes * 60) else { return }
        }
        await refresh()
    }

    func refresh() async {
        guard let connection, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            update(try await fetch(connection, days))
        } catch {
            recordFailure(error)
        }
    }

    private func recordFailure(_ error: Error) {
        lastAttempt = Date()
        switch (error as? URLError)?.code {
        case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost,
            .cannotConnectToHost, .dnsLookupFailed:
            retryMinutes = min(interval, max(1, (retryMinutes ?? 0) * 2))
        default:
            retryMinutes = nil
        }
        failure = error as? ConnectionError ?? .unavailable
        if failure == .denied {
            renewals = []
            lastUpdate = nil
        }
    }

    private func update(_ results: [Renewal]) {
        now = Date()
        renewals = results
        lastUpdate = now
        lastAttempt = now
        retryMinutes = nil
        failure = nil
    }

    func openSite() {
        if let site { NSWorkspace.shared.open(site) }
    }
}
