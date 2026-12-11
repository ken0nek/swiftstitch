import Foundation
import Planning

func json(_ slot: Slot) -> [String: Any] {
    ["start": Int(slot.start), "length": Int(slot.length), "label": slot.label ?? NSNull(), "tags": slot.tags]
}

func json(_ slot: Slot?) -> Any { slot.map { json($0) as Any } ?? NSNull() }

func json(_ span: Span) -> [String: Any] {
    ["first": json(span.first), "last": json(span.last), "count": span.count]
}

let standup = Slot(start: 540, length: 60, label: "standup", tags: ["team", "daily"])
let lunch = Slot(start: 720, length: 45, label: nil, tags: [])
let review = Slot(start: 570, length: 90, label: "review", tags: ["team"])
let slots = [standup, lunch, review]

var out: [String: Any] = [:]
out["overlaps"] = overlaps(standup, review)
out["overlapsNot"] = overlaps(standup, lunch)
out["union"] = json(union(standup, review))
out["unionTakesTheSecondLabel"] = json(union(lunch, review))
out["totalMinutes"] = totalMinutes(of: slots)
out["longest"] = json(longest(in: slots))
out["longestOfNone"] = json(longest(in: []))
out["labels"] = labels(of: slots)
out["labelsNumbered"] = labels(of: slots, separator: " / ", untitled: "free", numbered: true)
out["shifted"] = json(shifted(lunch, by: 15))
out["shiftedBack"] = json(shifted(lunch, by: -30))
do throws(PlanningError) {
    out["span"] = json(try span(of: slots))
    out["spanOfOne"] = json(try span(of: [lunch]))
    out["spanOfNone"] = json(try span(of: []))
} catch {
    out["spanOfNone"] = "PlanningError: \(error)"
}
do throws(PlanningError) {
    out["title"] = try title(of: slots, at: 2)
    out["titleUntitled"] = try title(of: slots, at: 1)
    out["titleOutOfRange"] = try title(of: slots, at: 5)
} catch {
    out["titleOutOfRange"] = "PlanningError: \(error)"
}
out["describe"] = describe(standup)
out["describeNothing"] = describe(nil)
var starts: [String] = []
eachStart(of: slots) { starts.append("\($0):\($1)") }
out["eachStart"] = starts.joined(separator: " ")
var seen: [String] = []
eachLabel(of: slots) { seen.append($0) }
out["eachLabel"] = seen.joined(separator: "|")
var ticks = 0
repeated(3) { ticks += 1 }
out["repeated"] = ticks
out["isFree"] = await isFree(slots, at: 700)
out["isFreeNot"] = await isFree(slots, at: 600)
out["load"] = await load(of: slots, capacity: 390)
out["priorities"] = priorities(of: slots).map(Int.init)
out["ratio"] = Double(ratio(1, of: 4))

let monday = Agenda()
out["agendaTitle"] = monday.title
out["agendaIsEmpty"] = monday.isEmpty
monday.title = "Monday"
do throws(PlanningError) {
    _ = try monday.add(lunch)
    out["agendaAdd"] = try monday.add(standup)
    out["agendaOverlap"] = try monday.add(review)
} catch {
    out["agendaOverlap"] = "PlanningError: \(error)"
}
out["agendaSlots"] = monday.slots.map { json($0) }
out["agendaNext"] = json(monday.next(after: 600))
out["agendaNextNone"] = json(monday.next(after: 800))
var visited: [String] = []
monday.each { visited.append("\($0):\($1)") }
out["agendaEach"] = visited.joined(separator: " ")
out["agendaRetitled"] = monday.title

let tuesday = Agenda()
tuesday.title = "Tuesday"
_ = try tuesday.add(review)
let week = Week(name: "sprint")
out["weekName"] = week.name
out["weekPlanned"] = week.planned
week.put(monday, on: 0)
week.put(tuesday, on: 1)
out["weekPlannedAfter"] = week.planned
out["weekAgenda"] = week.agenda(on: 1)?.title ?? NSNull()
out["weekAgendaMissing"] = week.agenda(on: 3)?.title ?? NSNull()
out["weekAgendas"] = week.agendas().map(\.title)
out["busiest"] = busiest(in: week)?.title ?? NSNull()
let short = Week(name: "short", days: 2)
out["shortWeekPastItsEnd"] = short.agenda(on: 5)?.title ?? NSNull()
out["busiestOfNone"] = busiest(in: short)?.title ?? NSNull()
let budget = Budget(capacity: 390)
out["budgetCapacity"] = budget.capacity
out["budgetSpent"] = await budget.spent(on: slots)

let data = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
