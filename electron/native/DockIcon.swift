import AppKit
import ApplicationServices

// Prints {"x","y","width","height"} for an app's Dock tile, in global points from the top left.
// Reads through Accessibility and never asks for it: without access it prints nothing.
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
	var value: CFTypeRef?
	return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func children(_ element: AXUIElement) -> [AXUIElement] {
	attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

guard CommandLine.arguments.count == 2, AXIsProcessTrusted(),
	let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first
else { exit(1) }

let bundle = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath().path
let dockElement = AXUIElementCreateApplication(dock.processIdentifier)
AXUIElementSetMessagingTimeout(dockElement, 0.2)

// A second running copy adds its own tile after the first.
let tile = children(dockElement).flatMap(children).last { item in
	guard attribute(item, kAXSubroleAttribute) as? String == "AXApplicationDockItem" else { return false }
	return (attribute(item, kAXURLAttribute) as? URL)?.resolvingSymlinksInPath().path == bundle
}
guard let tile,
	let position = attribute(tile, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
	let size = attribute(tile, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID()
else { exit(1) }

var origin = CGPoint.zero
var extent = CGSize.zero
guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
	AXValueGetValue(size as! AXValue, .cgSize, &extent), extent.width > 0, extent.height > 0
else { exit(1) }
print("{\"x\":\(origin.x),\"y\":\(origin.y),\"width\":\(extent.width),\"height\":\(extent.height)}")
