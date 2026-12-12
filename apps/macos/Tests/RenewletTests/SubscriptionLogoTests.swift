import AppKit
import Testing

@testable import Renewlet

@Test func dueItemPreservesSelectedLogoRatherThanGuessingFromName() throws {
    let url = "https://cdn.example.org/gh/icons@abc/svg/google-gemini.svg?color=1"
    let body = """
        {"ok":true,"data":{"items":[
          {"dueType":"renewal","dueDate":"2027-01-01","subscription":{
            "id":"1","name":"服务","price":"1","currency":"CNY","autoRenew":false,"status":"active","logo":"\(url)"}},
          {"dueType":"renewal","dueDate":"2027-01-02","subscription":{
            "id":"2","name":"服务","price":"1","currency":"CNY","autoRenew":true,"status":"active","logo":null}}
        ]}}
        """
    let results = try PublicAPI.decode(Data(body.utf8), status: 200)
    #expect(results.map { $0.logoURL?.absoluteString } == [url, nil])
}

@Test func logoRequestsAreIndependentOfTheAPIConnection() throws {
    let url = try #require(LogoLoader.source(" http://images.example.org/logo.png?size=64 "))
    let request = try #require(LogoLoader.request(url))
    #expect(request.url?.absoluteString == "https://images.example.org/logo.png?size=64")
    #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    #expect(request.value(forHTTPHeaderField: "Cookie") == nil)
    #expect(request.value(forHTTPHeaderField: "Referer") == nil)
    for value in [
        "/api/app/assets/abc", "https://site.example.org/api/app/assets/abc",
        "file:///tmp/logo.png", "data:image/png;base64,abc", "https://user:pass@example.org/x",
        "//example.org/icon.svg", "", " ",
    ] {
        #expect(LogoLoader.source(value) == nil)
    }
}

@MainActor @Test func logoDecodingSupportsVectorsAndBoundedRasterImages() async throws {
    let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">
          <rect width="40" height="20" fill="red"/>
        </svg>
        """
    let image = try #require(await LogoLoader.decode(Data(svg.utf8)))
    #expect(image.size.width / image.size.height == 2)
    let icon = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../web/public/icon-192.png").standardizedFileURL
    let png = try #require(await LogoLoader.decode(try Data(contentsOf: icon)))
    #expect(png.size.width > 0 && png.size.width <= 96)
    #expect(await LogoLoader.decode(Data("<html>Not found</html>".utf8)) == nil)
    #expect(await LogoLoader.decode(Data(repeating: 0, count: 2 * 1024 * 1024 + 1)) == nil)
}

@MainActor @Test func filteredSVGBlendsColorsAtTheBoundary() async throws {
    _ = NSApplication.shared
    let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="96" height="48" viewBox="0 0 96 48">
          <defs><filter id="blur"><feGaussianBlur stdDeviation="6"/></filter></defs>
          <g filter="url(#blur)">
            <rect width="48" height="48" fill="red"/>
            <rect x="48" width="48" height="48" fill="blue"/>
          </g>
        </svg>
        """
    let data = Data(svg.utf8)
    let image = try #require(await LogoLoader.decode(data))
    let tiff = try #require(image.tiffRepresentation)
    let bitmap = try #require(NSBitmapImageRep(data: tiff))
    #expect(bitmap.pixelsWide == 96)
    #expect(bitmap.pixelsHigh == 48)
    func pixel(_ x: Int) throws -> NSColor {
        try #require(bitmap.colorAt(x: x, y: 24)?.usingColorSpace(.sRGB))
    }
    let left = try pixel(24)
    let center = try pixel(48)
    let right = try pixel(72)
    #expect(left.redComponent > 0.85 && left.blueComponent < 0.15)
    #expect(right.blueComponent > 0.85 && right.redComponent < 0.15)
    #expect(center.redComponent > 0.25 && center.blueComponent > 0.25)
    #expect(center.redComponent < left.redComponent && center.blueComponent < right.blueComponent)
    #expect(center.alphaComponent > 0.9)
    let repeated = await LogoLoader.decode(data)
    #expect(image === repeated)
}
