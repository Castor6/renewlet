import CryptoKit
import WebKit

@MainActor
enum FilteredSVG {
    private static let cache: NSCache<NSData, NSImage> = {
        let cache = NSCache<NSData, NSImage>()
        cache.countLimit = 64
        return cache
    }()

    // Concurrent renders share an offscreen view. Release it once the batch finishes.
    private static weak var activeView: WKWebView?

    private static func renderer() -> WKWebView {
        if let view = activeView { return view }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        activeView = view
        return view
    }

    static func render(_ data: Data) async -> NSImage? {
        let key = Data(SHA256.hash(data: data)) as NSData
        if let image = cache.object(forKey: key) { return image }
        let view = renderer()
        // Decode the SVG strictly as an image in a blank document. Never insert its markup into the DOM.
        let script = """
            const image = new Image();
            image.src = "data:image/svg+xml;base64," + encoded;
            await image.decode();
            if (!image.naturalWidth || !image.naturalHeight) return null;
            const scale = 96 / Math.max(image.naturalWidth, image.naturalHeight);
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
            canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/png").split(",")[1];
            """
        guard
            let result = try? await view.callAsyncJavaScript(
                script, arguments: ["encoded": data.base64EncodedString()], contentWorld: .defaultClient
            ) as? String, let png = Data(base64Encoded: result), let image = NSImage(data: png), image.isValid
        else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }
}
