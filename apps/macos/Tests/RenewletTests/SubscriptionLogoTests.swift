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

@MainActor @Test func logoDecodingSupportsVectorsAndBoundedRasterImages() throws {
    let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">
          <rect width="40" height="20" fill="red"/>
        </svg>
        """
    let image = try #require(LogoLoader.decode(Data(svg.utf8)))
    #expect(image.size.width / image.size.height == 2)
    let icon = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../web/public/icon-192.png").standardizedFileURL
    let png = try #require(LogoLoader.decode(try Data(contentsOf: icon)))
    #expect(png.size.width > 0 && png.size.width <= 96)
    #expect(LogoLoader.decode(Data("<html>Not found</html>".utf8)) == nil)
    #expect(LogoLoader.decode(Data(repeating: 0, count: 2 * 1024 * 1024 + 1)) == nil)
}
