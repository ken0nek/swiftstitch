export async function run(api) {
  const out = {}
  const standup = { start: 540, length: 60, label: 'standup', tags: ['team', 'daily'] }
  const lunch = { start: 720, length: 45, label: null, tags: [] }
  const review = { start: 570, length: 90, label: 'review', tags: ['team'] }
  const slots = [standup, lunch, review]

  out.overlaps = api.overlaps(standup, review)
  out.overlapsNot = api.overlaps(standup, lunch)
  out.union = api.union(standup, review)
  out.unionTakesTheSecondLabel = api.union(lunch, review)
  out.totalMinutes = api.totalMinutes(slots)
  out.longest = api.longest(slots)
  out.longestOfNone = api.longest([])
  out.labels = api.labels(slots)
  out.labelsNumbered = api.labels(slots, ' / ', 'free', true)
  out.shifted = api.shifted(lunch, 15)
  out.shiftedBack = api.shifted(lunch, -30)
  out.span = api.span(slots)
  out.spanOfOne = api.span([lunch])
  out.spanOfNone = describeThrow(() => api.span([]))
  out.title = api.title(slots, 2)
  out.titleUntitled = api.title(slots, 1)
  out.titleOutOfRange = describeThrow(() => api.title(slots, 5))
  out.describe = api.describe(standup)
  out.describeNothing = api.describe(null)
  const starts = []
  api.eachStart(slots, (start, titled) => starts.push(`${start}:${titled}`))
  out.eachStart = starts.join(' ')
  const seen = []
  api.eachLabel(slots, label => seen.push(label))
  out.eachLabel = seen.join('|')
  let ticks = 0
  api.repeated(3, () => {
    ticks += 1
  })
  out.repeated = ticks
  out.isFree = await api.isFree(slots, 700)
  out.isFreeNot = await api.isFree(slots, 600)
  out.load = await api.load(slots, 390)
  out.priorities = api.priorities(slots)
  out.ratio = api.ratio(1, 4)

  const monday = new api.WebAgenda()
  out.agendaTitle = monday.title
  out.agendaIsEmpty = monday.isEmpty
  monday.title = 'Monday'
  monday.add(lunch)
  out.agendaAdd = monday.add(standup)
  out.agendaOverlap = describeThrow(() => monday.add(review))
  out.agendaSlots = monday.slots
  out.agendaNext = monday.next(600)
  out.agendaNextNone = monday.next(800)
  const visited = []
  monday.each((start, titled) => visited.push(`${start}:${titled}`))
  out.agendaEach = visited.join(' ')
  out.agendaRetitled = monday.title

  const tuesday = new api.WebAgenda()
  tuesday.title = 'Tuesday'
  tuesday.add(review)
  const week = new api.WebWeek('sprint')
  out.weekName = week.name
  out.weekPlanned = week.planned
  week.put(monday, 0)
  week.put(tuesday, 1)
  out.weekPlannedAfter = week.planned
  const found = week.agenda(1)
  out.weekAgenda = found.title
  found.release()
  out.weekAgendaMissing = week.agenda(3)
  out.weekAgendas = week.agendas().map(agenda => {
    const title = agenda.title
    agenda.release()
    return title
  })
  const busiest = api.busiest(week)
  out.busiest = busiest.title
  busiest.release()
  const short = new api.WebWeek('short', 2)
  out.shortWeekPastItsEnd = short.agenda(5)
  out.busiestOfNone = api.busiest(short)
  const budget = new api.WebBudget(390)
  out.budgetCapacity = budget.capacity
  out.budgetSpent = await budget.spent(slots)
  for (const held of [monday, tuesday, week, short, budget]) held.release()
  return out
}

function describeThrow(call) {
  try {
    return call()
  } catch (error) {
    return `${error.constructor.name}: ${error.message}`
  }
}
