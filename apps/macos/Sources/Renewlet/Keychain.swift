import Foundation
import Security

protocol ConnectionStorage {
    func load() throws -> Connection?
    func save(_ connection: Connection) throws
    func remove() throws
}

struct Keychain: ConnectionStorage {
    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.renewlet.desktop",
            kSecAttrAccount as String: "Public API",
        ]
    }

    func load() throws -> Connection? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
            let stored = try? JSONDecoder().decode(Connection.self, from: data)
        else { throw ConnectionError.keychain }
        return try Connection(address: stored.site.absoluteString, input: stored.token)
    }

    func save(_ connection: Connection) throws {
        let fields: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(connection),
            kSecAttrLabel as String: "Renewlet Desktop",
        ]
        var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(fields) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw ConnectionError.keychain }
    }

    func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ConnectionError.keychain }
    }
}
