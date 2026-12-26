import AppKit

// The shipping app registers .recordly but does not consume open-file events.
// Use its library so its normal save and confirmation behavior stays in effect.
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  AXUIElementCopyAttributeValue(element, name as CFString, &value)
  return value
}

func children(_ element: AXUIElement) -> [AXUIElement] {
  attribute(element, "AXChildren") as? [AXUIElement] ?? []
}

func matches(_ element: AXUIElement, role: String, label: String) -> Bool {
  guard attribute(element, "AXRole") as? String == role else { return false }
  let key = role == "AXStaticText" ? "AXValue" : "AXDescription"
  return attribute(element, key) as? String == label
}

func find(_ root: AXUIElement, role: String, label: String) -> [AXUIElement] {
  if matches(root, role: role, label: label) { return [root] }
  return children(root).flatMap { find($0, role: role, label: label) }
}

guard CommandLine.arguments.count == 2, AXIsProcessTrusted() else { exit(2) }
let title = CommandLine.arguments[1]
let apps: [NSRunningApplication]
if let executable = ProcessInfo.processInfo.environment["RECORDLY_DEV_EXECUTABLE"] {
  // Other checkouts and unrelated apps may share Electron's bundle ID.
  apps = NSWorkspace.shared.runningApplications.filter { $0.executableURL?.path == executable }
} else {
  apps = NSRunningApplication.runningApplications(withBundleIdentifier: "dev.recordly.app")
}
guard apps.count == 1, let app = apps.first else { exit(3) }
app.activate()
let ax = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
let deadline = Date().addingTimeInterval(9)
var openedHome = false
var selected = false
while Date() < deadline {
  Thread.sleep(forTimeInterval: 0.15)
  let windows = attribute(ax, "AXWindows") as? [AXUIElement] ?? []
  guard let win = windows.first(where: { attribute($0, "AXTitle") as? String == "Recordly Editor" })
  else {
    if !openedHome,
      let hud = windows.first(where: { attribute($0, "AXTitle") as? String == "Recordly" }),
      let home = find(hud, role: "AXButton", label: "Home").first
    {
      guard AXUIElementPerformAction(home, "AXPress" as CFString) == .success else { exit(4) }
      openedHome = true
    }
    continue
  }
  if let rename = find(win, role: "AXButton", label: "Rename project").first {
    if !find(rename, role: "AXStaticText", label: title).isEmpty { exit(0) }
    if !openedHome && !selected, let home = find(win, role: "AXButton", label: "Home").first {
      guard AXUIElementPerformAction(home, "AXPress" as CFString) == .success else { exit(4) }
      openedHome = true
    }
  } else if !selected {
    let cards = find(win, role: "AXButton", label: title).filter { button in
      guard let parent = attribute(button, "AXParent") else { return false }
      return !find(parent as! AXUIElement, role: "AXPopUpButton", label: "Options for " + title)
        .isEmpty
    }
    guard cards.count <= 1 else { exit(5) }
    if let card = cards.first, attribute(card, "AXEnabled") as? Bool == true {
      guard AXUIElementPerformAction(card, "AXPress" as CFString) == .success else { exit(4) }
      selected = true
    }
  }
}
exit(6)
