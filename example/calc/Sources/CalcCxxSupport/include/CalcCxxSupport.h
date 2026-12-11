#pragma once

#include <cstdint>
#include <functional>

// Swift's C++ header cannot name a Swift closure. It can name a C++ type Swift imports.
using Int64Callback = std::function<void(int64_t)>;
