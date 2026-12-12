import ImageIO
import SwiftUI
import UniformTypeIdentifiers

struct SubscriptionLogo: View {
    let name: String
    let url: URL?
    let lastUpdate: Date?
    @State private var image: NSImage?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        let dark = scheme == .dark
        let ink = Color(red: 0.06, green: 0.07, blue: 0.10)
        Group {
            if let image {
                Image(nsImage: image)
                    .resizable().scaledToFit()
                    .shadow(color: ink.opacity(dark ? 0.28 : 0.42), radius: 0.7)
                    .shadow(color: ink.opacity(dark ? 0.14 : 0.18), radius: 0.7, y: 0.7)
                    .shadow(color: .white.opacity(dark ? 0.34 : 0.82), radius: 0.7)
                    .padding(3)
                    .frame(width: 32, height: 32)
                    .background((dark ? Color(white: 0.9).opacity(0.88) : .white.opacity(0.62)), in: shape)
                    .overlay(shape.strokeBorder(dark ? .white.opacity(0.22) : .black.opacity(0.08)))
                    .shadow(color: ink.opacity(dark ? 0.24 : 0.04), radius: 1, y: 0.7)
            } else {
                let palette: [Color] = [.teal, .indigo, .blue, .pink, .purple, .orange]
                let color = palette[name.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
                Text(name.prefix(1).uppercased())
                    .font(.system(size: 16, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white).frame(width: 32, height: 32)
                    .background(color.gradient, in: shape)
            }
        }
        .accessibilityHidden(true)
        .task(id: lastUpdate) {
            guard let url, let data = try? await LogoLoader.download(url), !Task.isCancelled,
                let decoded = await LogoLoader.decode(data), !Task.isCancelled
            else { return }
            image = decoded
        }
    }
}

enum LogoLoader {
    private static let limit = 2 * 1024 * 1024

    // Public logos use an independent session, including across CDN redirects.
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = URLCache(memoryCapacity: 8 * 1024 * 1024, diskCapacity: 0, directory: nil)
        config.timeoutIntervalForResource = 15
        return URLSession(configuration: config, delegate: LogoRedirects(), delegateQueue: nil)
    }()

    static func source(_ value: String) -> URL? {
        guard var parts = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
            let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
            ["https", "http"].contains(parts.scheme?.lowercased()),
            !parts.path.hasPrefix("/api/app/assets/")
        else { return nil }
        parts.scheme = "https"
        return parts.url
    }

    static func request(_ url: URL) -> URLRequest? {
        guard let safeURL = source(url.absoluteString) else { return nil }
        var request = URLRequest(url: safeURL, timeoutInterval: 10)
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        return request
    }

    static func download(_ url: URL) async throws -> Data {
        guard let request = request(url) else { throw URLError(.badURL) }
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.expectedContentLength <= limit
        else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return data
    }

    @MainActor static func decode(_ data: Data) async -> NSImage? {
        guard !data.isEmpty, data.count <= limit else { return nil }
        if let source = CGImageSourceCreateWithData(data as CFData, nil),
            let type = CGImageSourceGetType(source), UTType(type as String)?.conforms(to: .image) == true
        {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 96,
            ]
            guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                return nil
            }
            return NSImage(cgImage: thumb, size: .zero)
        }

        guard data.prefix(4096).range(of: Data("<svg".utf8)) != nil else { return nil }
        // AppKit omits SVG filters such as feGaussianBlur.
        if data.range(of: Data("<filter".utf8)) != nil, let image = await FilteredSVG.render(data) {
            return image
        }
        guard let image = NSImage(data: data), image.isValid,
            image.size.width > 0, image.size.height > 0
        else { return nil }
        return image
    }
}

private final class LogoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(request.url.flatMap(LogoLoader.request))
    }
}
