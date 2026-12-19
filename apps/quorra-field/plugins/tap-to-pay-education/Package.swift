// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "QuorraTapToPayEducation",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "QuorraTapToPayEducation",
            targets: ["TapToPayEducationPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    targets: [
        .target(
            name: "TapToPayEducationPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor")
            ],
            path: "ios/Sources/TapToPayEducationPlugin")
    ]
)
