import JavaScriptKit
import Planning

@JS public struct WebSlot {
    public var start: Int32
    public var length: Int32
    public var label: String?
    public var tags: [String]

    @JS public init(start: Int32, length: Int32, label: String?, tags: [String]) {
        self.start = start
        self.length = length
        self.label = label
        self.tags = tags
    }
}

@JS public struct WebSpan {
    public var first: WebSlot
    public var last: WebSlot?
    public var count: Int

    @JS public init(first: WebSlot, last: WebSlot?, count: Int) {
        self.first = first
        self.last = last
        self.count = count
    }
}

private func web(_ slot: Slot) -> WebSlot {
    WebSlot(start: slot.start, length: slot.length, label: slot.label, tags: slot.tags)
}

private func core(_ slot: WebSlot) -> Slot {
    Slot(start: slot.start, length: slot.length, label: slot.label, tags: slot.tags)
}

private func failure(_ error: PlanningError) -> JSException {
    switch error {
    case .empty: JSException(message: "no slots")
    case .overlap(let label): JSException(message: "overlaps \(label)")
    case .outOfRange(let index): JSException(message: "no slot \(index)")
    }
}

@JS public func overlaps(_ a: WebSlot, _ b: WebSlot) -> Bool { Planning.overlaps(core(a), core(b)) }

@JS public func union(_ a: WebSlot, _ b: WebSlot) -> WebSlot { web(Planning.union(core(a), core(b))) }

@JS public func totalMinutes(of slots: [WebSlot]) -> Int { Planning.totalMinutes(of: slots.map(core)) }

@JS public func longest(in slots: [WebSlot]) -> WebSlot? { Planning.longest(in: slots.map(core)).map(web) }

@JS public func labels(of slots: [WebSlot], separator: String = ", ", untitled: String? = nil, numbered: Bool = false) -> String {
    Planning.labels(of: slots.map(core), separator: separator, untitled: untitled, numbered: numbered)
}

@JS public func shifted(_ slot: WebSlot, by minutes: Int32) -> WebSlot { web(Planning.shifted(core(slot), by: minutes)) }

@JS public func span(of slots: [WebSlot]) throws(JSException) -> WebSpan {
    do throws(PlanningError) {
        let span = try Planning.span(of: slots.map(core))
        return WebSpan(first: web(span.first), last: span.last.map(web), count: span.count)
    } catch {
        throw failure(error)
    }
}

@JS public func title(of slots: [WebSlot], at index: Int) throws(JSException) -> String {
    do throws(PlanningError) {
        return try Planning.title(of: slots.map(core), at: index)
    } catch {
        throw failure(error)
    }
}

@JS public func describe(_ slot: WebSlot?) -> String { Planning.describe(slot.map(core)) }

@JS public func eachStart(of slots: [WebSlot], _ visit: (Int32, Bool) -> Void) { Planning.eachStart(of: slots.map(core), visit) }

@JS public func eachLabel(of slots: [WebSlot], _ visit: (String) -> Void) { Planning.eachLabel(of: slots.map(core), visit) }

@JS public func repeated(_ times: Int, _ tick: () -> Void) { Planning.repeated(times, tick) }

@JS public func isFree(_ slots: [WebSlot], at minute: Int32) async -> Bool { await Planning.isFree(slots.map(core), at: minute) }

@JS public func load(of slots: [WebSlot], capacity: Double) async -> Double { await Planning.load(of: slots.map(core), capacity: capacity) }

@JS public func priorities(of slots: [WebSlot]) -> [UInt8] { Planning.priorities(of: slots.map(core)) }

@JS public func ratio(_ part: Float, of whole: Float) -> Float { Planning.ratio(part, of: whole) }

@JS public func busiest(in week: WebWeek) -> WebAgenda? { Planning.busiest(in: week.week).map(WebAgenda.init) }

@JS public class WebAgenda {
    let agenda: Agenda

    @JS public init() {
        agenda = Agenda()
    }

    init(_ agenda: Agenda) {
        self.agenda = agenda
    }

    @JS public var title: String {
        get { agenda.title }
        set { agenda.title = newValue }
    }

    @JS public var isEmpty: Bool { agenda.isEmpty }

    @JS public var slots: [WebSlot] { agenda.slots.map(web) }

    @JS public func add(_ slot: WebSlot) throws(JSException) -> Int {
        do throws(PlanningError) {
            return try agenda.add(core(slot))
        } catch {
            throw failure(error)
        }
    }

    @JS public func next(after minute: Int32) -> WebSlot? { agenda.next(after: minute).map(web) }

    @JS public func each(_ visit: (Int32, Bool) -> Void) { agenda.each(visit) }
}

@JS public class WebWeek {
    let week: Week

    @JS public init(name: String, days: Int = 7) {
        week = Week(name: name, days: days)
    }

    @JS public var name: String { week.name }

    @JS public var planned: Int { week.planned }

    @JS public func put(_ agenda: WebAgenda, on day: Int) { week.put(agenda.agenda, on: day) }

    @JS public func agenda(on day: Int) -> WebAgenda? { week.agenda(on: day).map(WebAgenda.init) }

    @JS public func agendas() -> [WebAgenda] { week.agendas().map(WebAgenda.init) }
}

@JS public class WebBudget {
    let budget: Budget

    @JS public init(capacity: Double) {
        budget = Budget(capacity: capacity)
    }

    @JS public var capacity: Double { budget.capacity }

    @JS public func spent(on slots: [WebSlot]) async -> Double { await budget.spent(on: slots.map(core)) }
}
