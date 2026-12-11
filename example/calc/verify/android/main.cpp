#include "CalcCxxSupport.h"
#include "CalcCxx-Swift.h"

#include <cstdio>
#include <future>
#include <string>

int main() {
  std::string greeting = CalcCxx::greet(std::string("android"));
  CalcCxx::Point scaled = CalcCxx::scale(CalcCxx::Point::init(1, 2), 3);

  std::string counted;
  CalcCxx::countUp(3, [&](int64_t value) { counted += std::to_string(value); });

  // Swift calls back from one of its own threads once the async core function returns.
  std::promise<int64_t> doubled;
  CalcCxx::doubled(21, [&](int64_t value) { doubled.set_value(value); });

  CalcCxx::SquareRootResult negative = CalcCxx::squareRoot(-1);
  std::string failure = negative.isNegative() ? "negative(" + std::to_string(static_cast<int>(negative.getNegative())) + ")" : "no error";

  std::printf(
      "{\"add\":\"%lld\",\"greet\":\"%s\",\"scale\":{\"x\":%g,\"y\":%g},\"squareRoot\":%g,"
      "\"squareRootNegative\":\"%s\",\"countUp\":\"%s\",\"double\":\"%lld\"}\n",
      static_cast<long long>(CalcCxx::add(2, 3)), greeting.c_str(), scaled.getX(), scaled.getY(),
      CalcCxx::squareRoot(9).getValue(), failure.c_str(), counted.c_str(),
      static_cast<long long>(doubled.get_future().get()));
  return 0;
}
