// Daybreak's activity helper. It tells Daybreak which app is in front and,
// with the Accessibility permission, the title of its focused window.
//
// It prints one JSON object per line on stdout:
//   {"type":"status","accessibility":true}
//   {"type":"app","bundleId":"com.apple.Safari","name":"Safari","pid":123}
//   {"type":"window","bundleId":"com.apple.Safari","name":"Safari","pid":123,"title":"Apple"}
//
// Flags:
//   --titles                 read window titles (needs Accessibility; title is null without it)
//   --prompt-accessibility   show the system permission prompt if not trusted yet
//   --calendar               read today's calendar events instead (see Calendar.swift)
//
// It exits when stdin closes, so it never outlives Daybreak.
//
// Build: scripts/build-activity-helper.sh

import AppKit
import ApplicationServices
import Foundation

let arguments = Set(CommandLine.arguments.dropFirst())
let wantsTitles = arguments.contains("--titles")
let wantsPrompt = arguments.contains("--prompt-accessibility")

/// Chrome and terminals change their title on every keystroke or tick.
let titleDebounce: TimeInterval = 0.4
/// AXIsProcessTrusted is cheap, but there is no notification for it.
let trustCheckInterval: TimeInterval = 10
/// So a hung app can't block the helper.
let messagingTimeout: Float = 1.0

func printLine(_ object: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
  data.append(0x0A)
  // Plain write(2): no buffering to flush, and a closed stdout means Daybreak is gone, so exit.
  data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
    guard let base = bytes.baseAddress else { return }
    var offset = 0
    while offset < bytes.count {
      let written = write(STDOUT_FILENO, base + offset, bytes.count - offset)
      if written < 0 {
        if errno == EINTR { continue }
        exit(0)
      }
      offset += written
    }
  }
}

func copyAttribute(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
  return value
}

final class Tracker {
  private var trusted = false
  private var app: NSRunningApplication?
  private var appElement: AXUIElement?
  private var observer: AXObserver?
  private var window: AXUIElement?
  private var titleTimer: Timer?
  private var lastWindowLine: [String: String]?

  func start() {
    trusted = wantsPrompt
      ? AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
      : AXIsProcessTrusted()
    printLine(["type": "status", "accessibility": trusted])

    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] note in
      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      MainActor.assumeIsolated { self?.appActivated(app) }
    }

    Timer.scheduledTimer(withTimeInterval: trustCheckInterval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.checkTrust() }
    }

    appActivated(NSWorkspace.shared.frontmostApplication)
  }

  private var readsTitles: Bool { wantsTitles && trusted }

  private func checkTrust() {
    let now = AXIsProcessTrusted()
    guard now != trusted else { return }
    trusted = now
    printLine(["type": "status", "accessibility": trusted])
    attach()
    printWindow()
  }

  private func appActivated(_ newApp: NSRunningApplication?) {
    guard let newApp else { return }
    app = newApp
    printLine([
      "type": "app",
      "bundleId": newApp.bundleIdentifier ?? "",
      "name": newApp.localizedName ?? "",
      "pid": Int(newApp.processIdentifier),
    ])
    attach()
    printWindow()
  }

  /// Watches the frontmost app for focused window changes, and its focused window for title changes.
  private func attach() {
    detach()
    guard readsTitles, let app else { return }
    let pid = app.processIdentifier
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, messagingTimeout)
    appElement = element

    var created: AXObserver?
    let callback: AXObserverCallback = { _, _, notification, refcon in
      guard let refcon else { return }
      let tracker = Unmanaged<Tracker>.fromOpaque(refcon).takeUnretainedValue()
      let name = notification as String
      MainActor.assumeIsolated { tracker.axNotification(name) }
    }
    guard AXObserverCreate(pid, callback, &created) == .success, let created else { return }
    observer = created
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .defaultMode)
    let refcon = Unmanaged.passUnretained(self).toOpaque()
    AXObserverAddNotification(created, element, kAXFocusedWindowChangedNotification as CFString, refcon)
    attachWindow()
  }

  private func attachWindow() {
    guard let observer, let appElement else { return }
    if let window {
      AXObserverRemoveNotification(observer, window, kAXTitleChangedNotification as CFString)
      self.window = nil
    }
    guard let value = copyAttribute(appElement, kAXFocusedWindowAttribute),
      CFGetTypeID(value) == AXUIElementGetTypeID()
    else { return }
    let focused = value as! AXUIElement
    window = focused
    let refcon = Unmanaged.passUnretained(self).toOpaque()
    AXObserverAddNotification(observer, focused, kAXTitleChangedNotification as CFString, refcon)
  }

  private func detach() {
    titleTimer?.invalidate()
    titleTimer = nil
    if let observer {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
    }
    observer = nil
    appElement = nil
    window = nil
  }

  private func axNotification(_ name: String) {
    if name == kAXFocusedWindowChangedNotification as String {
      titleTimer?.invalidate()
      titleTimer = nil
      attachWindow()
      printWindow()
    } else if name == kAXTitleChangedNotification as String {
      titleTimer?.invalidate()
      titleTimer = Timer.scheduledTimer(withTimeInterval: titleDebounce, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated { self?.printWindow() }
      }
    }
  }

  private func currentTitle() -> String? {
    guard readsTitles else { return nil }
    if window == nil { attachWindow() }
    guard let window, let title = copyAttribute(window, kAXTitleAttribute) as? String else { return nil }
    return title
  }

  /// Prints the focused window, unless it is the same as the last line.
  private func printWindow() {
    guard let app else { return }
    let bundleId = app.bundleIdentifier ?? ""
    let name = app.localizedName ?? ""
    let title = currentTitle()
    let key = ["bundleId": bundleId, "pid": String(app.processIdentifier), "title": title ?? "\u{0}"]
    guard key != lastWindowLine else { return }
    lastWindowLine = key
    printLine([
      "type": "window",
      "bundleId": bundleId,
      "name": name,
      "pid": Int(app.processIdentifier),
      "title": title ?? NSNull(),
    ])
  }
}

// Reads stdin on its own thread; when Daybreak goes away, stdin closes and so does the helper.
Thread.detachNewThread {
  while true {
    let chunk = FileHandle.standardInput.availableData
    if chunk.isEmpty { exit(0) }
  }
}

signal(SIGPIPE, SIG_IGN)
// Kept at the top level, so they live as long as the run loop.
let readsCalendar = arguments.contains("--calendar")
let tracker: Tracker? = readsCalendar ? nil : Tracker()
let calendarReader: CalendarReader? = readsCalendar ? CalendarReader() : nil
MainActor.assumeIsolated {
  tracker?.start()
  calendarReader?.start()
}
RunLoop.main.run()
