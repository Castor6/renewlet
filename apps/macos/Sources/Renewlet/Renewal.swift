import Foundation

struct Renewal: Identifiable, Sendable {
    let id, name, date, amount: String
    let automatic: Bool
    let logoURL: URL?
    private let components: DateComponents

    init(
        id: String, name: String, price: String, currency: String, date: String, automatic: Bool,
        logo: String? = nil
    ) throws {
        guard let match = date.wholeMatch(of: /([0-9]{4})-([0-9]{2})-([0-9]{2})/),
            let value = Decimal(string: price, locale: Locale(identifier: "en_US_POSIX"))
        else { throw ConnectionError.invalidData }
        let parts = DateComponents(year: Int(match.1), month: Int(match.2), day: Int(match.3))
        guard parts.isValidDate(in: Calendar(identifier: .gregorian)) else { throw ConnectionError.invalidData }
        self.id = id
        self.name = name
        self.date = date
        self.automatic = automatic
        logoURL = logo.flatMap(LogoLoader.source)
        components = parts
        let number = value.formatted(.number.locale(Locale(identifier: "zh_CN")).precision(.fractionLength(0...6)))
        let symbol = ["CNY": "¥", "USD": "$", "EUR": "€", "GBP": "£", "JPY": "JP¥", "HKD": "HK$"][currency]
        amount = (symbol ?? currency + " ") + number
    }

    // The API sends a calendar day, not a UTC instant.
    func daysLeft(from now: Date, zone: TimeZone = .current) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard let due = calendar.date(from: components) else { return -1 }
        return calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: due).day ?? -1
    }

    func label(from now: Date) -> String {
        switch daysLeft(from: now) {
        case 0: "今天"
        case 1: "明天"
        case 2: "后天"
        case let days: "\(days) 天后"
        }
    }

    var monthDay: String { "\(components.month ?? 0)月\(components.day ?? 0)日" }
}
