#include "CalcCxxSupport.h"
#include "CalcCxx-Swift.h"

#include <cstdio>
#include <future>
#include <initializer_list>
#include <string>

static std::string number(double value) {
  char text[32];
  std::snprintf(text, sizeof text, "%g", value);
  return text;
}

static std::string optional(const swift::Optional<swift::Int>& value) {
  return value.isSome() ? std::to_string(value.get()) : "null";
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

static swift::Array<swift::Int> integers(std::initializer_list<swift::Int> values) {
  auto array = swift::Array<swift::Int>::init();
  for (swift::Int value : values) array.append(value);
  return array;
}

int main() {
  std::string greeting = CalcCxx::greet(std::string("android"));
  CalcCxx::Point scaled = CalcCxx::scale(CalcCxx::Point::init(1, 2), 3);

  std::string counted;
  CalcCxx::countUp(3, [&](int64_t value) { counted += std::to_string(value); });

  // Swift calls back from one of its own threads once the async core function returns.
  std::promise<int64_t> doubled;
  // `double` in Swift: the header the Swift compiler writes gives a C++ keyword an underscore.
  CalcCxx::double_(21, [&](int64_t value) { doubled.set_value(value); });

  CalcCxx::SquareRootResult negative = CalcCxx::squareRoot(-1);
  std::string failure = negative.isFailure() ? std::string(negative.getFailure()) : "no error";

  auto rows = swift::Array<swift::Array<swift::Int>>::init();
  rows.append(integers({1, 2}));
  rows.append(integers({3, 4}));
  rows.append(integers({}));
  auto integer = [](swift::Int value) { return std::to_string(value); };

  std::string out = "{";
  out += "\"add\":\"" + std::to_string(CalcCxx::add(2, 3)) + "\"";
  out += ",\"greet\":\"" + greeting + "\"";
  out += ",\"scale\":{\"x\":" + number(scaled.getX()) + ",\"y\":" + number(scaled.getY()) + "}";
  out += ",\"squareRoot\":" + number(CalcCxx::squareRoot(9).getValue());
  out += ",\"squareRootNegative\":\"" + failure + "\"";
  out += ",\"countUp\":\"" + counted + "\"";
  out += ",\"double\":\"" + std::to_string(doubled.get_future().get()) + "\"";
  out += ",\"sum\":" + std::to_string(CalcCxx::sum(integers({1, 2, 3})));
  out += ",\"evens\":" + array(CalcCxx::evens(integers({1, 2, 4})), [](bool even) { return std::string(even ? "true" : "false"); });
  out += ",\"rowSums\":" + array(CalcCxx::rowSums(rows), integer);
  out += ",\"firstIndex\":" + optional(CalcCxx::firstIndex(3, integers({5, 3, 1})));
  out += ",\"firstIndexMissing\":" + optional(CalcCxx::firstIndex(7, integers({5, 3, 1})));
  out += ",\"successor\":" + optional(CalcCxx::successor(swift::Optional<swift::Int>::some(41)));
  out += ",\"successorOfNothing\":" + optional(CalcCxx::successor(swift::Optional<swift::Int>::none()));
  // A default value does not reach C++: the caller passes every argument.
  out += ",\"rounded\":" + number(CalcCxx::rounded(3.14159, 2));
  out += ",\"roundedToThree\":" + number(CalcCxx::rounded(3.14159, 3));
  std::printf("%s}\n", out.c_str());
  return 0;
}
