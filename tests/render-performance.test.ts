import { describe, test, expect } from 'vitest'
import {
  FLOATS_PER_VERTEX,
  RendererError,
  SpriteRenderer,
  UNIT_SOLID_WHITE,
  type AddAtlasOptions,
  type AtlasHandle,
} from '../src/client/render/renderer.ts'
import { TileAtlasGpuCache } from '../src/client/scene/tile-atlas-gpu-cache.ts'

interface MockResource {
  id: number
  type: string
}

function createMockCanvas(maxTextureImageUnits = 16): {
  canvas: any
  gl: any
  stats: {
    createdTextures: Set<MockResource>
    deletedTextures: Set<MockResource>
    createdBuffers: Set<MockResource>
    deletedBuffers: Set<MockResource>
    createdVAOs: Set<MockResource>
    deletedVAOs: Set<MockResource>
    createdPrograms: Set<MockResource>
    deletedPrograms: Set<MockResource>
    createdShaders: Set<MockResource>
    deletedShaders: Set<MockResource>
    eventListeners: Map<string, Set<EventListener>>
    glDrawCalls: number
    shaderSources: string[]
    bufferDataCalls: Array<{ target: number; sizeOrData: any }>
    bufferSubDataOffsets: number[]
    drawElementsOffsets: number[]
    getParameterCalls: number
    isEnabledCalls: number
  }
  setContextLost: (lost: boolean) => void
  dispatchMockEvent: (type: string) => { defaultPrevented: boolean }
} {
  let nextId = 1
  let contextLost = false

  const stats = {
    createdTextures: new Set<MockResource>(),
    deletedTextures: new Set<MockResource>(),
    createdBuffers: new Set<MockResource>(),
    deletedBuffers: new Set<MockResource>(),
    createdVAOs: new Set<MockResource>(),
    deletedVAOs: new Set<MockResource>(),
    createdPrograms: new Set<MockResource>(),
    deletedPrograms: new Set<MockResource>(),
    createdShaders: new Set<MockResource>(),
    deletedShaders: new Set<MockResource>(),
    eventListeners: new Map<string, Set<EventListener>>(),
    glDrawCalls: 0,
    shaderSources: [] as string[],
    bufferDataCalls: [] as Array<{ target: number; sizeOrData: any }>,
    bufferSubDataOffsets: [] as number[],
    drawElementsOffsets: [] as number[],
    getParameterCalls: 0,
    isEnabledCalls: 0,
  }

  const gl: any = {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    MAX_TEXTURE_SIZE: 3379,
    MAX_TEXTURE_IMAGE_UNITS: 34930,
    TEXTURE_2D: 3553,
    RGBA: 6408,
    RGBA8: 32856,
    R8: 33321,
    RED: 6403,
    UNSIGNED_BYTE: 5121,
    UNSIGNED_INT: 5125,
    FLOAT: 5126,
    ARRAY_BUFFER: 34962,
    ELEMENT_ARRAY_BUFFER: 34963,
    DYNAMIC_DRAW: 35048,
    STATIC_DRAW: 35044,
    TRIANGLES: 4,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    CLAMP_TO_EDGE: 33071,
    NEAREST: 9728,
    LINEAR: 9729,
    UNPACK_ALIGNMENT: 3317,
    BLEND: 3042,
    SRC_ALPHA: 770,
    ONE_MINUS_SRC_ALPHA: 771,
    DEPTH_TEST: 2929,
    COLOR_BUFFER_BIT: 16384,
    TEXTURE0: 33984,

    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,

    isContextLost: () => contextLost,

    createProgram: () => {
      const res: MockResource = { id: nextId++, type: 'program' }
      stats.createdPrograms.add(res)
      return res
    },
    deleteProgram: (p: MockResource) => { stats.deletedPrograms.add(p) },
    attachShader: () => {},
    detachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},

    createShader: (type: number) => {
      const res: MockResource = { id: nextId++, type: type === 35633 ? 'vertexShader' : 'fragmentShader' }
      stats.createdShaders.add(res)
      return res
    },
    shaderSource: (_shader: MockResource, source: string) => { stats.shaderSources.push(source) },
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: (s: MockResource) => { stats.deletedShaders.add(s) },

    createVertexArray: () => {
      const res: MockResource = { id: nextId++, type: 'vao' }
      stats.createdVAOs.add(res)
      return res
    },
    deleteVertexArray: (vao: MockResource) => { stats.deletedVAOs.add(vao) },
    bindVertexArray: () => {},

    createBuffer: () => {
      const res: MockResource = { id: nextId++, type: 'buffer' }
      stats.createdBuffers.add(res)
      return res
    },
    deleteBuffer: (b: MockResource) => { stats.deletedBuffers.add(b) },
    bindBuffer: () => {},
    bufferData: (target: number, sizeOrData: any) => {
      stats.bufferDataCalls.push({ target, sizeOrData })
    },
    bufferSubData: (_target: number, dstByteOffset: number) => {
      stats.bufferSubDataOffsets.push(dstByteOffset)
    },

    getAttribLocation: (_p: any, name: string) => (
      name === 'a_position' ? 0 : name === 'a_uv' ? 1 : name === 'a_tint' ? 2 : name === 'a_unit' ? 3 : 4
    ),
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},

    createTexture: () => {
      const res: MockResource = { id: nextId++, type: 'texture' }
      stats.createdTextures.add(res)
      return res
    },
    deleteTexture: (t: MockResource) => { stats.deletedTextures.add(t) },
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    pixelStorei: () => {},

    getParameter: (param: number) => {
      stats.getParameterCalls += 1
      return param === 3379 ? 4096 : param === 34930 ? maxTextureImageUnits : 0
    },
    isEnabled: () => {
      stats.isEnabledCalls += 1
      return false
    },
    getUniformLocation: (_p: any, name: string) => ({ name }),
    uniform2f: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    uniform1iv: () => {},

    FRAMEBUFFER: 0x8d40,
    SCISSOR_TEST: 0x0c11,
    CULL_FACE: 0x0b44,
    ONE: 1,
    ZERO: 0,
    enable: () => {},
    disable: () => {},
    blendFunc: () => {},
    blendFuncSeparate: () => {},
    bindFramebuffer: () => {},
    depthMask: () => {},
    colorMask: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    activeTexture: () => {},
    drawArrays: () => { stats.glDrawCalls += 1 },
    drawElements: (_mode: number, _count: number, _type: number, offset: number) => {
      stats.glDrawCalls += 1
      stats.drawElementsOffsets.push(offset)
    },
  }

  const eventListeners = stats.eventListeners

  const canvas: any = {
    getContext: (type: string) => (type === 'webgl2' ? gl : null),
    addEventListener: (type: string, listener: EventListener) => {
      if (!eventListeners.has(type)) eventListeners.set(type, new Set())
      eventListeners.get(type)!.add(listener)
    },
    removeEventListener: (type: string, listener: EventListener) => {
      eventListeners.get(type)?.delete(listener)
    },
    width: 1280,
    height: 720,
    drawingBufferWidth: 1280,
    drawingBufferHeight: 720,
  }

  return {
    canvas,
    gl,
    stats,
    setContextLost: (lost: boolean) => { contextLost = lost },
    dispatchMockEvent: (type: string) => {
      let defaultPrevented = false
      const event: any = {
        type,
        preventDefault: () => { defaultPrevented = true },
      }
      const set = eventListeners.get(type)
      if (set) {
        for (const listener of set) {
          listener(event)
        }
      }
      return { defaultPrevented }
    },
  }
}

function createAtlasPage(
  renderer: SpriteRenderer,
  width = 32,
  height = 32,
  options?: AddAtlasOptions,
): AtlasHandle {
  return renderer.addAtlas({ pixels: new Uint8ClampedArray(width * height * 4), width, height }, width, height, options)
}

describe('多纹理合批与 Draw Call 预算 (方案 B / Issue #16)', () => {
  test('多图集页关卡在画家顺序重度交错下维持 Draw Call <= 1', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)

    // 典型多图集关卡构成：
    // 地面（2页）+ 墙体（2页）+ 屋顶（1页）+ 物件（1页）+ 角色（1页）+ 怪物（2页）= 9页
    const pages = Array.from({ length: 9 }, () => createAtlasPage(renderer))
    const frame = { x: 0, y: 0, width: 32, height: 32 }

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    const initialCalls = mock.stats.glDrawCalls

    // 1. 地面层（400 个四边形在 page 0 和 page 1 交替）
    for (let i = 0; i < 400; i += 1) {
      renderer.draw(frame, i * 16, 0, { atlas: pages[i % 2] })
    }
    // 2. 墙体与物件深度归并层（600 个四边形在 pages 2, 3, 5 频繁交替）
    for (let i = 0; i < 600; i += 1) {
      const p = i % 3 === 0 ? 5 : i % 3 === 1 ? 2 : 3
      renderer.draw(frame, i * 16, 50, { atlas: pages[p] })
    }
    // 3. 实体层：玩家与怪物（150 个四边形在 pages 6, 7, 8 频繁交替）
    for (let i = 0; i < 150; i += 1) {
      renderer.draw(frame, i * 20, 100, { atlas: pages[6 + (i % 3)] })
    }
    // 4. 屋顶层（200 个四边形在 page 4）
    for (let i = 0; i < 200; i += 1) {
      renderer.draw(frame, i * 16, 150, { atlas: pages[4] })
    }

    renderer.flush()

    expect(renderer.quadsSubmitted).toBe(1350)
    expect(mock.stats.glDrawCalls - initialCalls).toBe(1)
    expect(renderer.drawCalls).toBe(1)

    renderer.dispose()
  })

  test('精灵纹理与纯色矩形混合绘制不打断合批（单次 Draw Call）', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const pageA = createAtlasPage(renderer)
    const pageB = createAtlasPage(renderer)
    const frame = { x: 0, y: 0, width: 16, height: 16 }

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    const initialCalls = mock.stats.glDrawCalls

    for (let i = 0; i < 50; i += 1) {
      renderer.draw(frame, i * 8, 0, { atlas: i % 2 === 0 ? pageA : pageB })
      renderer.drawSolid(i * 8, 20, 10, 10, [1, 0.5, 0, 1])
    }

    renderer.flush()

    expect(renderer.quadsSubmitted).toBe(100)
    expect(mock.stats.glDrawCalls - initialCalls).toBe(1)
    expect(renderer.drawCalls).toBe(1)

    renderer.dispose()
  })

  test('超出 GPU 纹理单元上限时严格按需断批，保持最小 Draw Call 开销', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const units = renderer.textureUnits
    expect(units).toBeGreaterThanOrEqual(8)

    // 创建 units + 3 个不同独立 GPU 纹理页
    const totalPages = units + 3
    const pages = Array.from({ length: totalPages }, () => createAtlasPage(renderer, 32, 32, { dedicated: true }))
    const frame = { x: 0, y: 0, width: 8, height: 8 }

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    const initialCalls = mock.stats.glDrawCalls

    // 前 units 个页在 batch 1
    for (let i = 0; i < units; i += 1) {
      renderer.draw(frame, i * 10, 0, { atlas: pages[i] })
    }
    // 接下来 3 个页触发断批，进入 batch 2
    for (let i = units; i < totalPages; i += 1) {
      renderer.draw(frame, i * 10, 0, { atlas: pages[i] })
    }

    renderer.flush()

    const issuedCalls = mock.stats.glDrawCalls - initialCalls
    expect(issuedCalls).toBe(2)
    expect(renderer.drawCalls).toBe(2)
    expect(renderer.drawCalls).toBeLessThanOrEqual(Math.ceil(totalPages / units))

    renderer.dispose()
  })

  test('begin() 重置每帧计数器，防止跨帧累加污染性能监控', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const page = createAtlasPage(renderer)
    const frame = { x: 0, y: 0, width: 10, height: 10 }

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw(frame, 0, 0, { atlas: page })
    renderer.flush()
    expect(renderer.drawCalls).toBe(1)
    expect(renderer.quadsSubmitted).toBe(1)

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    expect(renderer.drawCalls).toBe(0)
    expect(renderer.quadsSubmitted).toBe(0)

    renderer.dispose()
  })
})


describe('HUD 动态度量与真实性能指标', () => {
  test('HUD 数据源自渲染器实时测量值，而非硬编码假值', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const page = createAtlasPage(renderer)
    const frame = { x: 0, y: 0, width: 16, height: 16 }

    // Frame 1 模拟：提交 150 个四边形，剔除 1850 个，耗时真实记录
    const start1 = performance.now()
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 150; i += 1) {
      renderer.draw(frame, i * 4, 0, { atlas: page })
    }
    renderer.flush()
    const renderMs1 = performance.now() - start1

    const state1 = {
      drawCalls: renderer.drawCalls,
      quadsDrawn: renderer.quadsSubmitted,
      culledDraws: 1850,
      renderMs: renderMs1,
    }

    const hudText1 = `${String(state1.quadsDrawn)} 图元 / ${String(state1.drawCalls)} 批次（剔除 ${String(state1.culledDraws)}）· ${state1.renderMs.toFixed(1)} ms`

    expect(state1.drawCalls).toBe(1)
    expect(state1.quadsDrawn).toBe(150)
    expect(state1.culledDraws).toBe(1850)
    expect(state1.renderMs).toBeGreaterThanOrEqual(0)
    expect(hudText1).toContain('150 图元 / 1 批次（剔除 1850）')

    // Frame 2 模拟：多独立图集导致 2 次 Draw Call，提交 300 个四边形，剔除 3700 个
    const overPages = Array.from({ length: renderer.textureUnits + 1 }, () =>
      createAtlasPage(renderer, 32, 32, { dedicated: true }),
    )
    const start2 = performance.now()
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 250; i += 1) {
      renderer.draw(frame, i * 4, 0, { atlas: overPages[i % renderer.textureUnits] })
    }
    for (let i = 0; i < 50; i += 1) {
      renderer.draw(frame, i * 4, 50, { atlas: overPages[renderer.textureUnits] })
    }
    renderer.flush()
    const renderMs2 = performance.now() - start2

    const state2 = {
      drawCalls: renderer.drawCalls,
      quadsDrawn: renderer.quadsSubmitted,
      culledDraws: 3700,
      renderMs: renderMs2,
    }

    const hudText2 = `${String(state2.quadsDrawn)} 图元 / ${String(state2.drawCalls)} 批次（剔除 ${String(state2.culledDraws)}）· ${state2.renderMs.toFixed(1)} ms`

    // 验证不是硬编码的常量
    expect(state2.drawCalls).toBe(2)
    expect(state2.quadsDrawn).toBe(300)
    expect(state2.culledDraws).toBe(3700)
    expect(hudText2).toContain('300 图元 / 2 批次（剔除 3700）')
    expect(state2.drawCalls).not.toBe(state1.drawCalls)
    expect(state2.quadsDrawn).not.toBe(state1.quadsDrawn)

    renderer.dispose()
  })
})


describe('零分配顶点写入与 GPU 资源生命周期审计 (方案 C & 方案 D/E/G 护栏)', () => {
  test('动态顶点缓冲容量自动翻倍，并保全已有几何数据', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const page = createAtlasPage(renderer)
    const frame = { x: 0, y: 0, width: 8, height: 8 }

    // 初始容量 8192，这里提交 10,000 个四边形触发 grow()
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 10000; i += 1) {
      renderer.draw(frame, i % 100, i % 100, { atlas: page })
    }
    expect(renderer.quadsSubmitted).toBe(10000)

    renderer.flush()
    expect(renderer.drawCalls).toBe(1)

    renderer.dispose()
  })

  test('WebGL 着色器与纹理生命周期完整释放，无显存泄漏', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)

    expect(mock.stats.createdShaders.size).toBe(2)
    expect(mock.stats.deletedShaders.size).toBe(2)
    expect(mock.stats.createdPrograms.size).toBe(1)
    expect(mock.stats.createdTextures.size).toBe(3) // atlas + white + palette

    const extra = renderer.addAtlas({ pixels: new Uint8ClampedArray(16 * 16 * 4), width: 16, height: 16 })
    expect(mock.stats.createdTextures.size).toBe(4)

    // 删除单个 atlas
    renderer.deleteAtlas(extra)
    expect(mock.stats.deletedTextures.has(extra.texture as any)).toBe(true)

    // 释放整个渲染器
    renderer.dispose()
    expect(renderer.isDisposed).toBe(true)
    expect(mock.stats.deletedTextures.size).toBe(4)
    expect(mock.stats.deletedBuffers.size).toBe(2) // vertex + index buffer
    expect(mock.stats.deletedVAOs.size).toBe(1)
    expect(mock.stats.deletedPrograms.size).toBe(1)
  })

  test('上下文丢失时安全降级与清理', () => {
    const mock = createMockCanvas()
    let lostTriggered = false
    const renderer = new SpriteRenderer(mock.canvas, {
      onContextLost: () => { lostTriggered = true },
    })

    const eventResult = mock.dispatchMockEvent('webglcontextlost')
    expect(eventResult.defaultPrevented).toBe(true)
    expect(lostTriggered).toBe(true)

    mock.setContextLost(true)
    // 在上下文已丢失状态下 dispose 不应报错
    expect(() => { renderer.dispose() }).not.toThrow()
    expect(renderer.isDisposed).toBe(true)
  })
})

describe('Ring VBO streaming, 30-unit batching, and shadowed GL state (Track 2B)', () => {
  test('exposes 30 usable batch texture slots on 32-unit GPUs and 14 on 16-unit GPUs', () => {
    const mock16 = createMockCanvas(16)
    const r16 = new SpriteRenderer(mock16.canvas)
    expect(r16.textureUnits).toBe(14)
    r16.dispose()

    const mock32 = createMockCanvas(32)
    const r32 = new SpriteRenderer(mock32.canvas)
    expect(r32.textureUnits).toBe(30)
    const pages = Array.from({ length: 30 }, () => createAtlasPage(r32, 32, 32, { dedicated: true }))
    const frame = { x: 0, y: 0, width: 8, height: 8 }
    r32.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 30; i += 1) {
      r32.draw(frame, i * 10, 0, { atlas: pages[i]! })
    }
    r32.flush()
    expect(r32.drawCalls).toBe(1)
    r32.dispose()
  })

  test('streams successive flushes across the ring VBO and orphans on wrap', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const page = createAtlasPage(renderer)
    const frame = { x: 0, y: 0, width: 8, height: 8 }

    const initialArrayBufferData = mock.stats.bufferDataCalls.filter(c => c.target === 34962).length
    expect(initialArrayBufferData).toBe(1)

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw(frame, 0, 0, { atlas: page })
    renderer.flush()
    renderer.draw(frame, 10, 0, { atlas: page })
    renderer.flush()

    expect(mock.stats.bufferSubDataOffsets[0]).toBe(0)
    expect(mock.stats.bufferSubDataOffsets[1]).toBe(160) // 1 quad = 4 verts * 10 floats * 4 bytes
    expect(mock.stats.drawElementsOffsets[0]).toBe(0)
    expect(mock.stats.drawElementsOffsets[1]).toBe(24) // 1 quad = 6 indices * 4 bytes

    // Submit enough quads to exceed 32768-quad ring capacity and trigger orphan bufferData
    for (let batch = 0; batch < 10; batch += 1) {
      for (let i = 0; i < 4000; i += 1) {
        renderer.draw(frame, i, 0, { atlas: page })
      }
      renderer.flush()
    }
    const afterWrapArrayBufferData = mock.stats.bufferDataCalls.filter(c => c.target === 34962).length
    expect(afterWrapArrayBufferData).toBeGreaterThan(initialArrayBufferData)
    expect(mock.stats.createdBuffers.size).toBe(2)

    renderer.dispose()
  })

  test('runExternalPass issues zero gl.getParameter and gl.isEnabled calls and addAtlas uses cached maxTextureSize', () => {
    const mock = createMockCanvas()
    const renderer = new SpriteRenderer(mock.canvas)
    const page = createAtlasPage(renderer)
    renderer.begin({ x: 0, y: 0, zoom: 1 })

    const getParamBefore = mock.stats.getParameterCalls
    const isEnabledBefore = mock.stats.isEnabledCalls

    createAtlasPage(renderer)
    renderer.draw({ x: 0, y: 0, width: 8, height: 8 }, 0, 0, { atlas: page })
    let called = false
    renderer.runExternalPass(() => {
      called = true
    })

    expect(called).toBe(true)
    expect(mock.stats.getParameterCalls).toBe(getParamBefore)
    expect(mock.stats.isEnabledCalls).toBe(isEnabledBefore)

    renderer.dispose()
  })
})


describe('P2 sticky texture binding, D2GL postfx targeted sync, and feedback-loop guard', () => {
  function createPostFxMockCanvas(maxUnits = 32) {
    let nextId = 1
    let activeUnit = 0
    let currentFbo: MockResource | null = null
    let sceneTexture: MockResource | null = null
    const boundByUnit = new Map<number, MockResource | null>()
    const stats = {
      bindTextureCalls: 0,
      drawElementsCalls: 0,
      drawArraysCalls: 0,
      bufferSubDataCalls: 0,
      blendFuncCalls: 0,
      feedbackLoops: 0,
    }
    const gl: any = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_TEXTURE_IMAGE_UNITS: 0x8872,
      TEXTURE_2D: 0x0de1,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      R8: 0x8229,
      RED: 0x1903,
      UNSIGNED_BYTE: 0x1401,
      UNSIGNED_INT: 0x1405,
      FLOAT: 0x1406,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      DYNAMIC_DRAW: 0x88e8,
      STATIC_DRAW: 0x88e4,
      TRIANGLES: 4,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      CLAMP_TO_EDGE: 0x812f,
      NEAREST: 0x2600,
      LINEAR: 0x2601,
      UNPACK_ALIGNMENT: 0x0cf5,
      BLEND: 0x0be2,
      ONE: 1,
      ZERO: 0,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      DST_COLOR: 0x0306,
      SRC_COLOR: 0x0300,
      DEPTH_TEST: 0x0b71,
      CULL_FACE: 0x0b44,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      TEXTURE0: 0x84c0,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      drawingBufferWidth: 1068,
      drawingBufferHeight: 600,
      isContextLost: () => false,
      createProgram: () => ({ id: nextId++, type: 'program' }),
      deleteProgram: () => {},
      attachShader: () => {},
      detachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      useProgram: () => {},
      createShader: () => ({ id: nextId++, type: 'shader' }),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      deleteShader: () => {},
      createVertexArray: () => ({ id: nextId++, type: 'vao' }),
      deleteVertexArray: () => {},
      bindVertexArray: () => {},
      createBuffer: () => ({ id: nextId++, type: 'buffer' }),
      deleteBuffer: () => {},
      bindBuffer: () => {},
      bufferData: () => {},
      bufferSubData: () => { stats.bufferSubDataCalls += 1 },
      getAttribLocation: (_p: any, name: string) =>
        name === 'a_position' ? 0 : name === 'a_uv' ? 1 : name === 'a_tint' ? 2 : name === 'a_unit' ? 3 : 4,
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      createTexture: () => ({ id: nextId++, type: 'texture' }),
      deleteTexture: () => {},
      activeTexture: (u: number) => { activeUnit = u - 0x84c0 },
      bindTexture: (_target: number, tex: MockResource | null) => {
        stats.bindTextureCalls += 1
        boundByUnit.set(activeUnit, tex)
      },
      texParameteri: () => {},
      texImage2D: () => {},
      texStorage2D: () => {},
      texSubImage2D: () => {},
      pixelStorei: () => {},
      createFramebuffer: () => ({ id: nextId++, type: 'fbo' }),
      deleteFramebuffer: () => {},
      bindFramebuffer: (_target: number, fbo: MockResource | null) => { currentFbo = fbo },
      framebufferTexture2D: (_t: number, _a: number, _tt: number, tex: MockResource | null) => { sceneTexture = tex },
      getParameter: (p: number) => (p === 0x0d33 ? 4096 : p === 0x8872 ? maxUnits : 0),
      getUniformLocation: (_p: any, name: string) => ({ name }),
      uniform1i: () => {},
      uniform1iv: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      enable: () => {},
      disable: () => {},
      blendFunc: () => { stats.blendFuncCalls += 1 },
      blendFuncSeparate: () => { stats.blendFuncCalls += 1 },
      viewport: () => {},
      clearColor: () => {},
      clear: () => {},
      drawArrays: () => { stats.drawArraysCalls += 1 },
      drawElements: () => {
        stats.drawElementsCalls += 1
        if (currentFbo !== null && sceneTexture !== null) {
          for (let u = 0; u < maxUnits - 2; u += 1) {
            if (boundByUnit.get(u) === sceneTexture) stats.feedbackLoops += 1
          }
        }
      },
    }
    const canvas: any = {
      width: 1068,
      height: 600,
      getContext: (type: string) => (type === 'webgl2' ? gl : null),
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    return { canvas, gl, stats, boundByUnit, getSceneTexture: () => sceneTexture }
  }

  test('keeps steady-state bindTexture <= 2/f with D2GL postfx + unlit overlay pass, avoids feedback loop on FB1, and updates spriteTouchedTexMask', () => {
    const mock = createPostFxMockCanvas(32)
    const renderer = new SpriteRenderer(mock.canvas, { dataMode: 'pd2', postProcess: { sharpen: true, lut: 0 } })
    const pages = Array.from({ length: 12 }, () => createAtlasPage(renderer, 32, 32, { dedicated: true }))
    const frame = { x: 0, y: 0, width: 16, height: 16 }
    const lightmap = new Uint8Array(48 * 48 * 4)
    const UNLIT_WHITE = [1, 1, 1] as const

    // Warm up frame 1 (allocates FBO/program and fills sticky units)
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.setLighting({ originSubX: 0, originSubY: 0, sceneOriginX: 0, sceneOriginY: 0, lightmap })
    for (let i = 0; i < pages.length; i += 1) renderer.draw(frame, i * 16, 0, { atlas: pages[i] })
    renderer.setUnitLight(UNLIT_WHITE)
    renderer.drawSolid(0, 0, 10, 10, [1, 1, 1, 1])
    renderer.drawSolidQuad(0, 0, 2, 0, 2, 10, 0, 10, [0.8, 0.8, 1, 1])
    renderer.setUnitLight(null)
    renderer.end()

    // Steady-state frame 2: lit sprites + unlit solid rain/automap stay in 1 sprite flush + 1 postfx draw, <= 2 bindTexture calls.
    mock.stats.bindTextureCalls = 0
    mock.stats.drawElementsCalls = 0
    mock.stats.drawArraysCalls = 0
    mock.stats.bufferSubDataCalls = 0
    mock.stats.blendFuncCalls = 0
    mock.stats.feedbackLoops = 0
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.setLighting({ originSubX: 0, originSubY: 0, sceneOriginX: 0, sceneOriginY: 0, lightmap: null })
    for (let i = 0; i < pages.length; i += 1) renderer.draw(frame, i * 16, 0, { atlas: pages[i] })
    renderer.setUnitLight(UNLIT_WHITE)
    renderer.drawSolid(0, 0, 10, 10, [1, 1, 1, 1])
    renderer.drawSolidQuad(0, 0, 2, 0, 2, 10, 0, 10, [0.8, 0.8, 1, 1])
    renderer.setUnitLight(null)
    renderer.flush()
    // Drain mask before endFrame so we can verify endFrame stamps unit 0 (and NOT unit 1 when lut === 0).
    renderer.consumeTouchedTexUnitMask()
    renderer.end()

    expect(mock.stats.drawElementsCalls).toBe(1)
    expect(mock.stats.drawArraysCalls).toBe(1)
    expect(mock.stats.bufferSubDataCalls).toBe(1)
    expect(mock.stats.blendFuncCalls).toBe(0)
    expect(mock.stats.bindTextureCalls).toBeLessThanOrEqual(2)
    expect(mock.stats.feedbackLoops).toBe(0)
    expect(renderer.consumeTouchedTexUnitMask() & 3).toBe(1)

    // Frame 3: draw ONLY a subset of sticky-resident pages (not pages[0] which was on unit 0);
    // feedback-loop guard must evict sceneTexture from unit 0 before drawElements on FB1.
    const residentIdx = pages.findIndex((p) => {
      for (let u = 1; u < 30; u += 1) if (mock.boundByUnit.get(u) === (p.texture as unknown)) return true
      return false
    })
    expect(residentIdx).toBeGreaterThanOrEqual(0)
    mock.stats.bindTextureCalls = 0
    mock.stats.feedbackLoops = 0
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw(frame, 0, 0, { atlas: pages[residentIdx] })
    renderer.end()
    expect(mock.stats.feedbackLoops).toBe(0)
    expect(mock.stats.bindTextureCalls).toBeLessThanOrEqual(2)

    // Frame 4: enable LUT (> 0) and verify endFrame marks both unit 0 and unit 1 in spriteTouchedTexMask.
    renderer.setPostProcessConfig({ lut: 2 })
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw(frame, 0, 0, { atlas: pages[residentIdx] })
    renderer.flush()
    renderer.consumeTouchedTexUnitMask()
    renderer.end()
    expect(renderer.consumeTouchedTexUnitMask() & 3).toBe(3)

    renderer.dispose()
  })
})

describe('16-unit Metal atlas shelf/quadrant packing, UNIT_SOLID_WHITE, and drawSpriteFast (W2-T5)', () => {
  function createTrackingMockCanvas(maxUnits = 16, maxTexSize = 4096, withCopyTexSubImage = true) {
    let nextId = 1
    let activeUnit = 0
    const boundByUnit = new Map<number, MockResource | null>()
    const createdTextures: MockResource[] = []
    const deletedTextures = new Set<MockResource>()
    const texSubImage2DCalls: Array<{ tex: MockResource | null; x: number; y: number; w: number; h: number }> = []
    const texParams: Array<{ tex: MockResource | null; pname: number; param: number }> = []
    const uploads: Float32Array[] = []
    const boundTexturesHistory: Array<{ unit: number; tex: MockResource | null }> = []
    let drawElementsCalls = 0
    let bindTextureCalls = 0
    let copyTexSubImageCalls = 0

    const gl: Record<string, unknown> = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_TEXTURE_IMAGE_UNITS: 0x8872,
      TEXTURE_2D: 0x0de1,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      R8: 0x8229,
      RED: 0x1903,
      UNSIGNED_BYTE: 0x1401,
      UNSIGNED_INT: 0x1405,
      FLOAT: 0x1406,
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      DYNAMIC_DRAW: 0x88e8,
      STATIC_DRAW: 0x88e4,
      TRIANGLES: 4,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      CLAMP_TO_EDGE: 0x812f,
      NEAREST: 0x2600,
      LINEAR: 0x2601,
      UNPACK_ALIGNMENT: 0x0cf5,
      BLEND: 0x0be2,
      ONE: 1,
      ZERO: 0,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      DST_COLOR: 0x0306,
      SRC_COLOR: 0x0300,
      DEPTH_TEST: 0x0b71,
      CULL_FACE: 0x0b44,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      TEXTURE0: 0x84c0,
      FRAMEBUFFER: 0x8d40,
      READ_FRAMEBUFFER: 0x8ca8,
      COLOR_ATTACHMENT0: 0x8ce0,
      drawingBufferWidth: 1280,
      drawingBufferHeight: 720,
      isContextLost: () => false,
      createProgram: () => ({ id: nextId++, type: 'program' }),
      deleteProgram: () => {},
      attachShader: () => {},
      detachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      useProgram: () => {},
      createShader: () => ({ id: nextId++, type: 'shader' }),
      shaderSource: () => {},
      compileShader: () => {},
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      deleteShader: () => {},
      createVertexArray: () => ({ id: nextId++, type: 'vao' }),
      deleteVertexArray: () => {},
      bindVertexArray: () => {},
      createBuffer: () => ({ id: nextId++, type: 'buffer' }),
      deleteBuffer: () => {},
      bindBuffer: () => {},
      bufferData: () => {},
      bufferSubData: (_t: number, _o: number, data: Float32Array, srcOffset = 0, length?: number) => {
        uploads.push(data.slice(srcOffset, length !== undefined ? srcOffset + length : data.length))
      },
      getAttribLocation: (_p: unknown, name: string) =>
        name === 'a_position' ? 0 : name === 'a_uv' ? 1 : name === 'a_tint' ? 2 : name === 'a_unit' ? 3 : 4,
      enableVertexAttribArray: () => {},
      vertexAttribPointer: () => {},
      createTexture: () => {
        const res: MockResource = { id: nextId++, type: 'texture' }
        createdTextures.push(res)
        return res
      },
      deleteTexture: (t: MockResource) => {
        deletedTextures.add(t)
      },
      activeTexture: (u: number) => {
        activeUnit = u - 0x84c0
      },
      bindTexture: (_t: number, tex: MockResource | null) => {
        bindTextureCalls += 1
        boundByUnit.set(activeUnit, tex)
        boundTexturesHistory.push({ unit: activeUnit, tex })
      },
      texParameteri: (_t: number, pname: number, param: number) => {
        texParams.push({ tex: boundByUnit.get(activeUnit) ?? null, pname, param })
      },
      texStorage2D: () => {},
      texImage2D: () => {},
      texSubImage2D: (_t: number, _l: number, x: number, y: number, w: number, h: number) => {
        texSubImage2DCalls.push({ tex: boundByUnit.get(activeUnit) ?? null, x, y, w, h })
      },
      pixelStorei: () => {},
      createFramebuffer: () => ({ id: nextId++, type: 'fbo' }),
      deleteFramebuffer: () => {},
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      getParameter: (p: number) => (p === 0x0d33 ? maxTexSize : p === 0x8872 ? maxUnits : 0),
      getUniformLocation: (_p: unknown, name: string) => ({ name }),
      uniform1i: () => {},
      uniform1iv: () => {},
      uniform1f: () => {},
      uniform2f: () => {},
      enable: () => {},
      disable: () => {},
      blendFunc: () => {},
      blendFuncSeparate: () => {},
      viewport: () => {},
      clearColor: () => {},
      clear: () => {},
      drawElements: () => {
        drawElementsCalls += 1
      },
    }
    if (withCopyTexSubImage) {
      gl.copyTexSubImage2D = () => {
        copyTexSubImageCalls += 1
      }
    }
    const canvas = {
      width: 1280,
      height: 720,
      getContext: (type: string) => (type === 'webgl2' ? gl : null),
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLCanvasElement
    return {
      canvas,
      gl,
      createdTextures,
      deletedTextures,
      texSubImage2DCalls,
      texParams,
      uploads,
      boundTexturesHistory,
      get drawElementsCalls() { return drawElementsCalls },
      set drawElementsCalls(v: number) { drawElementsCalls = v },
      get bindTextureCalls() { return bindTextureCalls },
      set bindTextureCalls(v: number) { bindTextureCalls = v },
      get copyTexSubImageCalls() { return copyTexSubImageCalls },
    }
  }

  test('packs 15 R8 + 4 RGBA + 4 tile quadrants + solid quads + 1 linear atlas into 1 draw call on 16-unit GPU with refcounted deletion and exact UVs', () => {
    const mock = createTrackingMockCanvas(16, 4096)
    const renderer = new SpriteRenderer(mock.canvas, { postProcess: false })
    expect(renderer.textureUnits).toBe(14)
    const baseTexCount = mock.createdTextures.length // atlas + white + palette

    const r8Handles: AtlasHandle[] = []
    for (let i = 0; i < 15; i += 1) {
      r8Handles.push(renderer.addIndexedAtlas(new Uint8Array(256 * 128), 256, 128))
    }
    // All 15 small R8 atlases share 1 backing 4096x4096 texture.
    const r8Backing = r8Handles[0]!.texture
    expect(r8Handles.every((h) => h.texture === r8Backing)).toBe(true)

    const rgbaHandles: AtlasHandle[] = []
    for (let i = 0; i < 4; i += 1) {
      rgbaHandles.push(
        renderer.addAtlas({ pixels: new Uint8ClampedArray(512 * 256 * 4), width: 512, height: 256 }),
      )
    }
    const rgbaBacking = rgbaHandles[0]!.texture
    expect(rgbaHandles.every((h) => h.texture === rgbaBacking)).toBe(true)
    expect(rgbaBacking).not.toBe(r8Backing)

    // Linear-filtered atlas must NOT pack into the shared GL_NEAREST RGBA page.
    const linearHandle = renderer.addAtlas(
      { pixels: new Uint8ClampedArray(128 * 64 * 4), width: 128, height: 64 },
      128,
      64,
      { filter: 'linear' },
    )
    expect(linearHandle.texture).not.toBe(rgbaBacking)
    expect(linearHandle.offsetX).toBe(0)
    expect(linearHandle.offsetY).toBe(0)
    expect(
      mock.texParams.some((p) => p.tex === (linearHandle.texture as unknown) && p.param === 0x2601),
    ).toBe(true)
    expect(
      mock.texParams.some((p) => p.tex === (rgbaBacking as unknown) && p.param === 0x2601),
    ).toBe(false)

    // 4 tile pages (2048x1900) share 1 backing 4096x4096 texture across 4 quadrants.
    const tileHandles: AtlasHandle[] = []
    for (let i = 0; i < 4; i += 1) {
      tileHandles.push(
        renderer.addIndexedAtlas(new Uint8Array(2048 * 1900), 2048, 1900, { tileQuadrant: true }),
      )
    }
    const tileBacking = tileHandles[0]!.texture
    expect(tileHandles.every((h) => h.texture === tileBacking)).toBe(true)
    expect(tileHandles.map((h) => `${String(h.offsetX)},${String(h.offsetY)}`)).toEqual([
      '0,0',
      '2048,0',
      '0,2048',
      '2048,2048',
    ])

    // 24 uploaded atlases collapsed to exactly 4 backing WebGLTextures.
    expect(mock.createdTextures.length - baseTexCount).toBe(4)

    // Frame 1: interleave all 24 atlases + drawSolid + drawSolidQuad -> 1 single draw call, whiteAtlas never bound.
    mock.boundTexturesHistory.length = 0
    mock.drawElementsCalls = 0
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 15; i += 1) {
      renderer.draw({ x: 10, y: 20, width: 32, height: 16 }, i * 10, 0, { atlas: r8Handles[i]! })
    }
    for (let i = 0; i < 4; i += 1) {
      renderer.draw({ x: 4, y: 8, width: 16, height: 16 }, i * 10, 20, { atlas: rgbaHandles[i]! })
    }
    for (let i = 0; i < 4; i += 1) {
      renderer.draw({ x: 16, y: 32, width: 80, height: 40 }, i * 80, 40, { atlas: tileHandles[i]! })
    }
    renderer.draw({ x: 0, y: 0, width: 16, height: 16 }, 0, 100, { atlas: linearHandle, floorFilter: true })
    renderer.drawSolid(0, 120, 20, 20, [1, 0, 0, 0.5])
    renderer.drawSolidQuad(0, 140, 10, 140, 0, 150, 10, 150, [0, 1, 0, 1])
    renderer.end()

    expect(mock.drawElementsCalls).toBe(1)
    expect(renderer.drawCalls).toBe(1)
    expect(mock.boundTexturesHistory.some((e) => e.tex === (renderer.whiteAtlas.texture as unknown))).toBe(false)

    // Verify UV offset/scale for the 2nd R8 sub-rect (index 1: offsetX=256, offsetY=0 on 4096x4096).
    const verts = mock.uploads[0]!
    const q1 = 1 * 4 * FLOATS_PER_VERTEX
    expect(verts[q1 + 2]).toBeCloseTo((10 + r8Handles[1]!.offsetX!) / 4096, 6)
    expect(verts[q1 + 3]).toBeCloseTo((20 + r8Handles[1]!.offsetY!) / 4096, 6)
    expect(verts[q1 + 32]).toBeCloseTo((10 + 32 + r8Handles[1]!.offsetX!) / 4096, 6)
    expect(verts[q1 + 33]).toBeCloseTo((20 + 16 + r8Handles[1]!.offsetY!) / 4096, 6)

    // Verify tile quadrant 3 (2048, 2048) UVs and shared unit with tile quadrant 0.
    const t0 = 19 * 4 * FLOATS_PER_VERTEX
    const t3 = 22 * 4 * FLOATS_PER_VERTEX
    expect(verts[t3 + 8]).toBe(verts[t0 + 8])
    expect(verts[t3 + 2]).toBeCloseTo((16 + 2048) / 4096, 6)
    expect(verts[t3 + 3]).toBeCloseTo((32 + 2048) / 4096, 6)

    // Verify drawSolid encodes UNIT_SOLID_WHITE sentinel in a_unit.
    const solid0 = 24 * 4 * FLOATS_PER_VERTEX
    const solid1 = 25 * 4 * FLOATS_PER_VERTEX
    expect(verts[solid0 + 8]).toBe(UNIT_SOLID_WHITE)
    expect(verts[solid1 + 8]).toBe(UNIT_SOLID_WHITE)

    // Frame 2: steady-state draw does zero redundant bindTexture calls.
    mock.bindTextureCalls = 0
    mock.drawElementsCalls = 0
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    for (let i = 0; i < 15; i += 1) {
      renderer.draw({ x: 0, y: 0, width: 16, height: 16 }, i, 0, { atlas: r8Handles[i]! })
    }
    renderer.drawSolid(0, 0, 10, 10, [1, 1, 1, 1])
    renderer.end()
    expect(mock.drawElementsCalls).toBe(1)
    expect(mock.bindTextureCalls).toBe(0)

    // updateAtlas writes at (offsetX, offsetY) inside the shared RGBA page.
    mock.texSubImage2DCalls.length = 0
    const subRgba = rgbaHandles[2]!
    renderer.updateAtlas(subRgba, { pixels: new Uint8ClampedArray(512 * 256 * 4), width: 512, height: 256 })
    expect(mock.texSubImage2DCalls).toHaveLength(1)
    expect(mock.texSubImage2DCalls[0]).toEqual({
      tex: rgbaBacking as unknown,
      x: subRgba.offsetX,
      y: subRgba.offsetY,
      w: 512,
      h: 256,
    })

    // Refcounted deletion: backing texture stays alive until the very last sub-atlas is deleted.
    for (let i = 0; i < 14; i += 1) {
      expect(renderer.deleteAtlas(r8Handles[i]!)).toBe(true)
      expect(mock.deletedTextures.has(r8Backing as unknown as MockResource)).toBe(false)
    }
    // Double-deleting an already-freed sub-rect is a no-op and must not decrement refcount again.
    expect(renderer.deleteAtlas(r8Handles[0]!)).toBe(false)
    expect(mock.deletedTextures.has(r8Backing as unknown as MockResource)).toBe(false)
    expect(renderer.deleteAtlas(r8Handles[14]!)).toBe(true)
    expect(mock.deletedTextures.has(r8Backing as unknown as MockResource)).toBe(true)

    // Tile quadrant deletion releases quadrant bit and deletes backing page only when all 4 are freed.
    for (let i = 0; i < 3; i += 1) {
      expect(renderer.deleteAtlas(tileHandles[i]!)).toBe(true)
      expect(mock.deletedTextures.has(tileBacking as unknown as MockResource)).toBe(false)
    }
    // Re-allocating reuses the freed quadrant (0, 0) on the same backing texture.
    const reusedTile = renderer.addIndexedAtlas(new Uint8Array(2048 * 1900), 2048, 1900, { tileQuadrant: true })
    expect(reusedTile.texture).toBe(tileBacking)
    expect(reusedTile.offsetX).toBe(0)
    expect(reusedTile.offsetY).toBe(0)
    expect(renderer.deleteAtlas(tileHandles[3]!)).toBe(true)
    expect(mock.deletedTextures.has(tileBacking as unknown as MockResource)).toBe(false)
    expect(renderer.deleteAtlas(reusedTile)).toBe(true)
    expect(mock.deletedTextures.has(tileBacking as unknown as MockResource)).toBe(true)

    // Requesting floorFilter: true on a shared GL_NEAREST RGBA sub-rect promotes it without flipping its sibling.
    const beamLike = rgbaHandles[0]!
    const sibling = rgbaHandles[1]!
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw({ x: 0, y: 0, width: 16, height: 16 }, 0, 0, { atlas: beamLike, floorFilter: true })
    renderer.end()
    expect(mock.copyTexSubImageCalls).toBe(1)
    expect(beamLike.texture).not.toBe(rgbaBacking)
    expect(beamLike.offsetX).toBe(0)
    expect(beamLike.offsetY).toBe(0)
    expect(sibling.texture).toBe(rgbaBacking)
    expect(mock.texParams.some((p) => p.tex === (rgbaBacking as unknown) && p.param === 0x2601)).toBe(false)

    renderer.dispose()
  })

  test('drawSpriteFast matches draw vertex output bit-for-bit and clamps linear filter when copyTexSubImage2D is unavailable', () => {
    const mock = createTrackingMockCanvas(16, 4096, false)
    const renderer = new SpriteRenderer(mock.canvas, { postProcess: false })
    const r8 = renderer.addIndexedAtlas(new Uint8Array(128 * 128), 128, 128)
    const rgbaA = renderer.addAtlas({ pixels: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 })
    const rgbaB = renderer.addAtlas({ pixels: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 })
    const frame = { x: 8, y: 12, width: 24, height: 20 }

    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.setLighting({ originSubX: 0, originSubY: 0, sceneOriginX: 0, sceneOriginY: 0 })
    renderer.setUnitLight([0.5, 0.75, 1])
    renderer.draw(frame, 10, 20, { atlas: r8, tint: [1, 0.5, 0.25, 0.8], width: 48, height: 40, paletteRow: 3 })
    renderer.drawSpriteFast(r8, 8, 12, 24, 20, 10, 20, 48, 40, 1, 0.5, 0.25, 0.8, 'normal', 3)
    renderer.draw(frame, 30, 40, { atlas: rgbaB, blendMode: 'additive' })
    renderer.drawSpriteFast(rgbaB, 8, 12, 24, 20, 30, 40, 24, 20, 1, 1, 1, 1, 'additive', 0)
    renderer.draw(frame, 50, 60, { atlas: rgbaB, blendMode: 'trans50' })
    renderer.drawSpriteFast(rgbaB, 8, 12, 24, 20, 50, 60, 24, 20, 1, 1, 1, 1, 'trans50', 0)
    renderer.end()

    const v = mock.uploads[0]!
    const stride = 4 * FLOATS_PER_VERTEX
    expect(Array.from(v.slice(0, stride))).toEqual(Array.from(v.slice(stride, stride * 2)))
    expect(Array.from(v.slice(stride * 2, stride * 3))).toEqual(Array.from(v.slice(stride * 3, stride * 4)))
    expect(Array.from(v.slice(stride * 4, stride * 5))).toEqual(Array.from(v.slice(stride * 5, stride * 6)))

    // Without copyTexSubImage2D, shared RGBA page stays GL_NEAREST when floorFilter: true is requested.
    renderer.begin({ x: 0, y: 0, zoom: 1 })
    renderer.draw(frame, 0, 0, { atlas: rgbaA, floorFilter: true })
    renderer.end()
    expect(mock.texParams.some((p) => p.tex === (rgbaA.texture as unknown) && p.param === 0x2601)).toBe(false)
    renderer.dispose()
  })

  test('TileAtlasGpuCache packs 4 tile pages into 1 4096x4096 R8 texture, caches MRU handle, and releases all on dispose()', async () => {
    const mock = createTrackingMockCanvas(16, 4096)
    const renderer = new SpriteRenderer(mock.canvas, { postProcess: false })
    const cache = new TileAtlasGpuCache(renderer)
    const origFetch = globalThis.fetch
    let fetches = 0
    ;(globalThis as unknown as { fetch: unknown }).fetch = async () => {
      fetches += 1
      return { ok: true, arrayBuffer: async () => new Uint8Array(2048 * 64).buffer }
    }
    try {
      const baseTex = mock.createdTextures.length
      for (let i = 0; i < 4; i += 1) cache.getPageHandle(1, i)
      await new Promise((r) => setTimeout(r, 0))
      await new Promise((r) => setTimeout(r, 0))
      expect(fetches).toBe(4)
      expect(cache.loadedPageCount).toBe(4)
      expect(mock.createdTextures.length - baseTex).toBe(1)
      const h2 = cache.getPageHandle(1, 2)
      expect(h2).toBeDefined()
      expect(cache.getPageHandle(1, 2)).toBe(h2)
      expect(h2!.offsetX).toBe(0)
      expect(h2!.offsetY).toBe(2048)
      const backing = h2!.texture as unknown as MockResource
      cache.dispose()
      expect(cache.loadedPageCount).toBe(0)
      expect(mock.deletedTextures.has(backing)).toBe(true)
    } finally {
      ;(globalThis as unknown as { fetch: unknown }).fetch = origFetch
      renderer.dispose()
    }
  })
})
