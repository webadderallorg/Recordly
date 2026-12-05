import Foundation
import AppKit
import ApplicationServices

// Auto-video input driver: moves the mouse, clicks, types, presses keys and
// scrolls on behalf of an auto-video script. Posting events requires the
// Accessibility permission, which macOS attributes to the parent Recordly app.
//
// Protocol: one JSON object per line on stdin, one JSON reply per line on
// stdout. The helper prints {"ready":true,"trusted":<bool>} on start and then
// answers each command with {"id":<id>,"ok":true,...} or
// {"id":<id>,"ok":false,"error":"..."}. Commands run one at a time, in order.
// The helper exits when stdin closes. On SIGTERM, SIGINT or SIGHUP it first
// releases any mouse button or key it is holding down, so stopping a script
// mid-click never leaves a button stuck.
//
// Coordinates are global points with the origin at the top-left of the main
// display. Scroll dy > 0 scrolls the content down, like a web page's deltaY.

// Never become a foreground app or show a Dock icon.
NSApplication.shared.setActivationPolicy(.prohibited)

let eventSource = CGEventSource(stateID: .hidSystemState)
let frameIntervalSeconds = 1.0 / 120.0

struct DriverError: Error {
	let message: String
}

// MARK: - Output

let outputLock = NSLock()

func writeLine(_ object: [String: Any]) {
	guard
		let data = try? JSONSerialization.data(withJSONObject: object, options: []),
		let line = String(data: data, encoding: .utf8)
	else {
		return
	}
	outputLock.lock()
	FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
	outputLock.unlock()
}

// MARK: - Argument helpers

func number(_ command: [String: Any], _ key: String) throws -> Double {
	guard let value = command[key] as? NSNumber, value.doubleValue.isFinite else {
		throw DriverError(message: "\(key) must be a number")
	}
	return value.doubleValue
}

func optionalNumber(_ command: [String: Any], _ key: String, _ fallback: Double) throws -> Double {
	if command[key] == nil {
		return fallback
	}
	return try number(command, key)
}

func string(_ command: [String: Any], _ key: String) throws -> String {
	guard let value = command[key] as? String else {
		throw DriverError(message: "\(key) must be a string")
	}
	return value
}

func sleepMilliseconds(_ milliseconds: Double) {
	if milliseconds > 0 {
		Thread.sleep(forTimeInterval: milliseconds / 1000.0)
	}
}

// MARK: - Held input

// Every event is posted under postLock, which also guards the record of what
// is held down. A termination signal takes the same lock, so no new press can
// be posted after it has released everything.
let postLock = NSLock()
var stopping = false
var heldButtons: [Int64: CGPoint] = [:]
var heldKeys: Set<CGKeyCode> = []

func post(_ event: CGEvent?) throws {
	guard let event else {
		throw DriverError(message: "macOS could not create the input event")
	}
	postLock.lock()
	defer { postLock.unlock() }
	if stopping {
		throw DriverError(message: "the input driver is stopping")
	}
	event.post(tap: .cghidEventTap)
	recordHeldInput(event)
}

func recordHeldInput(_ event: CGEvent) {
	switch event.type {
	case .leftMouseDown, .rightMouseDown, .otherMouseDown:
		heldButtons[event.getIntegerValueField(.mouseEventButtonNumber)] = event.location
	case .leftMouseUp, .rightMouseUp, .otherMouseUp:
		heldButtons.removeValue(forKey: event.getIntegerValueField(.mouseEventButtonNumber))
	case .keyDown:
		heldKeys.insert(CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode)))
	case .keyUp:
		heldKeys.remove(CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode)))
	default:
		break
	}
}

/// Posts an "up" for every button and key still held. Call with postLock held.
func releaseHeldInput() {
	for (buttonNumber, location) in heldButtons {
		let button = CGMouseButton(rawValue: UInt32(buttonNumber)) ?? .center
		let upType: CGEventType =
			button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp
		CGEvent(
			mouseEventSource: eventSource,
			mouseType: upType,
			mouseCursorPosition: location,
			mouseButton: button
		)?.post(tap: .cghidEventTap)
	}
	for keyCode in heldKeys {
		CGEvent(keyboardEventSource: eventSource, virtualKey: keyCode, keyDown: false)?
			.post(tap: .cghidEventTap)
	}
	heldButtons.removeAll()
	heldKeys.removeAll()
}

// Recordly stops a run by killing this helper, possibly between a press and
// its release. Handle the signal on a background queue (the main thread may be
// sleeping mid-click), release what is held, and exit.
var terminationSources: [DispatchSourceSignal] = []
for terminationSignal in [SIGTERM, SIGINT, SIGHUP] {
	signal(terminationSignal, SIG_IGN)
	let source = DispatchSource.makeSignalSource(signal: terminationSignal, queue: .global())
	source.setEventHandler {
		postLock.lock()
		stopping = true
		releaseHeldInput()
		exit(0)
	}
	source.resume()
	terminationSources.append(source)
}

// MARK: - Mouse

func currentMouseLocation() -> CGPoint {
	CGEvent(source: nil)?.location ?? .zero
}

func easeInOut(_ t: Double) -> Double {
	t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
}

func moveMouse(to target: CGPoint, durationMs: Double) throws {
	let start = currentMouseLocation()
	let frames = max(1, Int((durationMs / 1000.0) / frameIntervalSeconds))
	for frame in 1...frames {
		let progress = easeInOut(Double(frame) / Double(frames))
		let point = CGPoint(
			x: start.x + (target.x - start.x) * progress,
			y: start.y + (target.y - start.y) * progress
		)
		try post(
			CGEvent(
				mouseEventSource: eventSource,
				mouseType: .mouseMoved,
				mouseCursorPosition: point,
				mouseButton: .left
			)
		)
		if frame < frames {
			Thread.sleep(forTimeInterval: frameIntervalSeconds)
		}
	}
}

func mouseEventTypes(for button: String) throws -> (CGEventType, CGEventType, CGMouseButton) {
	switch button {
	case "left":
		return (.leftMouseDown, .leftMouseUp, .left)
	case "right":
		return (.rightMouseDown, .rightMouseUp, .right)
	case "middle":
		return (.otherMouseDown, .otherMouseUp, .center)
	default:
		throw DriverError(message: "button must be left, right or middle")
	}
}

func click(at point: CGPoint, button: String, count: Int, moveDurationMs: Double) throws {
	guard (1...3).contains(count) else {
		throw DriverError(message: "count must be 1, 2 or 3")
	}
	let (downType, upType, mouseButton) = try mouseEventTypes(for: button)
	try moveMouse(to: point, durationMs: moveDurationMs)

	for clickState in 1...count {
		for type in [downType, upType] {
			let event = CGEvent(
				mouseEventSource: eventSource,
				mouseType: type,
				mouseCursorPosition: point,
				mouseButton: mouseButton
			)
			event?.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
			try post(event)
			// A short press reads as a real click to apps that debounce input.
			sleepMilliseconds(type == downType ? 40 : 0)
		}
		if clickState < count {
			sleepMilliseconds(80)
		}
	}
}

func scroll(dx: Int, dy: Int) throws {
	let steps = max(abs(dx), abs(dy))
	guard steps > 0 else {
		return
	}
	// Spread the scroll over several events so it looks smooth on video.
	for step in 0..<steps {
		let lineX = step < abs(dx) ? (dx > 0 ? -1 : 1) : 0
		let lineY = step < abs(dy) ? (dy > 0 ? -1 : 1) : 0
		try post(
			CGEvent(
				scrollWheelEvent2Source: eventSource,
				units: .line,
				wheelCount: 2,
				wheel1: Int32(lineY),
				wheel2: Int32(lineX),
				wheel3: 0
			)
		)
		Thread.sleep(forTimeInterval: frameIntervalSeconds * 2)
	}
}

// MARK: - Keyboard

// Virtual key codes for the US ANSI layout. Shortcuts are matched by key
// position, so on other layouts a letter shortcut presses the key in the same
// physical place. Typed text is unaffected: it is sent as Unicode.
let keyCodes: [String: CGKeyCode] = [
	"a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05, "z": 0x06,
	"x": 0x07, "c": 0x08, "v": 0x09, "b": 0x0B, "q": 0x0C, "w": 0x0D, "e": 0x0E,
	"r": 0x0F, "y": 0x10, "t": 0x11, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15,
	"6": 0x16, "5": 0x17, "=": 0x18, "9": 0x19, "7": 0x1A, "-": 0x1B, "8": 0x1C,
	"0": 0x1D, "]": 0x1E, "o": 0x1F, "u": 0x20, "[": 0x21, "i": 0x22, "p": 0x23,
	"l": 0x25, "j": 0x26, "'": 0x27, "k": 0x28, ";": 0x29, "\\": 0x2A, ",": 0x2B,
	"/": 0x2C, "n": 0x2D, "m": 0x2E, ".": 0x2F, "`": 0x32,
	"enter": 0x24, "tab": 0x30, "space": 0x31, "backspace": 0x33, "escape": 0x35,
	"forwarddelete": 0x75, "home": 0x73, "end": 0x77, "pageup": 0x74, "pagedown": 0x79,
	"left": 0x7B, "right": 0x7C, "down": 0x7D, "up": 0x7E,
	"f1": 0x7A, "f2": 0x78, "f3": 0x63, "f4": 0x76, "f5": 0x60, "f6": 0x61,
	"f7": 0x62, "f8": 0x64, "f9": 0x65, "f10": 0x6D, "f11": 0x67, "f12": 0x6F,
	"f13": 0x69, "f14": 0x6B, "f15": 0x71, "f16": 0x6A, "f17": 0x40, "f18": 0x4F,
	"f19": 0x50, "f20": 0x5A,
]

// Characters typed with Shift on a US keyboard, mapped to their base key.
let shiftedCharacters: [String: String] = [
	"!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8",
	"(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";",
	"\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
]

let modifierFlags: [String: CGEventFlags] = [
	"cmd": .maskCommand,
	"ctrl": .maskControl,
	"alt": .maskAlternate,
	"shift": .maskShift,
	"fn": .maskSecondaryFn,
]

func pressKey(_ rawKey: String, modifiers: [String]) throws {
	var flags: CGEventFlags = []
	for modifier in modifiers {
		guard let flag = modifierFlags[modifier] else {
			throw DriverError(message: "unknown modifier \(modifier)")
		}
		flags.insert(flag)
	}

	var key = rawKey.lowercased()
	if let base = shiftedCharacters[rawKey] {
		key = base
		flags.insert(.maskShift)
	} else if rawKey.count == 1, rawKey != key {
		// An uppercase letter means Shift plus that letter.
		flags.insert(.maskShift)
	}

	guard let keyCode = keyCodes[key] else {
		throw DriverError(message: "unsupported key \(rawKey)")
	}

	for keyDown in [true, false] {
		let event = CGEvent(keyboardEventSource: eventSource, virtualKey: keyCode, keyDown: keyDown)
		event?.flags = flags
		try post(event)
		sleepMilliseconds(keyDown ? 20 : 0)
	}
}

func typeText(_ text: String, delayMs: Double) throws {
	for character in text {
		if character == "\n" || character == "\r\n" || character == "\r" {
			try pressKey("enter", modifiers: [])
		} else if character == "\t" {
			try pressKey("tab", modifiers: [])
		} else {
			let units = Array(String(character).utf16)
			for keyDown in [true, false] {
				let event = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: keyDown)
				event?.flags = []
				event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
				try post(event)
			}
		}
		sleepMilliseconds(delayMs)
	}
}

// MARK: - Commands

func requireTrusted() throws {
	guard AXIsProcessTrusted() else {
		throw DriverError(
			message: "Recordly needs the Accessibility permission to control the mouse and keyboard"
		)
	}
}

func run(_ command: [String: Any]) throws -> [String: Any] {
	guard let name = command["cmd"] as? String else {
		throw DriverError(message: "cmd must be a string")
	}

	switch name {
	case "ping":
		return ["trusted": AXIsProcessTrusted()]
	case "position":
		let point = currentMouseLocation()
		return ["x": point.x, "y": point.y]
	case "move":
		try requireTrusted()
		let target = CGPoint(x: try number(command, "x"), y: try number(command, "y"))
		try moveMouse(to: target, durationMs: try optionalNumber(command, "durationMs", 0))
	case "click":
		try requireTrusted()
		try click(
			at: CGPoint(x: try number(command, "x"), y: try number(command, "y")),
			button: (command["button"] as? String) ?? "left",
			count: Int(try optionalNumber(command, "count", 1)),
			moveDurationMs: try optionalNumber(command, "moveDurationMs", 0)
		)
	case "type":
		try requireTrusted()
		try typeText(try string(command, "text"), delayMs: try optionalNumber(command, "delayMs", 0))
	case "key":
		try requireTrusted()
		guard let modifiers = (command["modifiers"] ?? []) as? [String] else {
			throw DriverError(message: "modifiers must be a list of strings")
		}
		try pressKey(try string(command, "key"), modifiers: modifiers)
	case "scroll":
		try requireTrusted()
		try scroll(
			dx: Int(try optionalNumber(command, "dx", 0)),
			dy: Int(try optionalNumber(command, "dy", 0))
		)
	default:
		throw DriverError(message: "unknown cmd \(name)")
	}
	return [:]
}

func handle(_ line: String) {
	let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
	guard !trimmed.isEmpty else {
		return
	}

	guard
		let data = trimmed.data(using: .utf8),
		let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
	else {
		writeLine(["id": NSNull(), "ok": false, "error": "command must be a JSON object"])
		return
	}

	let id: Any = command["id"] ?? NSNull()
	do {
		var reply = try run(command)
		reply["id"] = id
		reply["ok"] = true
		writeLine(reply)
	} catch let error as DriverError {
		writeLine(["id": id, "ok": false, "error": error.message])
	} catch {
		writeLine(["id": id, "ok": false, "error": String(describing: error)])
	}
}

writeLine(["ready": true, "trusted": AXIsProcessTrusted()])

while let line = readLine(strippingNewline: true) {
	handle(line)
}
