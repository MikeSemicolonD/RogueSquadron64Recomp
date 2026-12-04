// Force-included into C++ and Objective-C++ sources on macOS. The libc++ in Xcode 13 (the newest on macOS 11 Big Sur) includes fewer standard headers indirectly than later ones, and the pinned libraries rely on those indirect includes.
// <charconv>: toml++ skips it on Apple (TOML_INT_CHARCONV 0), and RecompModTool relied on getting it through toml++.
#pragma once

#ifdef __cplusplus

#include <algorithm>
#include <array>
#include <atomic>
#include <charconv>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <fstream>
#include <functional>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#if __cplusplus >= 202002L
#include <compare>
#endif

#endif
