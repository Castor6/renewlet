import Foundation

enum ConnectionError: Error, LocalizedError, Equatable {
    case address, token, denied, redirect, unavailable, invalidData, keychain

    var errorDescription: String? {
        switch self {
        case .address: "请填写完整的 HTTPS 站点地址。本机可使用 http://localhost 或 127.0.0.1。"
        case .token: "请输入以 rlt_ 开头的完整 Public API 令牌。"
        case .denied: "令牌无效或已撤销，请在设置中更新。"
        case .redirect: "站点发生重定向，请直接填写最终地址。"
        case .unavailable: "连接失败，请检查网络和站点地址。"
        case .invalidData: "未收到有效的续费数据，请检查站点地址及 API。"
        case .keychain: "无法访问登录钥匙串，请检查访问权限后重试。"
        }
    }
}

struct Connection: Codable, Equatable, Sendable {
    let site: URL
    let token: String

    static func siteURL(_ address: String) throws -> URL {
        let raw = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var parts = URLComponents(string: raw, encodingInvalidCharacters: false),
            let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
            parts.query == nil, parts.fragment == nil,
            parts.scheme?.lowercased() == "https"
                || (parts.scheme?.lowercased() == "http"
                    && ["localhost", "127.0.0.1", "[::1]"].contains(host.lowercased()))
        else { throw ConnectionError.address }
        while parts.percentEncodedPath.hasSuffix("/") { parts.percentEncodedPath.removeLast() }
        guard let url = parts.url else { throw ConnectionError.address }
        return url
    }

    init(address: String, input: String, previous: Connection? = nil) throws {
        site = try Self.siteURL(address)
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        // Never carry a saved token over to a different site.
        token = trimmed.isEmpty && previous?.site == site ? previous?.token ?? "" : trimmed
        guard token.wholeMatch(of: /rlt_[A-Za-z0-9_-]{43}/) != nil else { throw ConnectionError.token }
    }

    func request(days: Int) -> URLRequest {
        let url = site.appending(path: "api/public/v1/due")
            .appending(queryItems: [URLQueryItem(name: "days", value: String(days))])
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }
}

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

enum PublicAPI {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: RejectRedirects(), delegateQueue: nil)
    }()

    static func fetch(_ connection: Connection, days: Int) async throws -> [Renewal] {
        let (data, response) = try await session.data(for: connection.request(days: days))
        return try decode(data, status: (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    static func decode(_ data: Data, status: Int) throws -> [Renewal] {
        switch status {
        case 200: break
        case 300..<400: throw ConnectionError.redirect
        case 401, 403: throw ConnectionError.denied
        default: throw ConnectionError.unavailable
        }
        guard let response = try? JSONDecoder().decode(Response.self, from: data), response.ok
        else { throw ConnectionError.invalidData }
        return try response.data.items.compactMap { item in
            let sub = item.subscription
            guard item.dueType == "renewal", ["active", "trial"].contains(sub.status) else { return nil }
            return try Renewal(
                id: sub.id, name: sub.name, price: sub.price, currency: sub.currency,
                date: item.dueDate, automatic: sub.autoRenew, logo: sub.logo)
        }.sorted { $0.date < $1.date }
    }

    private struct Response: Decodable {
        let ok: Bool
        let data: Payload
        struct Payload: Decodable { let items: [Item] }
        struct Item: Decodable {
            let dueType, dueDate: String
            let subscription: Subscription
        }
        struct Subscription: Decodable {
            let id, name, price, currency, status: String
            let autoRenew: Bool
            let logo: String?
        }
    }
}
