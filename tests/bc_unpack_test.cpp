// Unpacking of BC compressed replacement textures for GPUs that can't sample them.
#include "common/rt64_bc_unpack.h"
#include "common/rt64_replacement_database.h"
#include "ddspp/ddspp.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstring>

using RT64::BCUnpack;

using Bytes = std::vector<uint8_t>;
using Color = std::array<uint8_t, 4>;

static int s_failed = 0;

#define CHECK(cond) do { if (!(cond)) { printf("FAIL line %d: %s\n", __LINE__, #cond); ++s_failed; } } while (0)

static void put_bits(uint8_t* block, int& pos, uint32_t value, int count)
{

    for (int i = 0; i < count; ++i, ++pos) {
        if ((value >> i) & 1) block[pos / 8] |= uint8_t(1 << (pos % 8));
    }
}

// Mode 6, both endpoints the same. Every channel must be even, as the shared low bit is 0.
static Bytes bc7_block(Color c)
{

    Bytes block(16, 0);
    int pos = 0;

    put_bits(block.data(), pos, 1u << 6, 7);

    for (uint8_t channel : c) {
        put_bits(block.data(), pos, channel >> 1, 7);
        put_bits(block.data(), pos, channel >> 1, 7);
    }

    return block;
}

static Color mip_color(uint32_t mip) { return { uint8_t(20 + mip * 10), uint8_t(200 - mip * 10), 64, uint8_t(254 - mip * 2) }; }

static void append(Bytes& out, const void* data, size_t size)
{

    const uint8_t* p = static_cast<const uint8_t*>(data);

    out.insert(out.end(), p, p + size);
}

static Bytes make_dds(ddspp::DXGIFormat format, uint32_t width, uint32_t height, uint32_t mips)
{

    ddspp::Header header;
    ddspp::HeaderDXT10 dxt10;

    ddspp::encode_header(format, width, height, 1, ddspp::Texture2D, mips, 1, header, dxt10);

    Bytes dds;

    append(dds, &ddspp::DDS_MAGIC, sizeof(ddspp::DDS_MAGIC));
    append(dds, &header, sizeof(header));
    append(dds, &dxt10, sizeof(dxt10));

    for (uint32_t mip = 0; mip < mips; ++mip) {
        const uint32_t columns = (std::max(width >> mip, 1u) + 3) / 4;
        const uint32_t rows = (std::max(height >> mip, 1u) + 3) / 4;
        const Bytes block = bc7_block(mip_color(mip));

        for (uint32_t i = 0; i < columns * rows; ++i) {
            append(dds, block.data(), block.size());
        }
    }

    return dds;
}

static bool filled_with(const uint8_t* pixels, size_t count, Color c)
{

    for (size_t i = 0; i < count; ++i) {
        if (memcmp(&pixels[i * 4], c.data(), 4) != 0) return false;
    }

    return true;
}

static void check_dds(const Bytes& out, uint32_t width, uint32_t height, uint32_t mips, uint32_t first_mip)
{

    ddspp::Descriptor desc;

    CHECK(ddspp::decode_header(const_cast<uint8_t*>(out.data()), desc) == ddspp::Success);
    CHECK(desc.format == ddspp::R8G8B8A8_UNORM);
    CHECK(desc.width == width && desc.height == height && desc.numMips == mips);

    // The offsets ddspp computes are the ones the uploader reads from.
    for (uint32_t mip = 0; mip < mips; ++mip) {
        const size_t count = size_t(std::max(width >> mip, 1u)) * std::max(height >> mip, 1u);
        const size_t offset = desc.headerSize + ddspp::get_offset(desc, mip, 0);

        CHECK(offset + count * 4 <= out.size());
        CHECK(filled_with(&out[offset], count, mip_color(first_mip + mip)));
    }
}

static void test_dds()
{

    Bytes out;
    Bytes small = make_dds(ddspp::BC7_UNORM, 64, 32, 7);

    CHECK(BCUnpack::isCompressedDDS(small.data(), small.size()));
    CHECK(BCUnpack::unpackDDS(small.data(), small.size(), out));
    check_dds(out, 64, 32, 7, 0);
    CHECK(!BCUnpack::isCompressedDDS(out.data(), out.size()));

    Bytes odd = make_dds(ddspp::BC7_UNORM, 6, 5, 3);

    CHECK(BCUnpack::unpackDDS(odd.data(), odd.size(), out));
    check_dds(out, 6, 5, 3, 0);
}

static void test_large_textures_drop_mipmaps()
{

    Bytes out;
    Bytes large = make_dds(ddspp::BC7_UNORM_SRGB, 2048, 1024, 12);

    CHECK(BCUnpack::unpackDDS(large.data(), large.size(), out));
    check_dds(out, 512, 256, 10, 2);

    Bytes no_mips = make_dds(ddspp::BC7_UNORM, 1024, 1024, 1);

    CHECK(BCUnpack::unpackDDS(no_mips.data(), no_mips.size(), out));
    check_dds(out, 1024, 1024, 1, 0);
}

static void test_bc1()
{

    // Pure red and pure blue endpoints: the left half of each row uses the first, the right half the second.
    const uint8_t block[8] = { 0x00, 0xF8, 0x1F, 0x00, 0x50, 0x50, 0x50, 0x50 };
    Bytes dds = make_dds(ddspp::BC1_UNORM, 4, 4, 1);

    dds.resize(ddspp::MAX_HEADER_SIZE);
    append(dds, block, sizeof(block));

    Bytes out;

    CHECK(BCUnpack::unpackDDS(dds.data(), dds.size(), out));
    CHECK(out.size() == ddspp::MAX_HEADER_SIZE + 64);

    const uint8_t* pixels = &out[ddspp::MAX_HEADER_SIZE];

    CHECK(filled_with(pixels, 2, { 255, 0, 0, 255 }));
    CHECK(filled_with(&pixels[2 * 4], 2, { 0, 0, 255, 255 }));
    CHECK(filled_with(&pixels[3 * 16], 2, { 255, 0, 0, 255 }));
}

static void test_bad_dds()
{

    Bytes out;
    Bytes dds = make_dds(ddspp::BC7_UNORM, 64, 64, 1);

    for (size_t size : { size_t(0), size_t(3), size_t(100), size_t(ddspp::MAX_HEADER_SIZE), dds.size() - 1 }) {
        CHECK(!BCUnpack::unpackDDS(dds.data(), size, out));
    }

    Bytes unsupported = make_dds(ddspp::BC5_UNORM, 64, 64, 1);

    CHECK(BCUnpack::isCompressedDDS(unsupported.data(), unsupported.size()));
    CHECK(!BCUnpack::unpackDDS(unsupported.data(), unsupported.size(), out));
}

static void add_cache_entry(Bytes& cache, ddspp::DXGIFormat format, uint32_t width, uint32_t height, const char* path, const Bytes& pixel_unit, uint32_t unit_size)
{

    RT64::ReplacementMipmapCacheHeader header;

    header.width = width;
    header.height = height;
    header.dxgiFormat = format;
    header.mipCount = 1;
    header.pathLength = uint32_t(strlen(path));

    const uint32_t columns = width / unit_size;
    const uint32_t rows = height / unit_size;
    const uint32_t pitch = ((columns * uint32_t(pixel_unit.size()) + 255) / 256) * 256;
    const uint32_t size = pitch * rows;

    append(cache, &header, sizeof(header));
    append(cache, &size, sizeof(size));
    append(cache, &pitch, sizeof(pitch));
    append(cache, path, header.pathLength);
    cache.resize((cache.size() + 511) / 512 * 512);

    for (uint32_t y = 0; y < rows; ++y) {
        for (uint32_t x = 0; x < columns; ++x) {
            append(cache, pixel_unit.data(), pixel_unit.size());
        }

        cache.resize((cache.size() + 255) / 256 * 256);
    }
}

struct CacheEntry {
    RT64::ReplacementMipmapCacheHeader header;
    uint32_t size = 0;
    uint32_t pitch = 0;
    std::string path;
    size_t data = 0;
};

static CacheEntry read_cache_entry(const Bytes& cache, size_t& cursor)
{

    CacheEntry e;

    memcpy(&e.header, &cache[cursor], sizeof(e.header));
    cursor += sizeof(e.header);
    memcpy(&e.size, &cache[cursor], 4);
    memcpy(&e.pitch, &cache[cursor + 4], 4);
    cursor += 8;
    e.path.assign(reinterpret_cast<const char*>(&cache[cursor]), e.header.pathLength);
    cursor = (cursor + e.header.pathLength + 511) / 512 * 512;
    e.data = cursor;
    cursor += e.size;

    return e;
}

static void test_low_mip_cache()
{

    const Color packed = mip_color(3);
    const Bytes plain = { 9, 8, 7, 6 };
    Bytes cache;

    add_cache_entry(cache, ddspp::BC7_UNORM, 96, 64, "hull.dds", bc7_block(packed), 4);
    add_cache_entry(cache, ddspp::BC5_UNORM, 16, 16, "unsupported.dds", Bytes(16, 0), 4);
    add_cache_entry(cache, ddspp::R8G8B8A8_UNORM, 32, 32, "plain.dds", plain, 1);

    Bytes out;

    CHECK(BCUnpack::unpackLowMipCache(cache.data(), cache.size(), out));

    size_t cursor = 0;
    CacheEntry hull = read_cache_entry(out, cursor);

    CHECK(hull.path == "hull.dds");
    CHECK(hull.header.dxgiFormat == ddspp::R8G8B8A8_UNORM);
    CHECK(hull.header.width == 96 && hull.header.height == 64);
    CHECK(hull.pitch == 512 && hull.size == 512 * 64);

    for (uint32_t y = 0; y < 64; ++y) {
        CHECK(filled_with(&out[hull.data + size_t(y) * hull.pitch], 96, packed));
    }

    CacheEntry kept = read_cache_entry(out, cursor);

    CHECK(kept.path == "plain.dds");
    CHECK(kept.header.dxgiFormat == ddspp::R8G8B8A8_UNORM);
    CHECK(filled_with(&out[kept.data], 32, { 9, 8, 7, 6 }));
    CHECK(cursor == out.size());

    CHECK(!BCUnpack::unpackLowMipCache(cache.data(), 10, out));
    CHECK(!BCUnpack::unpackLowMipCache(cache.data(), cache.size() - 1, out));
    CHECK(!BCUnpack::unpackLowMipCache(plain.data(), plain.size(), out));
}

int main()
{

    test_dds();
    test_large_textures_drop_mipmaps();
    test_bc1();
    test_bad_dds();
    test_low_mip_cache();

    if (s_failed)
    {
        printf("bc_unpack_test: %d failed\n", s_failed);

        return 1;
    }

    printf("bc_unpack_test OK\n");

    return 0;
}
