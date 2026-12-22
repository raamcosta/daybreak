// The calendar mode of the helper (--calendar). It reads today's events from
// the accounts in the Calendar app, read only, and prints them as JSON lines:
//   {"type":"calendar-access","access":"granted"}
//   {"type":"agenda","day":"2026-11-27","calendars":3,"events":[...]}
//
// Each event has its time, title, organiser, number of attendees, my answer,
// and the kind of online meeting link it has. Never its notes, body or links.

import EventKit
import Foundation

/// An account sync changes many events at once.
let calendarDebounce: TimeInterval = 2
/// Catches what EventKit doesn't announce: the day changing, or the permission.
let calendarPollInterval: TimeInterval = 5 * 60

/// By raw value, so the macOS 14 cases (3 is full access, 4 write-only) also build for macOS 13.
func accessName(_ status: EKAuthorizationStatus) -> String {
  switch status.rawValue {
  case 0: return "not-determined"
  case 1: return "restricted"
  case 2: return "denied"
  case 3: return "granted"
  case 4: return "write-only"
  default: return "denied"
  }
}

func availabilityName(_ availability: EKEventAvailability) -> String {
  switch availability {
  case .busy: return "busy"
  case .free: return "free"
  case .tentative: return "tentative"
  case .unavailable: return "unavailable"
  default: return "unknown"
  }
}

func responseName(_ status: EKParticipantStatus) -> String {
  switch status {
  case .accepted: return "accepted"
  case .declined: return "declined"
  case .tentative: return "tentative"
  case .pending: return "pending"
  default: return "unknown"
  }
}

/// The kind of online meeting the event has, from its URL, location and notes.
func meetingLink(_ event: EKEvent) -> String? {
  let text = [event.url?.absoluteString, event.location, event.notes]
    .compactMap { $0 }
    .joined(separator: " ")
    .lowercased()
  if text.contains("teams.microsoft.com") || text.contains("teams.live.com") { return "teams" }
  if text.contains("zoom.us/") { return "zoom" }
  if text.contains("meet.google.com") { return "meet" }
  if text.contains("webex.com") { return "webex" }
  return event.url == nil ? nil : "other"
}

func millis(_ date: Date) -> Int {
  Int((date.timeIntervalSince1970 * 1000).rounded())
}

func eventLine(_ event: EKEvent) -> [String: Any] {
  let me = event.attendees?.first(where: { $0.isCurrentUser })
  return [
    // Every occurrence of a repeating event shares the identifier.
    "id": "\(event.calendarItemIdentifier)@\(millis(event.startDate))",
    "title": event.title ?? "",
    "start": millis(event.startDate),
    "end": millis(event.endDate),
    "allDay": event.isAllDay,
    "availability": availabilityName(event.availability),
    "cancelled": event.status == .canceled,
    "myResponse": me.map { responseName($0.participantStatus) } ?? NSNull(),
    "organizer": event.organizer?.name ?? NSNull(),
    "organizedByMe": event.organizer?.isCurrentUser ?? false,
    "attendees": event.attendees?.count ?? 0,
    "meetingLink": meetingLink(event) ?? NSNull(),
  ]
}

final class CalendarReader {
  private var store = EKEventStore()
  private var access: String?
  private var asked = false
  private var debounceTimer: Timer?

  func start() {
    NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: .main) {
      [weak self] _ in
      MainActor.assumeIsolated { self?.changed() }
    }
    Timer.scheduledTimer(withTimeInterval: calendarPollInterval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.refresh() }
    }
    refresh()
  }

  private func changed() {
    debounceTimer?.invalidate()
    debounceTimer = Timer.scheduledTimer(withTimeInterval: calendarDebounce, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.refresh() }
    }
  }

  private func refresh() {
    let now = accessName(EKEventStore.authorizationStatus(for: .event))
    if now != access {
      // A store made before access was given sees no calendars.
      if now == "granted" && access != nil { store = EKEventStore() }
      access = now
      printLine(["type": "calendar-access", "access": now])
    }
    if now == "not-determined" {
      ask()
      return
    }
    guard now == "granted" else { return }
    printAgenda()
  }

  /// Shows the system prompt once per run; macOS itself only shows it while undecided.
  private func ask() {
    guard !asked else { return }
    asked = true
    let done: (Bool, Error?) -> Void = { [weak self] _, _ in
      DispatchQueue.main.async { MainActor.assumeIsolated { self?.refresh() } }
    }
    if #available(macOS 14.0, *) {
      store.requestFullAccessToEvents(completion: done)
    } else {
      store.requestAccess(to: .event, completion: done)
    }
  }

  private func printAgenda() {
    let calendar = Calendar.current
    let start = calendar.startOfDay(for: Date())
    guard let end = calendar.date(byAdding: .day, value: 1, to: start) else { return }
    let calendars = store.calendars(for: .event)
    let predicate = store.predicateForEvents(withStart: start, end: end, calendars: nil)
    let events = store.events(matching: predicate).sorted { $0.startDate < $1.startDate }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.dateFormat = "yyyy-MM-dd"
    printLine([
      "type": "agenda",
      "day": format.string(from: start),
      "calendars": calendars.count,
      "events": events.map(eventLine),
    ])
  }
}
