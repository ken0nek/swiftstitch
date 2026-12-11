/// A stretch of a day, in minutes from midnight.
public struct Slot: Sendable, Equatable {
    public var start: Int32
    public var length: Int32
    public var label: String?
    public var tags: [String]

    public init(start: Int32, length: Int32, label: String?, tags: [String]) {
        self.start = start
        self.length = length
        self.label = label
        self.tags = tags
    }

    var end: Int32 { start + length }
}

public struct Span: Sendable, Equatable {
    public var first: Slot
    public var last: Slot?
    public var count: Int

    public init(first: Slot, last: Slot?, count: Int) {
        self.first = first
        self.last = last
        self.count = count
    }
}

public enum PlanningError: Error, Sendable, Equatable {
    case empty
    case overlap(String)
    case outOfRange(Int)
}

public func overlaps(_ a: Slot, _ b: Slot) -> Bool {
    a.start < b.end && b.start < a.end
}

public func union(_ a: Slot, _ b: Slot) -> Slot {
    let start = min(a.start, b.start)
    return Slot(start: start, length: max(a.end, b.end) - start, label: a.label ?? b.label, tags: a.tags + b.tags)
}

public func totalMinutes(of slots: [Slot]) -> Int {
    slots.reduce(0) { $0 + Int($1.length) }
}

public func longest(in slots: [Slot]) -> Slot? {
    slots.max { $0.length < $1.length }
}

public func labels(of slots: [Slot], separator: String = ", ", untitled: String? = nil, numbered: Bool = false) -> String {
    var parts: [String] = []
    for (index, slot) in slots.enumerated() {
        guard let label = slot.label ?? untitled else { continue }
        parts.append(numbered ? "\(index + 1). \(label)" : label)
    }
    return parts.joined(separator: separator)
}

public func shifted(_ slot: Slot, by minutes: Int32) -> Slot {
    Slot(start: slot.start + minutes, length: slot.length, label: slot.label, tags: slot.tags)
}

public func span(of slots: [Slot]) throws(PlanningError) -> Span {
    guard let first = slots.min(by: { $0.start < $1.start }) else { throw .empty }
    let last = slots.count > 1 ? slots.max { $0.start < $1.start } : nil
    return Span(first: first, last: last, count: slots.count)
}

public func title(of slots: [Slot], at index: Int) throws(PlanningError) -> String {
    guard slots.indices.contains(index) else { throw .outOfRange(index) }
    return slots[index].label ?? "untitled"
}

public func describe(_ slot: Slot?) -> String {
    guard let slot else { return "nothing" }
    return "\(slot.start)+\(slot.length)"
}

public func eachStart(of slots: [Slot], _ visit: (Int32, Bool) -> Void) {
    for slot in slots { visit(slot.start, slot.label != nil) }
}

public func eachLabel(of slots: [Slot], _ visit: (String) -> Void) {
    for slot in slots { visit(slot.label ?? "untitled") }
}

public func repeated(_ times: Int, _ tick: () -> Void) {
    for _ in 0..<times { tick() }
}

public func isFree(_ slots: [Slot], at minute: Int32) async -> Bool {
    !slots.contains { $0.start <= minute && minute < $0.end }
}

public func load(of slots: [Slot], capacity: Double) async -> Double {
    Double(totalMinutes(of: slots)) / capacity
}

public func priorities(of slots: [Slot]) -> [UInt8] {
    slots.map { UInt8(min($0.tags.count, 255)) }
}

public func ratio(_ part: Float, of whole: Float) -> Float {
    part / whole
}
