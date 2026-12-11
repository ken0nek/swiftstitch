#include "PlanningCxxSupport.h"
#include "PlanningCxx-Swift.h"

#include <cstdio>
#include <future>
#include <initializer_list>
#include <string>

using PlanningCxx::Slot;
using PlanningCxx::Span;

static std::string number(double value) {
  char text[32];
  std::snprintf(text, sizeof text, "%g", value);
  return text;
}

static std::string quoted(const std::string& text) {
  return "\"" + text + "\"";
}

static std::string boolean(bool value) {
  return value ? "true" : "false";
}

template <typename Element, typename Write>
static std::string array(const swift::Array<Element>& values, Write write) {
  std::string text = "[";
  for (swift::Int index = 0; index < values.getCount(); ++index) {
    if (index > 0) text += ",";
    text += write(values[index]);
  }
  return text + "]";
}

static Slot slot(int32_t start, int32_t length, const char* label, std::initializer_list<const char*> tags) {
  auto held = swift::Array<swift::String>::init();
  for (const char* tag : tags) held.append(swift::String(tag));
  // Inside an optional or an array a string is Swift's own, built from a C string.
  auto named = label ? swift::Optional<swift::String>::some(swift::String(label)) : swift::Optional<swift::String>::none();
  return Slot::init(start, length, named, held);
}

static std::string json(const Slot& slot) {
  auto label = slot.getLabel();
  return "{\"start\":" + std::to_string(slot.getStart()) + ",\"length\":" + std::to_string(slot.getLength()) +
         ",\"label\":" + (label.isSome() ? quoted(std::string(label.get())) : "null") +
         ",\"tags\":" + array(slot.getTags(), [](const swift::String& tag) { return quoted(std::string(tag)); }) + "}";
}

static std::string json(const swift::Optional<Slot>& slot) {
  return slot.isSome() ? json(slot.get()) : "null";
}

static std::string json(const Span& span) {
  return "{\"first\":" + json(span.getFirst()) + ",\"last\":" + json(span.getLast()) + ",\"count\":" + std::to_string(span.getCount()) + "}";
}

int main() {
  Slot standup = slot(540, 60, "standup", {"team", "daily"});
  Slot lunch = slot(720, 45, nullptr, {});
  Slot review = slot(570, 90, "review", {"team"});
  auto slots = swift::Array<Slot>::init();
  for (const Slot& each : {standup, lunch, review}) slots.append(each);
  auto none = swift::Array<Slot>::init();
  auto one = swift::Array<Slot>::init();
  one.append(lunch);

  std::string starts;
  PlanningCxx::eachStart(slots, [&](int32_t start, bool titled) {
    if (!starts.empty()) starts += " ";
    starts += std::to_string(start) + ":" + boolean(titled);
  });
  int ticks = 0;
  PlanningCxx::repeated(3, [&] { ticks += 1; });

  // Swift calls back from one of its own threads once the async core function returns.
  std::promise<bool> free, taken;
  std::promise<double> load;
  PlanningCxx::isFree(slots, 700, [&](bool value) { free.set_value(value); });
  PlanningCxx::isFree(slots, 600, [&](bool value) { taken.set_value(value); });
  PlanningCxx::load(slots, 390, [&](double value) { load.set_value(value); });

  auto failure = [](const auto& result) { return quoted(result.isFailure() ? std::string(result.getFailure()) : "no error"); };

  std::string out = "{";
  out += "\"overlaps\":" + boolean(PlanningCxx::overlaps(standup, review));
  out += ",\"overlapsNot\":" + boolean(PlanningCxx::overlaps(standup, lunch));
  // `union` in Swift: the header the Swift compiler writes gives a C++ keyword an underscore.
  out += ",\"union\":" + json(PlanningCxx::union_(standup, review));
  out += ",\"unionTakesTheSecondLabel\":" + json(PlanningCxx::union_(lunch, review));
  out += ",\"totalMinutes\":" + std::to_string(PlanningCxx::totalMinutes(slots));
  out += ",\"longest\":" + json(PlanningCxx::longest(slots));
  out += ",\"longestOfNone\":" + json(PlanningCxx::longest(none));
  // A default value does not reach C++: the caller passes every argument.
  out += ",\"labels\":" + quoted(PlanningCxx::labels(slots, std::string(", "), swift::Optional<swift::String>::none(), false));
  out += ",\"labelsNumbered\":" +
         quoted(PlanningCxx::labels(slots, std::string(" / "), swift::Optional<swift::String>::some(swift::String("free")), true));
  out += ",\"shifted\":" + json(PlanningCxx::shifted(lunch, 15));
  out += ",\"shiftedBack\":" + json(PlanningCxx::shifted(lunch, -30));
  out += ",\"span\":" + json(PlanningCxx::span(slots).getValue());
  out += ",\"spanOfOne\":" + json(PlanningCxx::span(one).getValue());
  out += ",\"spanOfNone\":" + failure(PlanningCxx::span(none));
  out += ",\"title\":" + quoted(PlanningCxx::title(slots, 2).getValue());
  out += ",\"titleUntitled\":" + quoted(PlanningCxx::title(slots, 1).getValue());
  out += ",\"titleOutOfRange\":" + failure(PlanningCxx::title(slots, 5));
  out += ",\"describe\":" + quoted(PlanningCxx::describe(swift::Optional<Slot>::some(standup)));
  out += ",\"describeNothing\":" + quoted(PlanningCxx::describe(swift::Optional<Slot>::none()));
  out += ",\"eachStart\":" + quoted(starts);
  out += ",\"repeated\":" + std::to_string(ticks);
  out += ",\"isFree\":" + boolean(free.get_future().get());
  out += ",\"isFreeNot\":" + boolean(taken.get_future().get());
  out += ",\"load\":" + number(load.get_future().get());
  out += ",\"priorities\":" + array(PlanningCxx::priorities(slots), [](uint8_t priority) { return std::to_string(priority); });
  out += ",\"ratio\":" + number(PlanningCxx::ratio(1, 4));
  std::printf("%s}\n", out.c_str());
  return 0;
}
