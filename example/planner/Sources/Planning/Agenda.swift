public final class Agenda {
    public var title: String
    public private(set) var slots: [Slot] = []

    public init() {
        title = "untitled"
    }

    public var isEmpty: Bool { slots.isEmpty }

    public func add(_ slot: Slot) throws(PlanningError) -> Int {
        if let taken = slots.first(where: { overlaps($0, slot) }) {
            throw .overlap(taken.label ?? "untitled")
        }
        slots.append(slot)
        slots.sort { $0.start < $1.start }
        return slots.count
    }

    public func next(after minute: Int32) -> Slot? {
        slots.first { $0.start > minute }
    }

    public func each(_ visit: (Int32, Bool) -> Void) {
        eachStart(of: slots, visit)
    }
}

public final class Week {
    public let name: String
    private var days: [Agenda?]

    public init(name: String, days: Int = 7) {
        self.name = name
        self.days = Array(repeating: nil, count: days)
    }

    public var planned: Int { days.count { $0 != nil } }

    public func put(_ agenda: Agenda, on day: Int) {
        days[day] = agenda
    }

    public func agenda(on day: Int) -> Agenda? {
        days.indices.contains(day) ? days[day] : nil
    }

    public func agendas() -> [Agenda] {
        days.compactMap { $0 }
    }
}

public func busiest(in week: Week) -> Agenda? {
    week.agendas().max { totalMinutes(of: $0.slots) < totalMinutes(of: $1.slots) }
}

/// Immutable, so an instance may be used from any thread.
public final class Budget: Sendable {
    public let capacity: Double

    public init(capacity: Double) {
        self.capacity = capacity
    }

    public func spent(on slots: [Slot]) async -> Double {
        await load(of: slots, capacity: capacity)
    }
}
