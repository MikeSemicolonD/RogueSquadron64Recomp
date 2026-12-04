# macOS only, included right after add_subdirectory(lib/rt64). Compiles patched build-tree copies of plume_metal.cpp and rt64_raster_shader.cpp so lib/rt64 stays unmodified. Every patch is a literal text replacement whose old text must be found, or configuration stops naming the patch.
#
# These are the fixes that made two other RT64 recomps (Tetrisphere and Beetle Adventure Racing) run on an Intel Mac under macOS 11 Big Sur. This repo's plume_metal.cpp is byte-identical to the one they patched.
#
# Runtime switches (environment variables) that undo or probe the workarounds:
#   RT64_NO_DUAL_SOURCE_WORKAROUND=1   3D depth workaround off (rt64_raster_shader.cpp)
#   PLUME_NO_EMPTY_CLEAR_WORKAROUND=1  clear-only-pass workaround off
#   PLUME_DEBUG_DEPTH=1                print depth diagnostics (include/macos/plume_depth_debug.h)
#   PLUME_DEBUG_CLEARS=1               print colour clears and each render pass's colour load action
#   PLUME_CAPTURE_AT=<s> MTL_CAPTURE_ENABLED=1   save an Xcode GPU trace of a few frames after <s> seconds
#   PLUME_NO_COUNTERS=1                no Metal counters (timestamps), which Xcode's frame capture refuses
#   PLUME_FORCE_DEPTH_CLIP, PLUME_DEPTH_ALWAYS, PLUME_DEPTH_CLEAR_HALF, PLUME_BLEND_ONE_ZERO,
#   PLUME_SKIP_DEPTH_DRAWS, PLUME_FORCE_CLEAR_DSS   experiments, see plume_depth_debug.h
set(RT64_ROOT "${CMAKE_SOURCE_DIR}/lib/rt64")

# Compile a patched copy of plume's Metal backend for older macOS,
# keeping the pinned RT64 checkout unmodified:
# 1. plume enables argument-buffer Tier 2 whenever the GPU reports it,
#    but that path calls gpuResourceID, which exists only on macOS 13+.
# 2. Timestamp query results are read with NSData mutableBytes.
# 3. Partial clears bind their own pipeline and depth state, then
#    restore the state cache, so the next draw skips rebinding its
#    pipeline and depth state and renders without depth testing.
# 4. A pipeline without depth bias leaves its depth-bias fields
#    uninitialized, so draws can get a garbage bias that pushes every
#    fragment to the same clamped depth and defeats depth testing.
set(PLUME_METAL_ORIGINAL "${RT64_ROOT}/src/contrib/plume/plume_metal.cpp")
set(PLUME_METAL_PATCHED "${CMAKE_BINARY_DIR}/plume-macos/plume_metal.cpp")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${PLUME_METAL_ORIGINAL}")
file(READ "${PLUME_METAL_ORIGINAL}" PLUME_METAL_SOURCE)
# Each OLD text must occur in the pinned source; all copies are replaced.
set(PLUME_PATCH_OLD_1
    "useArgumentBuffersTier2 = mtl->argumentBuffersSupport() == MTL::ArgumentBuffersTier2;")
set(PLUME_PATCH_NEW_1
    "useArgumentBuffersTier2 = osVersion.majorVersion >= 13 && mtl->argumentBuffersSupport() == MTL::ArgumentBuffersTier2;")
# resolveCounterRange can return an immutable NSData (e.g. on Big Sur),
# which has no mutableBytes; read it through CoreFoundation instead and
# never copy more than it holds.
set(PLUME_PATCH_OLD_2
    "std::memcpy(results.data(), data->mutableBytes(), results.size() * sizeof(uint64_t));")
set(PLUME_PATCH_NEW_2
    "std::fill(results.begin(), results.end(), 0); if (data != nullptr) { const CFDataRef cfData = reinterpret_cast<CFDataRef>(data); const size_t available = size_t(CFDataGetLength(cfData)); std::memcpy(results.data(), CFDataGetBytePtr(cfData), std::min(available, results.size() * sizeof(uint64_t))); }")
# After a partial clear, forget what the encoder had bound so the next
# draw binds its own pipeline, depth state, viewport and scissor again.
set(PLUME_PATCH_OLD_3
    "stateCache = previousCache;")
set(PLUME_PATCH_NEW_3
    "stateCache = previousCache; stateCache.lastPipelineState = nullptr; stateCache.lastDepthStencilState = nullptr; stateCache.lastCullMode = MTL::CullModeNone; stateCache.lastDepthBias = 0.0f; stateCache.lastDepthBiasClamp = 0.0f; stateCache.lastSlopeScaledDepthBias = 0.0f; stateCache.lastViewports.clear(); stateCache.lastScissors.clear();")
set(PLUME_PATCH_OLD_4
    "state.cullMode = mapCullMode(desc.cullMode);")
set(PLUME_PATCH_NEW_4
    "state.depthBiasConstantFactor = 0.0f; state.depthBiasClamp = 0.0f; state.depthBiasSlopeFactor = 0.0f; state.dynamicDepthBiasEnabled = false; state.cullMode = mapCullMode(desc.cullMode);")
# 5-10. Optional depth diagnostics (include/macos/plume_depth_debug.h),
# printed only when the PLUME_DEBUG_DEPTH environment variable is set.
set(PLUME_PATCH_OLD_5
    "state.stencilReference = desc.stencilEnabled ? desc.stencilReference : 0;")
set(PLUME_PATCH_NEW_5
    "state.stencilReference = desc.stencilEnabled ? desc.stencilReference : 0; PLUME_DEPTH_DEBUG_PIPELINE()")
set(PLUME_PATCH_OLD_6
    "activeRenderEncoder = mtl->renderCommandEncoder(renderDescriptor);")
set(PLUME_PATCH_NEW_6
    "PLUME_DEPTH_DEBUG_ENCODER() PLUME_CLEAR_DEBUG_ENCODER() activeRenderEncoder = mtl->renderCommandEncoder(renderDescriptor);")
set(PLUME_PATCH_OLD_7
    "activeRenderEncoder->setDepthBias(newDepthBias, newSlopeScale, newClamp);")
set(PLUME_PATCH_NEW_7
    "PLUME_DEPTH_DEBUG_BIAS() activeRenderEncoder->setDepthBias(newDepthBias, newSlopeScale, newClamp);")
set(PLUME_PATCH_OLD_8
    "activeRenderEncoder->setViewports(viewportVector.data(), viewportVector.size());")
set(PLUME_PATCH_NEW_8
    "PLUME_DEPTH_DEBUG_VIEWPORT() activeRenderEncoder->setViewports(viewportVector.data(), viewportVector.size());")
set(PLUME_PATCH_OLD_9
    "activeRenderEncoder->setDepthStencilState(activeRenderState->depthStencilState);")
set(PLUME_PATCH_NEW_9
    "PLUME_DEPTH_DEBUG_BIND() activeRenderEncoder->setDepthStencilState(activeRenderState->depthStencilState);")
set(PLUME_PATCH_OLD_10
    "activeRenderEncoder->drawIndexedPrimitives(currentPrimitiveType,")
set(PLUME_PATCH_NEW_10
    "PLUME_DEPTH_DEBUG_DRAW() activeRenderEncoder->drawIndexedPrimitives(currentPrimitiveType,")
# 11. Optional experiment: PLUME_FORCE_DEPTH_CLIP disables depth clamping.
set(PLUME_PATCH_OLD_11
    "state.depthClipMode = (desc.depthClipEnabled) ? MTL::DepthClipModeClip : MTL::DepthClipModeClamp;")
set(PLUME_PATCH_NEW_11
    "state.depthClipMode = (desc.depthClipEnabled || plumeForceDepthClip()) ? MTL::DepthClipModeClip : MTL::DepthClipModeClamp;")
# 12. Optional depth-buffer readback, printed only with PLUME_DEBUG_DEPTH.
set(PLUME_PATCH_OLD_12
    "activeRenderEncoder->endEncoding();")
set(PLUME_PATCH_NEW_12
    "activeRenderEncoder->endEncoding(); PLUME_DEPTH_DEBUG_READBACK()")
set(PLUME_PATCH_OLD_13
    "activeRenderEncoder->drawPrimitives(activeRenderState->primitiveType,")
set(PLUME_PATCH_NEW_13
    "PLUME_DEPTH_DEBUG_DRAW() activeRenderEncoder->drawPrimitives(activeRenderState->primitiveType,")
# 14. Optional experiment: PLUME_DEPTH_ALWAYS makes depth tests always pass.
set(PLUME_PATCH_OLD_14
    "depthStencilDescriptor->setDepthCompareFunction(desc.depthEnabled ? mapCompareFunction(desc.depthFunction) : MTL::CompareFunctionAlways);")
set(PLUME_PATCH_NEW_14
    "depthStencilDescriptor->setDepthCompareFunction((desc.depthEnabled && !plumeDepthAlways()) ? mapCompareFunction(desc.depthFunction) : MTL::CompareFunctionAlways);")
# 15-16. Optional experiment: PLUME_DEPTH_CLEAR_HALF clears depth to 0.5.
set(PLUME_PATCH_OLD_15
    "pendingClears.clearValues[depthIndex].depth = depthValue;")
set(PLUME_PATCH_NEW_15
    "pendingClears.clearValues[depthIndex].depth = plumeClearDepth(depthValue);")
set(PLUME_PATCH_OLD_16
    "clearDepths[j] = depthValue;")
set(PLUME_PATCH_NEW_16
    "clearDepths[j] = plumeClearDepth(depthValue);")
# 17. Include the diagnostics header after plume's own Metal includes.
set(PLUME_PATCH_OLD_17
    "#include \"plume_metal.h\"")
set(PLUME_PATCH_NEW_17
    "#include \"plume_metal.h\"\n#include <plume_depth_debug.h>")
# 18-19. Mark partial depth (Z) and colour (C) clears in the depth diagnostics.
set(PLUME_PATCH_OLD_18
    "activeRenderEncoder->pushDebugGroup(MTLSTR(\"DepthClear\"));")
set(PLUME_PATCH_NEW_18
    "PLUME_DEPTH_DEBUG_MARK('Z') activeRenderEncoder->pushDebugGroup(MTLSTR(\"DepthClear\"));")
set(PLUME_PATCH_OLD_19
    "activeRenderEncoder->pushDebugGroup(MTLSTR(\"ColorClear\"));")
set(PLUME_PATCH_NEW_19
    "PLUME_DEPTH_DEBUG_MARK('C') activeRenderEncoder->pushDebugGroup(MTLSTR(\"ColorClear\"));")
# 20. Intel driver workaround: see PLUME_BLEND_WORKAROUND in plume_depth_debug.h.
set(PLUME_PATCH_OLD_20
    "blendDescriptor->setPixelFormat(mapPixelFormat(desc.renderTargetFormat[i]));")
set(PLUME_PATCH_NEW_20
    "blendDescriptor->setPixelFormat(mapPixelFormat(desc.renderTargetFormat[i]));\n            PLUME_BLEND_WORKAROUND(blendDescriptor, blendDesc, desc)")
# 21. Intel driver workaround: see PLUME_HANDLE_PENDING_CLEARS in plume_depth_debug.h.
set(PLUME_PATCH_OLD_21
    "            return;\n        }\n\n        checkActiveRenderEncoder();\n        endActiveRenderEncoder();\n    }")
set(PLUME_PATCH_NEW_21
    "            return;\n        }\n\n        PLUME_HANDLE_PENDING_CLEARS()\n    }")
# 22-23. Over-release in MetalShader (Beetle Adventure Racing port). functionName and debugName come
# from NS::String::string(), which returns an autoreleased string the caller does not own, yet
# ~MetalShader() and setName() send them release. When RT64 shut down at quit, the string was freed
# and the RT64 Workload thread's autorelease pool released it again as the thread exited: SIGBUS in
# objc_autoreleasePoolPop under _pthread_exit. Retaining each string makes the existing release
# correct. MTLSTR("") is a constant string, for which retain and release do nothing.
set(PLUME_PATCH_OLD_22
    "this->functionName = (entryPointName != nullptr) ? NS::String::string(entryPointName, NS::UTF8StringEncoding) : MTLSTR(\"\");")
set(PLUME_PATCH_NEW_22
    "this->functionName = ((entryPointName != nullptr) ? NS::String::string(entryPointName, NS::UTF8StringEncoding) : MTLSTR(\"\"))->retain();")
set(PLUME_PATCH_OLD_23
    "debugName = NS::String::string(name.c_str(), NS::UTF8StringEncoding);")
set(PLUME_PATCH_NEW_23
    "debugName = NS::String::string(name.c_str(), NS::UTF8StringEncoding)->retain();")
# 24-26. Same over-release, found from the second macOS quit crash (SIGSEGV in objc_release under
# the RT64 Workload thread's autorelease-pool teardown, after 22-23 were in). These objects are
# created every frame on that thread by methods that return them autoreleased, and plume releases
# them without retaining them first: the command buffer from begin() (released in commit()), and the
# blit and texture-resolve encoders (released in endActiveBlitEncoder() and
# endActiveResolveTextureComputeEncoder()). The thread has no autorelease pool that drains during
# play, so each freed object stayed in its pool until the thread exited at quit. plume's render and
# compute encoders already retain right after creation; these now do the same.
set(PLUME_PATCH_OLD_24
    "mtl = queue->mtl->commandBufferWithUnretainedReferences();")
set(PLUME_PATCH_NEW_24
    "mtl = queue->mtl->commandBufferWithUnretainedReferences()->retain();")
set(PLUME_PATCH_OLD_25
    "activeBlitEncoder = mtl->blitCommandEncoder(device->sharedBlitDescriptor);")
set(PLUME_PATCH_NEW_25
    "activeBlitEncoder = mtl->blitCommandEncoder(device->sharedBlitDescriptor)->retain();")
set(PLUME_PATCH_OLD_26
    "activeResolveComputeEncoder = mtl->computeCommandEncoder(MTL::DispatchTypeConcurrent);")
set(PLUME_PATCH_NEW_26
    "activeResolveComputeEncoder = mtl->computeCommandEncoder(MTL::DispatchTypeConcurrent)->retain();")
# 27. Same kind: MTL::TextureDescriptor::textureBufferDescriptor() is a class factory and returns an
# autoreleased descriptor, which MetalBufferFormattedView's constructor then released. Drop that
# release; the autorelease pool frees the descriptor.
set(PLUME_PATCH_OLD_27
    "this->texture = buffer->mtl->newTexture(descriptor, 0, bytesPerRow);\n\n        descriptor->release();")
set(PLUME_PATCH_NEW_27
    "this->texture = buffer->mtl->newTexture(descriptor, 0, bytesPerRow);")
# 28. Same kind: a device picked by preferred name comes from the CopyAllDevices() array, which owns it,
# but ~MetalDevice() releases mtl. Retain it like the CreateSystemDefaultDevice() path, which is owned.
set(PLUME_PATCH_OLD_28
    "preferredDevice = device;")
set(PLUME_PATCH_NEW_28
    "preferredDevice = device->retain();")
# 29-30. Tier 1 argument buffers (this Mac: macOS 11, so patch 1 keeps Tier 2 off). All descriptor
# sets with one layout share the layout's MTL::ArgumentEncoder, and an argument encoder writes into the
# buffer it was last pointed at. plume called setArgumentBuffer only in MetalDescriptorSet's constructor,
# so updating an existing set later (RT64 and the launcher UI rebind their window-sized textures after
# every resize) wrote the new texture into the most recently created set, and the intended set kept
# pointing at the freed old texture. Measured on the Mac: after any window resize, the game picture
# and the UI showed noise and blocks of recycled memory that never went away. Tier 2 writes the buffer
# directly, which is why upstream (Apple Silicon, macOS 13+) never hits this. 29 points the encoder at
# this set's buffer before every write; 30 takes the same lock in the constructor.
set(PLUME_PATCH_OLD_29
    "            // For Tier 2, get pointer to argument buffer for direct writes\n            uint8_t *bufferPtr = nullptr;\n            if (device->useArgumentBuffersTier2) {\n                bufferPtr = static_cast<uint8_t*>(argumentBuffer.mtl->contents()) + argumentBuffer.offset;\n            }\n\n            switch (dtype) {")
set(PLUME_PATCH_NEW_29
    "            // For Tier 2, get pointer to argument buffer for direct writes\n            uint8_t *bufferPtr = nullptr;\n            if (device->useArgumentBuffersTier2) {\n                bufferPtr = static_cast<uint8_t*>(argumentBuffer.mtl->contents()) + argumentBuffer.offset;\n            }\n\n            std::unique_lock<std::mutex> plumeEncoderLock(plumeArgumentEncoderMutex(), std::defer_lock);\n            if (!device->useArgumentBuffersTier2) {\n                plumeEncoderLock.lock();\n                argumentBuffer.argumentEncoder->setArgumentBuffer(argumentBuffer.mtl, argumentBuffer.offset);\n            }\n\n            switch (dtype) {")
set(PLUME_PATCH_OLD_30
    "        if (!device->useArgumentBuffersTier2) {\n            argumentBuffer.argumentEncoder->setArgumentBuffer(argumentBuffer.mtl, argumentBuffer.offset);\n        }\n\n        bindImmutableSamplers();")
set(PLUME_PATCH_NEW_30
    "        {\n            std::unique_lock<std::mutex> plumeEncoderLock(plumeArgumentEncoderMutex(), std::defer_lock);\n            if (!device->useArgumentBuffersTier2) {\n                plumeEncoderLock.lock();\n                argumentBuffer.argumentEncoder->setArgumentBuffer(argumentBuffer.mtl, argumentBuffer.offset);\n            }\n\n            bindImmutableSamplers();\n        }")
# 31. Diagnostics: see PLUME_CLEAR_DEBUG_COLOR in plume_depth_debug.h (PLUME_DEBUG_CLEARS=1).
set(PLUME_PATCH_OLD_31
    "        assert((!clearRects || clearRectsCount <= MAX_CLEAR_RECTS) && \"Too many clear rects\");\n\n        // For full framebuffer clears")
set(PLUME_PATCH_NEW_31
    "        assert((!clearRects || clearRectsCount <= MAX_CLEAR_RECTS) && \"Too many clear rects\");\n        PLUME_CLEAR_DEBUG_COLOR()\n\n        // For full framebuffer clears")
# 32. Diagnostics: see plumeCaptureTick in plume_depth_debug.h (PLUME_CAPTURE_AT=<seconds>, MTL_CAPTURE_ENABLED=1).
set(PLUME_PATCH_OLD_32
    "        assert(layer != nullptr && \"Cannot present without a valid layer.\");\n")
set(PLUME_PATCH_NEW_32
    "        assert(layer != nullptr && \"Cannot present without a valid layer.\");\n        PLUME_CAPTURE_TICK()\n")
# 33-35. Diagnostics: PLUME_NO_COUNTERS=1 keeps plume off the Metal counters API so Xcode can capture (see plumeCountersAllowed).
set(PLUME_PATCH_OLD_33
    "timestampCounterSet = findTimestampCounterSet();")
set(PLUME_PATCH_NEW_33
    "timestampCounterSet = plumeCountersAllowed() ? findTimestampCounterSet() : nullptr;")
set(PLUME_PATCH_OLD_34
    "        this->device = device;\n\n        MTL::CounterSampleBufferDescriptor *sampleBufferDesc")
set(PLUME_PATCH_NEW_34
    "        this->device = device;\n        if (device->timestampCounterSet == nullptr) {\n            results.resize(queryCount, 0);\n            return;\n        }\n\n        MTL::CounterSampleBufferDescriptor *sampleBufferDesc")
set(PLUME_PATCH_OLD_35
    "        const MetalQueryPool *interfaceQueryPool = static_cast<const MetalQueryPool *>(queryPool);\n")
set(PLUME_PATCH_NEW_35
    "        const MetalQueryPool *interfaceQueryPool = static_cast<const MetalQueryPool *>(queryPool);\n        if (interfaceQueryPool->sampleBuffer == nullptr) {\n            return;\n        }\n")
foreach(PLUME_PATCH_INDEX 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35)
    string(FIND "${PLUME_METAL_SOURCE}" "${PLUME_PATCH_OLD_${PLUME_PATCH_INDEX}}" PLUME_PATCH_AT)
    if(PLUME_PATCH_AT EQUAL -1)
        message(FATAL_ERROR "plume_metal.cpp no longer matches macOS compatibility patch ${PLUME_PATCH_INDEX}")
    endif()
    string(REPLACE "${PLUME_PATCH_OLD_${PLUME_PATCH_INDEX}}" "${PLUME_PATCH_NEW_${PLUME_PATCH_INDEX}}"
        PLUME_METAL_SOURCE "${PLUME_METAL_SOURCE}")
endforeach()
set(PLUME_METAL_SOURCE "#include <CoreFoundation/CoreFoundation.h>\n#include <algorithm>\n${PLUME_METAL_SOURCE}")
# Write via a staging file so the copy (and plume) only rebuilds on change.
file(WRITE "${PLUME_METAL_PATCHED}.staging" "${PLUME_METAL_SOURCE}")
configure_file("${PLUME_METAL_PATCHED}.staging" "${PLUME_METAL_PATCHED}" COPYONLY)
get_target_property(PLUME_SOURCES_LIST plume SOURCES)
list(TRANSFORM PLUME_SOURCES_LIST REPLACE "^plume_metal\\.cpp$" "${PLUME_METAL_PATCHED}")
list(TRANSFORM PLUME_SOURCES_LIST REPLACE "^.*/plume_metal\\.cpp$" "${PLUME_METAL_PATCHED}")
list(REMOVE_DUPLICATES PLUME_SOURCES_LIST)
list(FIND PLUME_SOURCES_LIST "${PLUME_METAL_PATCHED}" PLUME_PATCHED_INDEX)
if(PLUME_PATCHED_INDEX EQUAL -1)
    message(FATAL_ERROR "Could not substitute the patched plume_metal.cpp")
endif()
set_property(TARGET plume PROPERTY SOURCES "${PLUME_SOURCES_LIST}")
target_include_directories(plume PRIVATE "${RT64_ROOT}/src/contrib/plume" "${CMAKE_SOURCE_DIR}/include/macos")

# Patched copy of RT64's raster shader setup: Intel Mac GPU drivers
# (seen on Iris Plus, macOS 11) store no depth from a draw whose
# fragment shader has a second colour output and a discard unless the
# blending reads that second output. RT64's 3D shaders have both, but
# only blend through the second output when alpha blending. When they
# do not alpha blend, the shader sets that output to 1, so blending
# with SRC1_ALPHA / INV_SRC1_ALPHA leaves the colour unchanged and
# keeps the depth. RT64_NO_DUAL_SOURCE_WORKAROUND turns this off.
set(RT64_RASTER_ORIGINAL "${RT64_ROOT}/src/render/rt64_raster_shader.cpp")
set(RT64_RASTER_PATCHED "${CMAKE_BINARY_DIR}/rt64-macos/rt64_raster_shader.cpp")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${RT64_RASTER_ORIGINAL}")
file(READ "${RT64_RASTER_ORIGINAL}" RT64_RASTER_SOURCE)
set(RT64_RASTER_OLD "if (c.alphaBlend) {")
set(RT64_RASTER_NEW "if (c.alphaBlend || rt64MacDualSourceWorkaround()) {")
string(FIND "${RT64_RASTER_SOURCE}" "${RT64_RASTER_OLD}" RT64_RASTER_AT)
if(RT64_RASTER_AT EQUAL -1)
    message(FATAL_ERROR "rt64_raster_shader.cpp no longer matches the macOS depth workaround")
endif()
string(REPLACE "${RT64_RASTER_OLD}" "${RT64_RASTER_NEW}" RT64_RASTER_SOURCE "${RT64_RASTER_SOURCE}")
set(RT64_RASTER_SOURCE "#include <cstdlib>\nstatic bool rt64MacDualSourceWorkaround() {\n    static const bool enabled = std::getenv(\"RT64_NO_DUAL_SOURCE_WORKAROUND\") == nullptr;\n    return enabled;\n}\n${RT64_RASTER_SOURCE}")
file(WRITE "${RT64_RASTER_PATCHED}.staging" "${RT64_RASTER_SOURCE}")
configure_file("${RT64_RASTER_PATCHED}.staging" "${RT64_RASTER_PATCHED}" COPYONLY)
get_target_property(RT64_RASTER_SOURCES_LIST rt64 SOURCES)
list(TRANSFORM RT64_RASTER_SOURCES_LIST REPLACE "^.*/render/rt64_raster_shader\\.cpp$" "${RT64_RASTER_PATCHED}")
list(FIND RT64_RASTER_SOURCES_LIST "${RT64_RASTER_PATCHED}" RT64_RASTER_PATCHED_INDEX)
if(RT64_RASTER_PATCHED_INDEX EQUAL -1)
    message(FATAL_ERROR "Could not substitute the patched rt64_raster_shader.cpp")
endif()
set_property(TARGET rt64 PROPERTY SOURCES "${RT64_RASTER_SOURCES_LIST}")
# The patched copy lives in the build tree, so its quoted includes ("rt64_raster_shader.h",
# "rt64_descriptor_sets.h", "rt64_render_target.h") no longer resolve next to the original in
# src/render. Put that folder on rt64's include path. (Blocksphere did this in a separate block of
# its CMakeLists that was not carried over at first; the build failed with "'rt64_raster_shader.h'
# file not found".)
target_include_directories(rt64 PRIVATE "${RT64_ROOT}/src/render")
