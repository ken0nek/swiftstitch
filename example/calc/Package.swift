// swift-tools-version:6.4
import PackageDescription

let package = Package(
    name: "Calc",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [
        .library(name: "CalcCore", targets: ["CalcCore"]),
        .library(name: "CalcCxx", type: .dynamic, targets: ["CalcCxx"]),
        .executable(name: "CalcWasm", targets: ["CalcWasm"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftwasm/JavaScriptKit.git", exact: "0.65.0")
    ],
    targets: [
        .target(name: "CalcCore"),
        .target(
            name: "CalcJS",
            dependencies: ["CalcCore", "JavaScriptKit"],
            swiftSettings: [.enableExperimentalFeature("Extern")],
            plugins: [.plugin(name: "BridgeJS", package: "JavaScriptKit")]
        ),
        .executableTarget(
            name: "CalcWasm",
            dependencies: ["CalcJS", .product(name: "JavaScriptEventLoop", package: "JavaScriptKit")]
        ),
        .target(name: "CalcCxxSupport"),
        .target(
            name: "CalcCxx",
            dependencies: ["CalcCore", "CalcCxxSupport"],
            swiftSettings: [.interoperabilityMode(.Cxx)]
        ),
    ]
)
