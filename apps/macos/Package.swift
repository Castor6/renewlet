// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Renewlet",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "Renewlet"),
        .testTarget(name: "RenewletTests", dependencies: ["Renewlet"]),
    ]
)
