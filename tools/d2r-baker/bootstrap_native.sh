#!/usr/bin/env bash
#
# bootstrap_native.sh — Build/verify optional native open-source helpers for D2R asset baking.
#
# Upstream open-source libraries (fetched & compiled locally into <repo>/.tmp/d2r-native/):
#   1. CascLib       (https://github.com/ladislav-zezula/CascLib.git) -> bin/casc_extract
#   2. bcdec         (https://github.com/iOrange/bcdec.git)            -> bin/bcdec_cli
#   3. opengr2       (https://github.com/arves100/opengr2.git)         -> bin/gr2_dump
#   4. meshoptimizer (https://github.com/zeux/meshoptimizer.git)       -> bin/meshopt_cli
#   5. bitknit2_dec  (clean-room C++17 BitKnit2 rANS decompressor)     -> bin/bitknit2_dec
#
# Usage:
#   bash tools/d2r-baker/bootstrap_native.sh --check   # Report toolchain & helper binary status
#   bash tools/d2r-baker/bootstrap_native.sh           # Fetch & build native helpers locally
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
NATIVE_ROOT="${D2R_NATIVE_DIR:-${REPO_ROOT}/.tmp/d2r-native}"
BIN_DIR="${NATIVE_ROOT}/bin"
SRC_DIR="${NATIVE_ROOT}/src"
BUILD_DIR="${NATIVE_ROOT}/build"

CASCLIB_URL="https://github.com/ladislav-zezula/CascLib.git"
BCDEC_HEADER_URL="https://raw.githubusercontent.com/iOrange/bcdec/master/bcdec.h"
BCDEC_REPO_URL="https://github.com/iOrange/bcdec.git"
OPENGR2_URL="https://github.com/arves100/opengr2.git"
MESHOPT_URL="https://github.com/zeux/meshoptimizer.git"

HELPERS=("casc_extract" "bcdec_cli" "bitknit2_dec" "meshopt_cli" "gr2_dump")
TOOLS=("g++" "cmake" "git" "curl")

usage() {
  cat <<'EOF'
Usage: bootstrap_native.sh [--check | --help]

Options:
  --check   Report installed/missing build tools and native helper binaries without
            performing network requests or modifying files.
  --help    Show this help message.
EOF
}

check_status() {
  echo "D2R native helper directory: ${NATIVE_ROOT}"
  echo "Toolchain:"
  for tool in "${TOOLS[@]}"; do
    if command -v "${tool}" >/dev/null 2>&1; then
      echo "  [OK]      ${tool} ($(command -v "${tool}"))"
    else
      echo "  [MISSING] ${tool}"
    fi
  done

  echo "Upstream libraries:"
  echo "  - CascLib:       ${CASCLIB_URL}"
  echo "  - bcdec:         ${BCDEC_REPO_URL}"
  echo "  - opengr2:       ${OPENGR2_URL}"
  echo "  - meshoptimizer: ${MESHOPT_URL}"

  echo "Native helpers (${BIN_DIR}):"
  for bin_name in "${HELPERS[@]}"; do
    local bin_path="${BIN_DIR}/${bin_name}"
    if [[ -x "${bin_path}" ]]; then
      echo "  [INSTALLED] ${bin_name} (${bin_path})"
    else
      echo "  [MISSING]   ${bin_name} (${bin_path})"
    fi
  done
}

require_toolchain() {
  local missing=0
  for tool in "${TOOLS[@]}"; do
    if ! command -v "${tool}" >/dev/null 2>&1; then
      echo "ERROR: required build tool not found in PATH: ${tool}" >&2
      missing=1
    fi
  done
  if [[ "${missing}" -ne 0 ]]; then
    echo "Install missing build tools (g++, cmake, git, curl) and re-run." >&2
    exit 1
  fi
}

fetch_repo() {
  local url="$1"
  local dest="$2"
  if [[ -d "${dest}/.git" ]]; then
    git -C "${dest}" pull --ff-only --quiet || true
  else
    git clone --depth 1 "${url}" "${dest}"
  fi
}

cpu_jobs() {
  if command -v nproc >/dev/null 2>&1; then
    nproc
  elif command -v sysctl >/dev/null 2>&1; then
    sysctl -n hw.ncpu
  else
    echo 4
  fi
}

build_casc_extract() {
  echo "==> Building casc_extract from ${CASCLIB_URL}"
  local repo="${SRC_DIR}/CascLib"
  local bdir="${BUILD_DIR}/CascLib"
  fetch_repo "${CASCLIB_URL}" "${repo}"
  cmake -S "${repo}" -B "${bdir}" -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
    -DCMAKE_BUILD_TYPE=Release -DCASC_BUILD_STATIC_LIB=ON -DCASC_BUILD_SHARED_LIB=OFF
  cmake --build "${bdir}" --parallel "$(cpu_jobs)"

  cat > "${SRC_DIR}/casc_extract_main.cpp" <<'CPP'
#include <CascLib.h>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace fs = std::filesystem;

static std::string normalize_casc_name(const char* name) {
  std::string out(name ? name : "");
  for (char& ch : out) {
    if (ch == '\\') ch = '/';
    else if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
  }
  return out;
}

static std::string strip_tvfs_prefix(const std::string& norm) {
  if (norm.rfind("data:", 0) == 0) {
    return norm.substr(5);
  }
  return norm;
}

static bool open_casc_file(HANDLE storage, const std::string& rel_path, HANDLE* out_file) {
  std::vector<std::string> candidates;
  candidates.push_back(rel_path);
  if (rel_path.rfind("data:", 0) != 0) {
    candidates.push_back("data:" + rel_path);
  } else {
    candidates.push_back(rel_path.substr(5));
  }
  for (const std::string& cand : candidates) {
    std::string win_path = cand;
    for (char& ch : win_path) {
      if (ch == '/') ch = '\\';
    }
    if (CascOpenFile(storage, cand.c_str(), 0, CASC_OPEN_BY_NAME, out_file)) return true;
    if (CascOpenFile(storage, win_path.c_str(), 0, CASC_OPEN_BY_NAME, out_file)) return true;
  }
  return false;
}

static bool extract_one(HANDLE storage, const std::string& rel_path, const fs::path& out_path) {
  HANDLE file = nullptr;
  if (!open_casc_file(storage, rel_path, &file)) {
    std::fprintf(stderr, "CascOpenFile failed for %s (err=%u)\n", rel_path.c_str(), GetCascError());
    return false;
  }
  if (out_path.has_parent_path()) {
    fs::create_directories(out_path.parent_path());
  }
  std::ofstream ofs(out_path, std::ios::binary);
  if (!ofs) {
    CascCloseFile(file);
    std::fprintf(stderr, "Failed to open output file: %s\n", out_path.string().c_str());
    return false;
  }
  char buf[65536];
  DWORD read_bytes = 0;
  while (CascReadFile(file, buf, sizeof(buf), &read_bytes) && read_bytes > 0) {
    ofs.write(buf, static_cast<std::streamsize>(read_bytes));
  }
  CascCloseFile(file);
  return ofs.good();
}

int main(int argc, char** argv) {
  if (argc < 3) {
    std::fprintf(stderr,
      "Usage:\n"
      "  casc_extract --list <storage_dir> [prefix]\n"
      "  casc_extract --extract <storage_dir> <rel_path> <out_file>\n"
      "  casc_extract --extract-prefix <storage_dir> <prefix> <out_dir>\n"
      "  casc_extract --extract-batch <storage_dir> <out_dir>\n");
    return 2;
  }
  const std::string cmd = argv[1];
  const char* storage_dir = argv[2];
  HANDLE storage = nullptr;
  if (!CascOpenStorage(storage_dir, 0, &storage)) {
    std::fprintf(stderr, "CascOpenStorage failed for %s (err=%u)\n", storage_dir, GetCascError());
    return 1;
  }
  int rc = 0;
  if (cmd == "--list") {
    const std::string prefix = strip_tvfs_prefix(normalize_casc_name(argc >= 4 ? argv[3] : ""));
    CASC_FIND_DATA fd{};
    HANDLE find = CascFindFirstFile(storage, "*", &fd, nullptr);
    if (find && find != INVALID_HANDLE_VALUE) {
      do {
        std::string norm = strip_tvfs_prefix(normalize_casc_name(fd.szFileName));
        if (norm.empty()) continue;
        if (prefix.empty() || norm.rfind(prefix, 0) == 0) {
          std::printf("%s\n", norm.c_str());
        }
      } while (CascFindNextFile(find, &fd));
      CascFindClose(find);
    }
  } else if (cmd == "--extract" && argc >= 5) {
    if (!extract_one(storage, argv[3], fs::path(argv[4]))) {
      rc = 1;
    }
  } else if (cmd == "--extract-prefix" && argc >= 5) {
    const std::string prefix = strip_tvfs_prefix(normalize_casc_name(argv[3]));
    const fs::path out_dir(argv[4]);
    CASC_FIND_DATA fd{};
    HANDLE find = CascFindFirstFile(storage, "*", &fd, nullptr);
    size_t ok_count = 0;
    size_t fail_count = 0;
    if (find && find != INVALID_HANDLE_VALUE) {
      do {
        std::string norm = strip_tvfs_prefix(normalize_casc_name(fd.szFileName));
        if (norm.empty()) continue;
        if (norm.rfind(prefix, 0) == 0) {
          fs::path dest = out_dir / norm;
          if (fs::exists(dest)) {
            ++ok_count;
            continue;
          }
          if (extract_one(storage, fd.szFileName, dest)) {
            ++ok_count;
          } else {
            ++fail_count;
          }
        }
      } while (CascFindNextFile(find, &fd));
      CascFindClose(find);
    }
    std::printf("extracted=%zu failed=%zu\n", ok_count, fail_count);
    if (fail_count > 0 && ok_count == 0) rc = 1;
  } else if (cmd == "--extract-batch" && argc >= 4) {
    const fs::path out_dir(argv[3]);
    std::string line;
    size_t ok_count = 0;
    size_t fail_count = 0;
    while (std::getline(std::cin, line)) {
      while (!line.empty() && (line.back() == '\r' || line.back() == '\n')) line.pop_back();
      if (line.empty()) continue;
      std::string norm = strip_tvfs_prefix(normalize_casc_name(line.c_str()));
      fs::path dest = out_dir / norm;
      if (fs::exists(dest)) {
        ++ok_count;
        continue;
      }
      if (extract_one(storage, line, dest)) {
        ++ok_count;
      } else {
        ++fail_count;
      }
    }
    std::printf("extracted=%zu failed=%zu\n", ok_count, fail_count);
    if (fail_count > 0) rc = 1;
  } else {
    std::fprintf(stderr, "Invalid arguments.\n");
    rc = 2;
  }
  CascCloseStorage(storage);
  return rc;
}
CPP

  local lib_path
  lib_path="$(find "${bdir}" -name 'libcasc*.a' | head -n 1)"
  g++ -O2 -std=c++17 "${SRC_DIR}/casc_extract_main.cpp" \
    -I"${repo}/src" "${lib_path}" -lz -pthread \
    -o "${BIN_DIR}/casc_extract"
}

build_bcdec_cli() {
  echo "==> Building bcdec_cli from ${BCDEC_HEADER_URL}"
  local hdr_dir="${SRC_DIR}/bcdec"
  mkdir -p "${hdr_dir}"
  curl -fsSL "${BCDEC_HEADER_URL}" -o "${hdr_dir}/bcdec.h"

  cat > "${SRC_DIR}/bcdec_cli_main.cpp" <<'CPP'
#define BCDEC_IMPLEMENTATION
#include "bcdec.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

static void write_rgba_block(std::vector<uint8_t>& dst, int width, int height, int bx, int by, const uint8_t block[64]) {
  for (int y = 0; y < 4; ++y) {
    int py = by * 4 + y;
    if (py >= height) continue;
    for (int x = 0; x < 4; ++x) {
      int px = bx * 4 + x;
      if (px >= width) continue;
      size_t dst_off = (static_cast<size_t>(py) * width + px) * 4;
      size_t src_off = (static_cast<size_t>(y) * 4 + x) * 4;
      dst[dst_off + 0] = block[src_off + 0];
      dst[dst_off + 1] = block[src_off + 1];
      dst[dst_off + 2] = block[src_off + 2];
      dst[dst_off + 3] = block[src_off + 3];
    }
  }
}

int main(int argc, char** argv) {
  if (argc != 6) {
    std::fprintf(stderr, "Usage: bcdec_cli <bc1|bc2|bc3|bc4|bc4s|bc5|bc5s|bc7> <width> <height> <in_raw> <out_rgba>\n");
    return 2;
  }
  const std::string fmt = argv[1];
  const int width = std::atoi(argv[2]);
  const int height = std::atoi(argv[3]);
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
    std::fprintf(stderr, "Invalid dimensions: %dx%d\n", width, height);
    return 2;
  }
  const int bw = (width + 3) / 4;
  const int bh = (height + 3) / 4;
  size_t block_bytes = 16;
  if (fmt == "bc1") block_bytes = BCDEC_BC1_BLOCK_SIZE;
  else if (fmt == "bc2") block_bytes = BCDEC_BC2_BLOCK_SIZE;
  else if (fmt == "bc3") block_bytes = BCDEC_BC3_BLOCK_SIZE;
  else if (fmt == "bc4" || fmt == "bc4s") block_bytes = BCDEC_BC4_BLOCK_SIZE;
  else if (fmt == "bc5" || fmt == "bc5s") block_bytes = BCDEC_BC5_BLOCK_SIZE;
  else if (fmt == "bc7") block_bytes = BCDEC_BC7_BLOCK_SIZE;
  else {
    std::fprintf(stderr, "Unsupported format: %s\n", fmt.c_str());
    return 2;
  }
  const size_t expected = static_cast<size_t>(bw) * bh * block_bytes;

  std::ifstream ifs(argv[4], std::ios::binary);
  std::vector<uint8_t> src((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
  if (src.size() < expected) {
    std::fprintf(stderr, "Input too small (%zu < %zu)\n", src.size(), expected);
    return 1;
  }

  std::vector<uint8_t> rgba(static_cast<size_t>(width) * height * 4, 0);
  uint8_t block[64];
  for (int by = 0; by < bh; ++by) {
    for (int bx = 0; bx < bw; ++bx) {
      const uint8_t* ptr = src.data() + (static_cast<size_t>(by) * bw + bx) * block_bytes;
      if (fmt == "bc1") {
        bcdec_bc1(ptr, block, 16);
      } else if (fmt == "bc2") {
        bcdec_bc2(ptr, block, 16);
      } else if (fmt == "bc3") {
        bcdec_bc3(ptr, block, 16);
      } else if (fmt == "bc4" || fmt == "bc4s") {
        uint8_t rbuf[16];
        bcdec_bc4(ptr, rbuf, 4, fmt == "bc4s" ? 1 : 0);
        for (int i = 0; i < 16; ++i) {
          uint8_t v = fmt == "bc4s"
              ? static_cast<uint8_t>(std::clamp(static_cast<int>(static_cast<int8_t>(rbuf[i])) + 128, 0, 255))
              : rbuf[i];
          block[i * 4 + 0] = v;
          block[i * 4 + 1] = v;
          block[i * 4 + 2] = v;
          block[i * 4 + 3] = 255;
        }
      } else if (fmt == "bc5" || fmt == "bc5s") {
        uint8_t rgbuf[32];
        bcdec_bc5(ptr, rgbuf, 8, fmt == "bc5s" ? 1 : 0);
        for (int i = 0; i < 16; ++i) {
          uint8_t r = fmt == "bc5s"
              ? static_cast<uint8_t>(std::clamp(static_cast<int>(static_cast<int8_t>(rgbuf[i * 2 + 0])) + 128, 0, 255))
              : rgbuf[i * 2 + 0];
          uint8_t g = fmt == "bc5s"
              ? static_cast<uint8_t>(std::clamp(static_cast<int>(static_cast<int8_t>(rgbuf[i * 2 + 1])) + 128, 0, 255))
              : rgbuf[i * 2 + 1];
          block[i * 4 + 0] = r;
          block[i * 4 + 1] = g;
          block[i * 4 + 2] = 0;
          block[i * 4 + 3] = 255;
        }
      } else if (fmt == "bc7") {
        bcdec_bc7(ptr, block, 16);
      }
      write_rgba_block(rgba, width, height, bx, by, block);
    }
  }

  std::ofstream ofs(argv[5], std::ios::binary);
  ofs.write(reinterpret_cast<const char*>(rgba.data()), static_cast<std::streamsize>(rgba.size()));
  return ofs.good() ? 0 : 1;
}
CPP

  g++ -O2 -std=c++17 -DBCDEC_BC4BC5_PRECISE -I"${hdr_dir}" \
    "${SRC_DIR}/bcdec_cli_main.cpp" -o "${BIN_DIR}/bcdec_cli"
}

build_bitknit2_dec() {
  echo "==> Building bitknit2_dec (clean-room BitKnit2 decompressor)"
  local bk_dir="${SRC_DIR}/bitknit"
  mkdir -p "${bk_dir}"

  cat > "${bk_dir}/bitknit2_dec.cpp" <<'CPP'
// Clean-room C++17 BitKnit2 decompressor (algorithm per MIT-licensed pybg3 / Knit).
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <utility>
#include <vector>

struct FrequencyTable {
  int freq_bits;
  int vocab_size;
  int lookup_shift;
  int lookup_bits;
  std::vector<uint16_t> sums;
  std::vector<uint16_t> lookup;

  FrequencyTable(int fb, int vs, int lb)
      : freq_bits(fb), vocab_size(vs), lookup_shift(fb - lb), lookup_bits(lb),
        sums(vs + 1, 0), lookup(1u << lb, 0) {}

  inline uint32_t find_symbol(int code) const {
    uint32_t sym = lookup[code >> lookup_shift];
    while (code >= sums[sym + 1]) ++sym;
    return sym;
  }

  void finish_update() {
    int code = 0;
    int sym = 0;
    int next = sums[1];
    const int limit = 1 << freq_bits;
    const int step = 1 << lookup_shift;
    while (code < limit) {
      if (code < next) {
        lookup[code >> lookup_shift] = static_cast<uint16_t>(sym);
        code += step;
      } else {
        ++sym;
        next = sums[sym + 1];
      }
    }
  }
};

struct DeferredAdaptiveModel {
  int adapt_interval;
  uint16_t total_sum;
  uint16_t freq_incr;
  uint16_t last_freq_incr;
  FrequencyTable cdf;
  std::vector<uint16_t> acc;
  int counter = 0;

  DeferredAdaptiveModel(int interval, int vocab, int min_prob, int fb, int lb)
      : adapt_interval(interval),
        total_sum(static_cast<uint16_t>(1u << fb)),
        freq_incr(static_cast<uint16_t>((total_sum - vocab) / interval)),
        last_freq_incr(static_cast<uint16_t>(1 + total_sum - vocab - freq_incr * interval)),
        cdf(fb, vocab, lb),
        acc(vocab, 1) {
    int eq = vocab - min_prob;
    for (int i = 0; i < eq; ++i) {
      cdf.sums[i] = static_cast<uint16_t>((total_sum - min_prob) * i / eq);
    }
    for (int i = eq; i <= vocab; ++i) {
      cdf.sums[i] = static_cast<uint16_t>(total_sum - vocab + i);
    }
    cdf.finish_update();
  }

  inline void observe(uint16_t sym) {
    acc[sym] = static_cast<uint16_t>(acc[sym] + freq_incr);
    counter = (counter + 1) % adapt_interval;
    if (counter == 0) {
      acc[sym] = static_cast<uint16_t>(acc[sym] + last_freq_incr);
      uint32_t sum = 0;
      for (int i = 1; i <= cdf.vocab_size; ++i) {
        sum += acc[i - 1];
        cdf.sums[i] = static_cast<uint16_t>(
            cdf.sums[i] + static_cast<int32_t>((static_cast<uint32_t>(sum) - static_cast<uint32_t>(cdf.sums[i])) >> 1));
        acc[i - 1] = 1;
      }
      cdf.finish_update();
    }
  }
};

struct BoundedStack {
  const uint16_t* data;
  size_t len;
  size_t idx = 0;

  inline bool eof() const { return idx >= len; }
  inline uint16_t peek() const { return idx < len ? data[idx] : 0; }
  inline uint16_t pop() {
    if (idx >= len) {
      std::fprintf(stderr, "BitKnit2 stack underflow at idx=%zu/%zu\n", idx, len);
      std::exit(1);
    }
    return data[idx++];
  }
};

struct RansState {
  uint32_t bits = 0x10000u;

  inline void maybe_refill(BoundedStack& s) {
    if (bits < 0x10000u) {
      bits = (bits << 16) | s.pop();
    }
  }
  inline uint32_t pop_bits(BoundedStack& s, int nbits) {
    uint32_t sym = bits & ((1u << nbits) - 1u);
    bits >>= nbits;
    maybe_refill(s);
    return sym;
  }
  inline uint32_t pop_cdf(BoundedStack& s, const FrequencyTable& cdf) {
    uint32_t mask = (1u << cdf.freq_bits) - 1u;
    uint32_t code = bits & mask;
    uint32_t sym = cdf.find_symbol(static_cast<int>(code));
    uint32_t freq = static_cast<uint32_t>(cdf.sums[sym + 1] - cdf.sums[sym]);
    bits = (bits >> cdf.freq_bits) * freq + code - cdf.sums[sym];
    maybe_refill(s);
    return sym;
  }
};

struct LruCache {
  uint32_t entries[8] = {1, 1, 1, 1, 1, 1, 1, 1};
  uint32_t order = 0x76543210u;

  inline void insert(uint32_t val) {
    entries[order >> 28] = entries[(order >> 24) & 15u];
    entries[(order >> 24) & 15u] = val;
  }
  inline uint32_t hit(int idx) {
    uint32_t slot = (order >> (idx * 4)) & 15u;
    uint32_t rot_mask = (16u << (idx * 4)) - 1u;
    uint32_t rotated = ((order << 4) | slot) & rot_mask;
    order = (order & ~rot_mask) | rotated;
    return entries[slot];
  }
};

static inline uint32_t pop_bits_pair(BoundedStack& src, int nbits, RansState& s1, RansState& s2) {
  uint32_t r = s1.pop_bits(src, nbits);
  std::swap(s1, s2);
  return r;
}

static inline uint32_t pop_model_pair(BoundedStack& src, DeferredAdaptiveModel& m, RansState& s1, RansState& s2) {
  uint32_t r = s1.pop_cdf(src, m.cdf);
  m.observe(static_cast<uint16_t>(r));
  std::swap(s1, s2);
  return r;
}

static bool bitknit2_decompress(const uint8_t* comp, size_t comp_len, uint8_t* dst, size_t dst_len) {
  if (comp_len < 2) return false;
  BoundedStack src{reinterpret_cast<const uint16_t*>(comp), comp_len / 2, 0};
  uint16_t magic = src.pop();
  if (magic != 0x75B1u) {
    std::fprintf(stderr, "Bad BitKnit2 magic: 0x%04x (expected 0x75B1)\n", magic);
    return false;
  }

  std::vector<DeferredAdaptiveModel> cmd_models;
  std::vector<DeferredAdaptiveModel> ref_models;
  cmd_models.reserve(4);
  ref_models.reserve(4);
  for (int i = 0; i < 4; ++i) {
    cmd_models.emplace_back(1024, 300, 36, 15, 10);
    ref_models.emplace_back(1024, 40, 0, 15, 10);
  }
  DeferredAdaptiveModel copy_off_model(1024, 21, 0, 15, 10);
  LruCache lru;
  int64_t delta_offset = 1;
  size_t offset = 0;

  while (offset < dst_len) {
    if (src.eof()) {
      std::fprintf(stderr, "Unexpected EOF at %zu/%zu\n", offset, dst_len);
      return false;
    }
    size_t boundary = std::min(dst_len, (offset & ~static_cast<size_t>(0xFFFFu)) + 0x10000u);
    if (src.peek() == 0) {
      src.pop();
      size_t copy_len = std::min((src.len - src.idx) * 2, boundary - offset);
      std::memcpy(dst + offset, reinterpret_cast<const uint8_t*>(src.data + src.idx), copy_len);
      offset += copy_len;
      src.idx += (copy_len + 1) / 2;
      continue;
    }

    RansState s1, s2;
    uint32_t init0 = src.pop();
    uint32_t init1 = src.pop();
    RansState merged;
    merged.bits = (init0 << 16) | init1;
    int split = static_cast<int>(merged.pop_bits(src, 4));
    s1.bits = merged.bits >> split;
    s1.maybe_refill(src);
    s2.bits = (merged.bits << 16) | src.pop();
    s2.bits &= (1u << (16 + split)) - 1u;
    s2.bits |= 1u << (16 + split);

    if (offset == 0) {
      dst[offset++] = static_cast<uint8_t>(pop_bits_pair(src, 8, s1, s2));
    }
    while (offset < boundary) {
      size_t mi = offset & 3u;
      uint32_t cmd = pop_model_pair(src, cmd_models[mi], s1, s2);
      if (cmd >= 256u) {
        uint32_t copy_len;
        if (cmd < 288u) {
          copy_len = cmd - 254u;
        } else {
          int cll = static_cast<int>(cmd - 287u);
          uint32_t clb = pop_bits_pair(src, cll, s1, s2);
          copy_len = (1u << cll) + clb + 32u;
        }
        uint32_t copy_off;
        uint32_t cref = pop_model_pair(src, ref_models[mi], s1, s2);
        if (cref < 8u) {
          copy_off = lru.hit(static_cast<int>(cref));
        } else {
          uint32_t col = pop_model_pair(src, copy_off_model, s1, s2);
          uint32_t cob = pop_bits_pair(src, static_cast<int>(col % 16u), s1, s2);
          if (col >= 16u) {
            cob = (cob << 16) | src.pop();
          }
          copy_off = (32u << col) + (cob << 5) - 32u + (cref - 7u);
          lru.insert(copy_off);
        }
        delta_offset = static_cast<int64_t>(copy_off);
        if (copy_off == 0 || copy_off > offset || offset + copy_len > dst_len) {
          std::fprintf(stderr, "Invalid copy at off=%zu copy_off=%u copy_len=%u dst_len=%zu\n",
                       offset, copy_off, copy_len, dst_len);
          return false;
        }
        for (uint32_t i = 0; i < copy_len; ++i) {
          dst[offset] = dst[offset - copy_off];
          ++offset;
        }
      } else {
        dst[offset] = static_cast<uint8_t>((cmd + dst[offset - delta_offset]) & 0xFFu);
        ++offset;
      }
    }
    if (s1.bits != 0x10000u && s2.bits != 0x10000u) {
      std::fprintf(stderr, "RANS end mismatch at off=%zu: s1=0x%x s2=0x%x\n", offset, s1.bits, s2.bits);
      return false;
    }
  }
  return true;
}

int main(int argc, char** argv) {
  if (argc != 4) {
    std::fprintf(stderr, "Usage: bitknit2_dec <in_compressed> <expanded_size> <out_raw>\n");
    return 2;
  }
  std::ifstream ifs(argv[1], std::ios::binary);
  std::vector<uint8_t> comp((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
  size_t exp_size = static_cast<size_t>(std::strtoull(argv[2], nullptr, 10));
  if (comp.size() % 2 != 0) comp.push_back(0);
  std::vector<uint8_t> dst(exp_size, 0);
  if (!bitknit2_decompress(comp.data(), comp.size(), dst.data(), dst.size())) {
    return 1;
  }
  std::ofstream ofs(argv[3], std::ios::binary);
  ofs.write(reinterpret_cast<const char*>(dst.data()), static_cast<std::streamsize>(dst.size()));
  return ofs.good() ? 0 : 1;
}
CPP

  g++ -O3 -std=c++17 "${bk_dir}/bitknit2_dec.cpp" -o "${BIN_DIR}/bitknit2_dec"
}

build_meshopt_cli() {
  echo "==> Building meshopt_cli from ${MESHOPT_URL}"
  local repo="${SRC_DIR}/meshoptimizer"
  local bdir="${BUILD_DIR}/meshoptimizer"
  fetch_repo "${MESHOPT_URL}" "${repo}"
  cmake -S "${repo}" -B "${bdir}" -DCMAKE_BUILD_TYPE=Release -DMESHOPT_BUILD_DEMO=OFF
  cmake --build "${bdir}" --parallel "$(cpu_jobs)"

  cat > "${SRC_DIR}/meshopt_cli_main.cpp" <<'CPP'
#include <meshoptimizer.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

int main(int argc, char** argv) {
  if (argc < 2) {
    std::printf("meshoptimizer version %d\n", MESHOPTIMIZER_VERSION);
    return 0;
  }
  const std::string mode = argv[1];
  if (mode == "--simplify-bin" && argc >= 6) {
    std::ifstream pf(argv[2], std::ios::binary);
    std::ifstream idx_f(argv[3], std::ios::binary);
    if (!pf || !idx_f) {
      std::fprintf(stderr, "Failed to open input binary files\n");
      return 1;
    }
    pf.seekg(0, std::ios::end);
    size_t p_bytes = static_cast<size_t>(pf.tellg());
    pf.seekg(0, std::ios::beg);
    idx_f.seekg(0, std::ios::end);
    size_t i_bytes = static_cast<size_t>(idx_f.tellg());
    idx_f.seekg(0, std::ios::beg);

    if (p_bytes == 0 || p_bytes % 12 != 0 || i_bytes == 0 || i_bytes % 12 != 0) {
      std::fprintf(stderr, "Invalid binary sizes: pos=%zu idx=%zu\n", p_bytes, i_bytes);
      return 2;
    }
    const size_t vertex_count = p_bytes / 12;
    const size_t index_count = i_bytes / 4;
    const size_t target_indices = static_cast<size_t>(std::strtoull(argv[5], nullptr, 10));
    const float target_error = (argc >= 7) ? std::strtof(argv[6], nullptr) : 0.05f;

    std::vector<float> positions(vertex_count * 3);
    std::vector<unsigned int> indices(index_count);
    pf.read(reinterpret_cast<char*>(positions.data()), static_cast<std::streamsize>(p_bytes));
    idx_f.read(reinterpret_cast<char*>(indices.data()), static_cast<std::streamsize>(i_bytes));

    std::vector<unsigned int> dst(index_count);
    float result_error = 0.0f;
    size_t out_count = meshopt_simplify(
        dst.data(), indices.data(), index_count,
        positions.data(), vertex_count, sizeof(float) * 3,
        target_indices, target_error, 0, &result_error);
    if (out_count > target_indices) {
      out_count = meshopt_simplify(
          dst.data(), indices.data(), index_count,
          positions.data(), vertex_count, sizeof(float) * 3,
          target_indices, 1.0f, meshopt_SimplifyPermissive, &result_error);
    }
    if (out_count > target_indices) {
      out_count = meshopt_simplifySloppy(
          dst.data(), indices.data(), index_count,
          positions.data(), vertex_count, sizeof(float) * 3,
          nullptr, target_indices, 1.0f, &result_error);
    }
    if (out_count == 0) {
      std::fprintf(stderr, "meshopt_simplify produced 0 indices\n");
      return 1;
    }
    dst.resize(out_count);
    std::ofstream of(argv[4], std::ios::binary);
    of.write(reinterpret_cast<const char*>(dst.data()), static_cast<std::streamsize>(dst.size() * 4));
    return of.good() ? 0 : 1;
  }
  std::fprintf(stderr, "Unsupported mode: %s\n", mode.c_str());
  return 2;
}
CPP

  local lib_path
  lib_path="$(find "${bdir}" -name 'libmeshoptimizer.a' | head -n 1)"
  g++ -O2 -std=c++17 -I"${repo}/src" "${SRC_DIR}/meshopt_cli_main.cpp" "${lib_path}" -o "${BIN_DIR}/meshopt_cli"
}

main() {
  case "${1:-}" in
    --check)
      check_status
      exit 0
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    "")
      require_toolchain
      mkdir -p "${BIN_DIR}" "${SRC_DIR}" "${BUILD_DIR}"
      build_casc_extract
      build_bcdec_cli
      build_bitknit2_dec
      build_meshopt_cli
      echo "Done. Installed native helpers in ${BIN_DIR}."
      check_status
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
}

main "$@"
