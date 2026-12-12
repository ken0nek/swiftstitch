// swift-tools-version:6.4
import PackageDescription

let package = Package(
    name: "Planner",
    platforms: [.macOS(.v14), .iOS(.v16)],
    products: [
        .library(name: "Planning", targets: ["Planning"]),
        .library(name: "PlanningCxx", type: .dynamic, targets: ["PlanningCxx"]),
        .executable(name: "PlannerWasm", targets: ["PlannerWasm"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftwasm/JavaScriptKit.git", exact: "0.65.0")
    ],
    targets: [
        .target(name: "Planning"),
        .target(
            name: "PlanningWeb",
            dependencies: ["Planning", "JavaScriptKit"],
            swiftSettings: [.enableExperimentalFeature("Extern")],
            plugins: [.plugin(name: "BridgeJS", package: "JavaScriptKit")]
        ),
        .executableTarget(
            name: "PlannerWasm",
            dependencies: ["PlanningWeb", .product(name: "JavaScriptEventLoop", package: "JavaScriptKit")]
        ),
        .target(name: "PlanningCxxSupport"),
        .target(
            name: "PlanningCxx",
            dependencies: ["Planning", "PlanningCxxSupport"],
            swiftSettings: [.interoperabilityMode(.Cxx)]
        ),
    ]
)
