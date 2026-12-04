// ============================================================
//  VOXEL TERRAIN — 创世大陆
//
//  世界尺寸由下方 SIZE / HEIGHT / CELL 决定，格数是它们算出来的，
//  本注释不写具体数字 —— 数字写在两处必然有一处过期。
//
//  底座铺在 y=0，向上是建造空间。
// ============================================================
//  总原则：建造链路里不出现 AI。
//
//  纯计算的事（图片每格取什么颜色、把建筑平移多少格）用代码做，
//  零 token 且不会错。需要判断的事（"放哪好看"、"要一座哥特教堂"）
//  才交给 AI。分界线只有一条：能不能用确定的算式回答。
//
// ============================================================
//
//  改之前先读这四条：
//
//  1. 相机固定方向和俯角，只允许推拉（滚轮改距离）。
//     和海洋/草地共用同一地平线，看起来才是同一个世界。
//     相机不监听鼠标，也不会和界面抢 pointer-events。
//
//  2. 底座是一整块平面，砖缝在片元着色器里用 fract() 算。
//     逐块做几何会炸；片元里算只要几行，而且远处的密纹正好是纵深感的来源。
//
//  3. 光照必须用主世界传进来的值（太阳方向/颜色/天空色），
//     不自己发明，否则方块和海/草会像两个世界贴在一起。
//
//  4. 材质是 39 种（0-31 颜色 + 32-38 质感），改它要同时改四处：
//     着色器 palette()、MATERIALS、index.js 的 CUBE_PALETTE、client 的 IMG_PALETTE。
//     四处顺序必须一致——材质号是它们之间的公共契约。
//
//  重入保护：宿主可能把 <script> 重新插回页面，包 IIFE + 自杀旧实例。
// ============================================================
;(function () {
  'use strict'

  // ---- 重入保护：上一份实例先自杀 ----
  if (window.__voxelPass && typeof window.__voxelPass.dispose === 'function') {
    try { window.__voxelPass.dispose() } catch (error) { /* 上一份已经没了 */ }
  }
  window.__voxelPass = null

  // ============================================================
  //  一、世界参数
  // ============================================================
  // 底座尺寸取满海洋直径，整片海面都是可建区域。
  //
  // 面积变大不增加开销：底座是一个大 quad + 片元里算砖缝，永远 6 个顶点。
  // 分桶数量会涨，但空桶在 draw 里直接跳过；真实开销只取决于
  // 你实际建了多少方块，由 MAX_VOXELS 兜底。
  const SIZE = 420         // 米，X 和 Z 同宽

  // 向上留的建造高度。图片是竖着挂的，高度直接受 Y 轴格数限制：
  // 64 米 = 128 格，一张图最高能做到 128 格，细节才够。
  // 相机不受影响（CAM_BASE_EYE 是固定值，不读 HEIGHT）。
  const HEIGHT = 64        // 米

  // 格子大小。改这一个数，格数 / 桶数 / 上限全部自动派生。
  // 取 0.5 是为了在同样面积里放更多建筑；代价是方块数翻倍，
  // 但建造由代码完成，不受人工点击速度限制。
  const CELL = 0.5         // 米/格

  // 底座铺在 y=0 平面，中心在原点。相机从 +Z 方向看过来。
  const HALF = SIZE * 0.5

  // 固定主视角：和海洋/草地同一套取景逻辑，只是站得更高更远，
  // 为的是能同时看到底板的近边和远边。
  //   俯角 ≈ 15°，FOV 55° → 地平线落在屏幕约 27%（和主世界一致）
  // 【相机距离可调，方向/俯角固定】
  // 滚轮只改 dist，不动 eye 的方向 —— 所以看得更近/更远，但不会转视角，
  // 相机不接受拖拽，所以不存在「拖不动」和「转到背面看见破绽」这两类问题。
  const CAM_BASE_EYE = [0, 14, 52]
  const CAM_TARGET = [0, 0, 0]
  const CAM_DIST_MIN = 12       // 最近：贴到胸前看一块砖
  // 最远：世界是 SIZE 米见方（420），160 只够看中间一小块，
  // 玩家拉到底也看不到整块大陆。按对角线留余量取 900 ——
  // 俯角 15° 下，900 的斜距能把这整片地板收进 55° 的竖直视野。
  const CAM_DIST_MAX = 900
  const CAM_DIST_DEFAULT = 54

  // 由 BASE_EYE 反推出的俯角（不随缩放变化），用于按 dist 反算 camera eye。
  //   pitch = atan2(eyeY - tgtY, 水平距离)
  const BASE_DX = CAM_BASE_EYE[0] - CAM_TARGET[0]
  const BASE_DY = CAM_BASE_EYE[1] - CAM_TARGET[1]
  const BASE_DZ = CAM_BASE_EYE[2] - CAM_TARGET[2]
  const BASE_R = Math.hypot(BASE_DX, BASE_DZ)          // 水平距离 = 52
  const BASE_PITCH = Math.atan2(BASE_DY, BASE_R)       // 俯角
  const BASE_LEN = Math.hypot(BASE_R, BASE_DY)         // 斜距

  let camDist = CAM_DIST_DEFAULT

  // 网格显示开关（默认开）。关掉后：外框线不画、砖缝不画 —— 底座还是那块地板。
  // 「看建筑」时玩家常要这个：辅助线会干扰判断形体。
  let showGrid = true

  // ============================================================
  //  二、状态
  // ============================================================
  let gl = null
  let ready = false
  // 【整个创世大陆的开关】
  // false = 这一层完全不存在（连底座带方块都不画，也不接管相机）
  let visible = false
  // 两个子开关：底座（大陆本身）和方块（建筑）
  //   只关底座 → 建筑悬在海面/草地上（降临效果）
  //   只关建筑 → 只剩空工地
  //   两个都关 → 整体也不算了（见 setPart）
  let showPlate = true
  let showBuild = true
  let disposed = false

  // 底座（平面）
  let groundVao = null
  let groundVbo = null
  let groundProg = null
  let uVP = null
  // 最后一帧的相机信息，供拾取用（客户端点击时不在 render 循环里，
  // 拿不到当帧的 cam，只能记住上一帧的）
  let lastVpInv = null
  let lastW = 1
  let lastH = 1
  let uEye = null
  let uSunDir = null
  let uSunColor = null
  let uSkyTop = null
  let uSkyHorizon = null
  let uFog = null
  let uTime = null
  let uGridOn = null

  // ============================================================
  //  三、着色器
  // ============================================================
  // 注意：GLSL 注释必须是纯 ASCII，且不能有反引号 —— 两者都会让编译失败。

  // 底座顶点：只传世界 XZ，Y 恒为 0。
  const VS_GROUND = `#version 300 es
precision highp float;
in vec2 aXZ;
uniform mat4 uViewProj;
out vec2 vXZ;
out vec3 vWorld;
void main() {
  vXZ = aXZ;
  vWorld = vec3(aXZ.x, 0.0, aXZ.y);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`

  // 底座片元：白玉砖。
  // 砖缝用两套周期互质的网格叠出来，避免「整块板子一个方向重复」的假感。
  const FS_GROUND = `#version 300 es
precision highp float;

in vec2 vXZ;
in vec3 vWorld;

uniform vec3  uEye;
uniform vec3  uSunDir;
uniform vec3  uSunColor;
uniform vec3  uSkyTop;
uniform vec3  uSkyHorizon;
uniform float uFog;
uniform float uTime;
uniform float uGridOn;

out vec4 o;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  // ---- 1. Brick seams ----
  // In cell space, distance to the nearest edge. Below seam width = seam.
  vec2 cell = vXZ / 1.0;
  vec2 g = fract(cell);
  vec2 dEdge = min(g, 1.0 - g);
  float seamDist = min(dEdge.x, dEdge.y);

  // Seam width 0.035 m. fwidth keeps it from collapsing to one pixel
  // far away, where every cell would otherwise smear into flat grey.
  float w = max(fwidth(cell.x), fwidth(cell.y));
  float seamW = mix(0.035, 0.5, clamp(w * 2.0, 0.0, 1.0));
  float seam = 1.0 - smoothstep(0.0, seamW, seamDist);

  // ---- 2. Per-brick tonal variation ----
  // White jade is not pure white; a little depth between bricks
  // keeps the slab from reading as a sheet of plastic.
  float brick = hash21(floor(cell));
  vec3 base = vec3(0.93, 0.925, 0.90) * (0.94 + brick * 0.08);

  // ---- 3. Surface micro relief ----
  // Two sine layers, no texture fetch.
  float n = sin(vWorld.x * 3.7) * sin(vWorld.z * 4.3) * 0.5
          + sin(vWorld.x * 11.0 + 1.7) * sin(vWorld.z * 9.0) * 0.25;
  base *= 1.0 + n * 0.012;

  // ---- 4. Lighting: read the main world sun, invent nothing ----
  // The slab is horizontal, normal is always (0,1,0), so the diffuse term
  // is just the sun direction y component.
  float ndl = max(uSunDir.y, 0.0);
  vec3 sun = uSunColor * (0.35 + 0.65 * ndl);
  vec3 sky = mix(uSkyHorizon, uSkyTop, 0.85) * 0.55;
  vec3 col = base * (sun + sky);

  // ---- 5. Seams darkened ----
  // uGridOn gates the seams so the same shader serves both grid modes.
  col = mix(col, col * 0.55, seam * uGridOn);

  // ---- 6. Distance fog: same fog amount as the main world ----
  float dist = length(vWorld - uEye);
  float fogF = smoothstep(60.0, 190.0, dist) * (0.55 + uFog * 0.45);
  col = mix(col, uSkyHorizon, fogF);

  o = vec4(col, 1.0);
}`

  // ============================================================
  //  四、几何
  // ============================================================
  // 底座：只要两个三角形（一个大 quad），砖缝全在片元里算。
  function buildGround() {
    return new Float32Array([
      -HALF, -HALF,
       HALF, -HALF,
      -HALF,  HALF,
      -HALF,  HALF,
       HALF, -HALF,
       HALF,  HALF,
    ])
  }

  // ============================================================
  //  五、GL 资源
  // ============================================================
  function compile(type, source, tag) {
    const s = gl.createShader(type)
    gl.shaderSource(s, source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s)
      gl.deleteShader(s)
      throw new Error('[voxel-terrain] ' + tag + ' compile failed: ' + log)
    }
    return s
  }

  function link(vsSrc, fsSrc, tag) {
    const vs = compile(gl.VERTEX_SHADER, vsSrc, tag + '.vert')
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc, tag + '.frag')
    const p = gl.createProgram()
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p)
      gl.deleteProgram(p)
      throw new Error('[voxel-terrain] ' + tag + ' link failed: ' + log)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return p
  }

  function init(glCtx) {
    if (ready) return true
    if (!glCtx) return false
    gl = glCtx

    try {
      groundProg = link(VS_GROUND, FS_GROUND, 'ground')
    } catch (error) {
      console.warn(error && error.message ? error.message : error)
      groundProg = null
      return false
    }

    // ---- 底座 VAO ----
    const gData = buildGround()
    groundVao = gl.createVertexArray()
    groundVbo = gl.createBuffer()
    gl.bindVertexArray(groundVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, groundVbo)
    gl.bufferData(gl.ARRAY_BUFFER, gData, gl.STATIC_DRAW)
    const aXZ = gl.getAttribLocation(groundProg, 'aXZ')
    gl.enableVertexAttribArray(aXZ)
    gl.vertexAttribPointer(aXZ, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)

    uVP = gl.getUniformLocation(groundProg, 'uViewProj')
    uEye = gl.getUniformLocation(groundProg, 'uEye')
    uSunDir = gl.getUniformLocation(groundProg, 'uSunDir')
    uSunColor = gl.getUniformLocation(groundProg, 'uSunColor')
    uSkyTop = gl.getUniformLocation(groundProg, 'uSkyTop')
    uSkyHorizon = gl.getUniformLocation(groundProg, 'uSkyHorizon')
    uFog = gl.getUniformLocation(groundProg, 'uFog')
    uTime = gl.getUniformLocation(groundProg, 'uTime')
    uGridOn = gl.getUniformLocation(groundProg, 'uGridOn')

    // 方块系统的 GL 资源。它挂了不影响底座和网格（各自独立）。
    try {
      buildVoxelGL()
    } catch (error) {
      console.warn('[voxel-terrain] voxel GL init failed, voxels disabled', error)
      voxProg = null
    }

    ready = true
    return true
  }

  // ============================================================
  //  六、方块系统：格子存储 + 分桶 + 实例化渲染
  // ============================================================
  // 改之前先读：
  //  1. 每块开销是第一约束 —— 用整数键 Map（key = (x*GRID_Y+y)*GRID_Z+z），
  //     字符串键几万块时慢 3~5 倍。
  //  2. 分桶（XZ 切 16 米，6x6=36 桶）：改一块只重建它所在那个桶。
  //  3. 脏标记：没修改就一帧都不重建。
  //  4. 内部面剔除：邻居有方块的面不生成（6 万块只有约 9 千块进 GPU）。
  //  5. 背面剔除交给调用方开 CULL_FACE —— 空心建筑靠它省一半面。

  // ---- 世界格坐标 ----
  //
  // 【米 和 格 是两件事，不能混】
  //   世界物理尺寸：SIZE 米 × SIZE 米 × HEIGHT 米
  //   格子大小：    CELL 米
  //   格坐标范围：  格数 = 米数 / CELL
  //
  // 改 SIZE 或 CELL 只需要动那一个数，格数、桶数、上限全部自动派生。
  // 这里不写具体格数 —— 写了就会和上面的常量脱节。
  const GRID_X = Math.round(SIZE / CELL)
  const GRID_Y = Math.round(HEIGHT / CELL)
  const GRID_Z = Math.round(SIZE / CELL)

  // 全局硬上限。
  // 1 米格时 20 万够用；0.5 米格下格位总数是 236 万，
  // 提到 50 万 —— 够建好几栋大楼，又不会一次吃光内存。
  const MAX_VOXELS = 500000

  // 桶：按【米】切，不按格切。
  // 桶宽固定 16 米，所以每个桶装的格数会随 CELL 变（0.5 米格时每桶 32×32×64 格）。
  // 这样桶的物理尺寸恒定，分桶策略不随精度变化。
  const BUCKET_M = 16                                                     // 桶宽（米）
  const BUCKET_CELLS = Math.round(BUCKET_M / CELL)                        // 32 格
  const BUCKET_N = Math.round(SIZE / BUCKET_M)                            // 6
  const BUCKET_COUNT = BUCKET_N * BUCKET_N                                // 36
  const BUCKET_CAP = BUCKET_CELLS * GRID_Y * BUCKET_CELLS                 // 65536 格位/桶

  // 整数键
  // 坐标是否在世界内。
  function inBounds(x, y, z) {
    return x >= 0 && x < GRID_X && y >= 0 && y < GRID_Y && z >= 0 && z < GRID_Z
  }

  function vkey(x, y, z) {
    return (x * GRID_Y + y) * GRID_Z + z
  }
  // 桶编号（只按 XZ）
  function bucketOf(x, z) {
    return Math.floor(x / BUCKET_CELLS) + Math.floor(z / BUCKET_CELLS) * BUCKET_N
  }

  // 主存储：key → colorIdx（0..3）
  const voxels = new Map()
  // 建筑归属：buildId → Set<key>
  const buildings = new Map()

  // ============================================================
  //  建筑旋转表
  // ============================================================
  // 【为什么单独一张表，不改 buildings 的结构】
  // buildings 是 Map<buildId, Set<vkey>>，全文件有 21 处引用。
  // 想给它加旋转属性，就得把它改成 Map<buildId, {cells, rotY}>，
  // 21 处都要跟着改 —— 一次改这么散，必出错。
  //
  // 所以另开一张表：buildId -> 0 | 90 | 180 | 270。
  // 只有「渲染」和「拾取」需要查它，其他地方完全不用知道旋转的存在。
  //
  // 只允许 90 的倍数：方块是方的，转 45° 会露缝、方块变菱形，
  // 那就不像方块世界了。90° 一档是完美的 —— 转完还是整齐的方阵。
  const ROT_STEP = 90
  const buildingRot = new Map()   // buildId -> 0 | 90 | 180 | 270
  // 反查表：vkey -> buildId。
  // rebuildBucket 遍历的是全局 voxels，它不知道一块属于哪栋楼；
  // 要应用旋转就必须能反查。多存一张 Map 的代价远小于遍历 buildings。
  const voxelOwner = new Map()
  // 每栋建筑固定的旋转锚点（浮点，包围盒中心的原始位置）。
  // 第一次旋转时登记，之后每次都对齐到它 —— 这样误差不累积。
  const buildingAnchor = new Map()

  function normalizeRot(deg) {
    const n = Number(deg)
    if (!Number.isFinite(n)) return 0
    return ((Math.round(n / ROT_STEP) * ROT_STEP) % 360 + 360) % 360
  }

  function getBuildingRot(buildId) {
    return buildingRot.get(buildId) || 0
  }

  // 绕竖直轴旋转 90° 的倍数：先把点相对 pivot 化，转完再加回去。
  // 90° 的旋转矩阵是整数运算，取整无损 —— 这也是只允许 90° 倍数的原因之一。
  function rotateAroundPivot(x, z, pivot, deg) {
    const d = normalizeRot(deg)
    if (d === 0) return [Math.round(x), Math.round(z)]
    const dx = x - pivot[0]
    const dz = z - pivot[2]
    let rx, rz
    if (d === 90) { rx = pivot[0] - dz; rz = pivot[2] + dx }
    else if (d === 180) { rx = pivot[0] - dx; rz = pivot[2] - dz }
    else if (d === 270) { rx = pivot[0] + dz; rz = pivot[2] - dx }
    else return [Math.round(x), Math.round(z)]
    // 浮点中心 + 90° 时结果一定是整数（因为 dx/dz 的 .5 会互相抵消），
    // 但浮点加法可能有 0.9999 这种误差，统一 round 一次。
    return [Math.round(rx), Math.round(rz)]
  }

  // ---- 统一的包围盒计算（带缓存）----
  // 所有需要包围盒的地方都走这里，包括旋转轴、快照锚点、拾取范围和收纳。
  // 分散在多处各算一遍时，漏改一处就会读到过期的值。
  //
  // 现在只有这一份，结果缓存在 boundsCache。
  // 任何改动建筑方块的操作（setVoxel / removeVoxel / setBuildingRot /
  // setBuildingOffset）都必须调 invalidateBounds(buildId)。
  const boundsCache = new Map()

  function invalidateBounds(buildId) {
    boundsCache.delete(buildId)
  }

  function boundsOf(buildId) {
    if (boundsCache.has(buildId)) return boundsCache.get(buildId)
    const set = buildings.get(buildId)
    if (!set || !set.size) { boundsCache.set(buildId, null); return null }
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    eachCell(set, (x, y, z) => {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    })
    const b = {
      minX, maxX, minY, maxY, minZ, maxZ,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      cz: (minZ + maxZ) / 2,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      d: maxZ - minZ + 1,
    }
    boundsCache.set(buildId, b)
    return b
  }
  function setBuildingRot(buildId, deg) {
    if (!buildings.has(buildId)) return { ok: false, error: 'no such building' }
    const set = buildings.get(buildId)
    if (!set || !set.size) return { ok: false, error: 'empty building' }

    const before = getBuildingRot(buildId)
    const target = normalizeRot(deg)
    let delta = target - before
    if (delta === 0) return { ok: true, rotY: target, from: before, changed: false }
    if (delta < 0) delta += 360

    // 1. 包围盒中心当旋转轴（浮点，不取整）
    // 取整会让整栋偏半格，四次旋转就漂出去。
    const bb = boundsOf(buildId)
    if (!bb) return { ok: false, error: 'empty building' }
    const pivot = [bb.cx, 0, bb.cz]

    // 2. 取固定锚点。第一次旋转时登记，之后每次都对齐到它 ——
    // 对齐到「上一次的中心」会让误差累积。
    let anchor = buildingAnchor.get(buildId)
    if (!anchor) {
      anchor = [bb.cx, bb.cz]
      buildingAnchor.set(buildId, anchor)
    }
    const preCx = anchor[0]
    const preCz = anchor[1]

    let sx = 0, sz = 0

    // 3. 交给通用搬运，变换函数里做「旋转 + 整体对齐」
    const r = relocateBuilding(buildId, (raw) => {
      const items = raw.map((c) => {
        const p = rotateAroundPivot(c.x, c.z, pivot, delta)
        return { k: c.k, y: c.y, mat: c.mat, nx: p[0], nz: p[1] }
      })

      // 对齐：转完之后包围盒中心会偏半格（宽高互换时是几何必然），
      // 把它拉回锚点，保证误差不累积。
      if (items.length) {
        let rMinX = Infinity, rMaxX = -Infinity, rMinZ = Infinity, rMaxZ = -Infinity
        for (const it of items) {
          if (it.nx < rMinX) rMinX = it.nx
          if (it.nx > rMaxX) rMaxX = it.nx
          if (it.nz < rMinZ) rMinZ = it.nz
          if (it.nz > rMaxZ) rMaxZ = it.nz
        }
        sx = Math.round(preCx - (rMinX + rMaxX) / 2)
        sz = Math.round(preCz - (rMinZ + rMaxZ) / 2)
        for (const it of items) {
          it.nx += sx
          it.nz += sz
        }
      }
      return items
    })

    // 4. 记角度（relocateBuilding 已经刷过中心和脏标记）
    buildingRot.set(buildId, target)

    return {
      ok: true, rotY: target, from: before, changed: true,
      moved: r.moved, dropped: r.blocked, shift: [sx, sz],
    }
  }
  // ---- 通用：把一栋建筑的全部方块搬到新坐标 ----
  // 旋转和移动都要「读出全部方块 → 清空三张表 → 按新坐标写回」，
  // 只有坐标变换不同。这里只做搬运，变换由 planFn 传进来。
  //
  // mapFn(x, z) -> [nx, nz]
  // 返回 { moved, blocked }：blocked 是目标格被别的建筑占了、搬不过去的块数。
  // ---- 通用：把一栋建筑的全部方块搬到新坐标 ----
  // planFn(raw) 接收 [{x,y,z,mat}]，返回 [{x,y,z,mat,nx,nz}]。
  // 必须整批而不是逐块：旋转要先算完所有目标坐标才能对齐包围盒中心。
  function relocateBuilding(buildId, planFn) {
    const set = buildings.get(buildId)
    if (!set || !set.size) return { moved: 0, blocked: 0 }

    // 1. 先读出来
    const raw = []
    for (const k of set) {
      const [x, y, z] = unkey(k)
      const mat = voxels.get(k)
      if (mat === undefined) continue
      raw.push({ k: k, x: x, y: y, z: z, mat: mat })
    }

    // 2. 交给调用方算出目标坐标（可能带整体对齐）
    const items = planFn(raw)

    // 3. 先记下本栋自己占的旧格，再清空。
    // 【顺序不能反】先「删旧→写新」逐块做，新坐标落在旧集合里时会
    // 误判成「被别的建筑占着」，镜像这种两侧互换的情形会一个都写不回去。
    // 正确：撞到自己的旧格或本批已占的格子都放行，撞到别的建筑才算 blocked。
    const own = new Set()
    for (const it of items) own.add(it.k)
    const claimed = new Set()

    // 4. 先清空旧格（数据层），但记下材质，写回时不再查表
    for (const it of items) {
      voxels.delete(it.k)
      voxelOwner.delete(it.k)
      set.delete(it.k)
    }

    // 5. 按新坐标写回
    let moved = 0
    let blocked = 0
    for (const it of items) {
      if (it.nx < 0 || it.nx >= GRID_X || it.nz < 0 || it.nz >= GRID_Z) { blocked++; continue }
      const nk = vkey(it.nx, it.y, it.nz)
      // 同一批里两块落到同一格：只留第一块，第二块算 blocked
      if (claimed.has(nk)) { blocked++; continue }
      claimed.add(nk)
      // 旧格已经在第 4 步清掉，这里剩下的只可能是别的建筑
      if (voxels.has(nk) && !own.has(nk)) { blocked++; continue }
      voxels.set(nk, it.mat)
      voxelOwner.set(nk, buildId)
      set.add(nk)
      moved++
    }

    invalidateBounds(buildId)
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
    anyDirty = true

    return { moved: moved, blocked: blocked }
  }



  // ============================================================
  //  移动一栋建筑
  // ============================================================
  // 和旋转同一套：改方块坐标数据，不是渲染变换。纯平移 (x,z) → (x+dx, z+dz)。
  // 目标格被别的建筑占着时那一块搬不过去，计入 blocked。
  function setBuildingOffset(buildId, dx, dz) {
    if (!buildings.has(buildId)) return { ok: false, error: 'no such building' }
    const set = buildings.get(buildId)
    if (!set || !set.size) return { ok: false, error: 'empty building' }
    const ox = Math.trunc(Number(dx) || 0)
    const oz = Math.trunc(Number(dz) || 0)
    if (ox === 0 && oz === 0) return { ok: true, moved: 0, blocked: 0, changed: false }

    // 整体校验：任何一块越界就整栋拒绝。
    // 半栋搬过去、半栋留在原地，比搬不动更糟。
    for (const k of set) {
      const [x, , z] = unkey(k)
      const nx = x + ox
      const nz = z + oz
      if (nx < 0 || nx >= GRID_X || nz < 0 || nz >= GRID_Z) {
        return { ok: false, error: 'out of bounds', dx: ox, dz: oz }
      }
    }

    // 平移就是纯坐标偏移，交给通用搬运
    const r = relocateBuilding(buildId, (raw) => raw.map((c) => ({
      k: c.k, y: c.y, mat: c.mat, nx: c.x + ox, nz: c.z + oz,
    })))

    // 锚点跟着走，否则下次旋转会把它拽回旧位置
    const anc = buildingAnchor.get(buildId)
    if (anc) buildingAnchor.set(buildId, [anc[0] + ox, anc[1] + oz])

    return { ok: true, dx: ox, dz: oz, moved: r.moved, blocked: r.blocked, changed: true }
  }

  // 查一栋建筑能不能搬到某个位置（只检查，不改数据）。
  // AI 移动前先问一次，避免搬一半卡住。
  function canMoveBuilding(buildId, dx, dz) {
    const set = buildings.get(buildId)
    if (!set || !set.size) return { ok: false, error: 'no such building' }
    const ox = Math.trunc(Number(dx) || 0)
    const oz = Math.trunc(Number(dz) || 0)
    let outOfBounds = 0
    let collides = 0
    for (const k of set) {
      const [x, , z] = unkey(k)
      const nx = x + ox
      const nz = z + oz
      if (nx < 0 || nx >= GRID_X || nz < 0 || nz >= GRID_Z) { outOfBounds++; continue }
      const other = voxelOwner.get(vkey(nx, unkey(k)[1], nz))
      if (other !== undefined && other !== buildId) collides++
    }
    return {
      ok: outOfBounds === 0,
      outOfBounds: outOfBounds,
      collides: collides,
      dx: ox,
      dz: oz,
    }
  }

  // 桶的脏标记
  const bucketDirty = new Uint8Array(BUCKET_COUNT)
  let anyDirty = false

  // 6 个面：法线 + 明暗档
  // 明暗不存进实例（省 4 字节），在着色器里按 aNormal 算。
  const FACES = [
    [ 1, 0, 0], [-1, 0, 0],
    [ 0, 1, 0], [ 0,-1, 0],
    [ 0, 0, 1], [ 0, 0,-1],
  ]

  // ---- GL 资源 ----
  let voxProg = null
  let voxVao = null
  let voxCubeVbo = null
  let voxIndexCount = 0
  // 每个桶一套：实例 VBO + 实例数 + VAO
  const bucketVbo = new Array(BUCKET_COUNT).fill(null)
  const bucketVao = new Array(BUCKET_COUNT).fill(null)
  const bucketInst = new Uint32Array(BUCKET_COUNT)   // 每桶不透明实例数
  // 透明实例数（玻璃）。它们排在同一个 VBO 的后半段：
  //   [0, bucketInst)              不透明
  //   [bucketInst, bucketInst+bucketGlassInst) 透明
  // 这样只用一个缓冲，但绘制时能分两次 draw，中间切换混合状态。
  const bucketGlassInst = new Uint32Array(BUCKET_COUNT)
  const bucketGlassVbo = new Array(BUCKET_COUNT).fill(null)
  const bucketGlassVao = new Array(BUCKET_COUNT).fill(null)
  let voxUVP = null
  let voxUSun = null
  let voxUFog = null
  let voxUSunDir = null
  let voxUSkyTop = null
  let voxUSkyHorizon = null
  let voxUCamPos = null
  let voxUTime = null
  let voxUFlow = null
  let flowStrength = 0.5

  // ---- 材质质感：rough / metal 两个标量，按材质号查表 ----
  // 【为什么走 uniform 数组而不是顶点属性】
  // 属性要进 VBO，每实例多 2 个 float = 内存 +25%，而且改材质还得重传缓冲。
  // uniform 数组每帧传一次，64 个 float 是 256 字节，可以忽略。
  // 代价是「同一帧内所有实例共用一张表」—— 顶点着色器里本来就做不到的
  // 逐实例材质属性，这里也不需要。
  let voxUMatRough = null
  let voxUMatMetal = null
  let matRoughTable = null    // Float32Array(64)，材质号 → 粗糙度
  let matMetalTable = null    // Float32Array(64)，材质号 → 金属度
  let voxUMatAlpha = null

  // ---- 单位立方体的 6 个面（每面 2 三角 = 6 索引） ----
  // 顶点顺序不重要（不开背面剔除时都能画到），但为了 CULL_FACE 正确，
  // 这里按逆时针写。位置相对格子中心：±0.5。
  function buildCube() {
    const pos = []
    const nor = []
    const idx = []
    // 每个面：中心偏移 + 两个切向
    const faceDefs = [
      // +X
      { n: [ 1, 0, 0], c: [ 0.5, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
      // -X
      { n: [-1, 0, 0], c: [-0.5, 0, 0], u: [0, 0,  1], v: [0, 1, 0] },
      // +Y
      { n: [ 0, 1, 0], c: [0,  0.5, 0], u: [1, 0, 0], v: [0, 0, -1] },
      // -Y
      { n: [ 0,-1, 0], c: [0, -0.5, 0], u: [1, 0, 0], v: [0, 0,  1] },
      // +Z
      { n: [ 0, 0, 1], c: [0, 0,  0.5], u: [1, 0, 0], v: [0, 1, 0] },
      // -Z
      { n: [ 0, 0,-1], c: [0, 0, -0.5], u: [-1, 0, 0], v: [0, 1, 0] },
    ]
    let base = 0
    for (const f of faceDefs) {
      // 4 个角：(-u,-v) (+u,-v) (+u,+v) (-u,+v)
      const corners = [[-1,-1],[1,-1],[1,1],[-1,1]]
      for (const [su, sv] of corners) {
        pos.push(
          f.c[0] + f.u[0] * su * 0.5 + f.v[0] * sv * 0.5,
          f.c[1] + f.u[1] * su * 0.5 + f.v[1] * sv * 0.5,
          f.c[2] + f.u[2] * su * 0.5 + f.v[2] * sv * 0.5,
        )
        nor.push(f.n[0], f.n[1], f.n[2])
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
      base += 4
    }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), idx: new Uint16Array(idx) }
  }

  const VS_VOXEL = `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNormal;
in vec3 aOffset;
in float aColor;
in vec3 aGrad;
uniform mat4 uViewProj;
out vec3 vNormal;
out vec3 vGrad;
out float vColor;
out vec3 vWorld;
out vec3 vLocal;   // -0.5..0.5 inside the unit cube, used for the edge outline
void main() {
  vec3 world = aOffset + aPos;
  vWorld = world;
  vNormal = aNormal;
  vGrad = aGrad;
  vColor = aColor;
  vLocal = aPos;
  gl_Position = uViewProj * vec4(world, 1.0);
}`

  const FS_VOXEL = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vGrad;
in float vColor;
in vec3 vWorld;
in vec3 vLocal;     // position inside the unit cube, -0.5..0.5
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform float uFog;
// 光照升级：和地面着色器用同一套输入，方块和底板才像同一个世界的两样东西。
// 之前方块只有 uSunColor，于是只有"三档死明暗 × 太阳色"，
// 太阳转到背面、天变暗、黄昏偏橙，方块全都反应不出来。
uniform vec3 uSunDir;        // 太阳方向（单位向量）
uniform vec3 uSkyTop;        //  zenith 天空色
uniform vec3 uSkyHorizon;    // 地平线天空色
uniform float uTime;        // 秒。流光用它推进，和主世界同一个时钟
uniform float uFlow;        // 流光强度 0~1，滑块给
// ---- 材质质感（玻璃 / 金属）----
// 每个材质号两个标量：粗糙度、金属度。走 uniform 数组，不进 VBO ——
// 加一种材质只要改 JS 里的 MATERIALS，着色器一个字不用动。
// 长度 64，和材质号位宽一致（packed & 63）。
uniform float uMatRough[64];   // 0 = 镜面，1 = 哑光
uniform float uMatMetal[64];   // 0 = 非金属，1 = 金属
uniform float uMatAlpha[64];   // 1 = 完全不透明，<1 = 玻璃
out vec4 o;

// 24 colours: the original six (Rubik's cube) plus light/dark/mid variants.
// Index order MUST match MATERIALS in the JS below. Change both together.
//
// Why 24 and not more: six saturated colours cannot represent a photograph.
// Dark hair (25,45,91) is closer to "green" than to "blue" in RGB distance,
// so a portrait turned entirely green. Adding darks and lights fixes that.
vec3 palette(int i) {
  if (i == 1) return vec3(0.95, 0.78, 0.10); //  1 yellow
  if (i == 2) return vec3(0.16, 0.58, 0.95); //  2 blue
  if (i == 3) return vec3(0.94, 0.94, 0.92); //  3 white
  if (i == 4) return vec3(0.95, 0.48, 0.10); //  4 orange
  if (i == 5) return vec3(0.20, 0.72, 0.34); //  5 green
  if (i == 6) return vec3(0.97, 0.62, 0.62); //  6 light red
  if (i == 7) return vec3(0.98, 0.90, 0.55); //  7 light yellow
  if (i == 8) return vec3(0.60, 0.78, 0.98); //  8 light blue
  if (i == 9) return vec3(0.65, 0.90, 0.68); //  9 light green
  if (i == 10) return vec3(0.62, 0.10, 0.12); // 10 dark red
  if (i == 11) return vec3(0.68, 0.52, 0.04); // 11 dark yellow
  if (i == 12) return vec3(0.05, 0.16, 0.42); // 12 dark blue
  if (i == 13) return vec3(0.06, 0.32, 0.14); // 13 dark green
  if (i == 14) return vec3(0.82, 0.68, 0.50); // 14 light tan
  if (i == 15) return vec3(0.45, 0.30, 0.16); // 15 brown
  if (i == 16) return vec3(0.12, 0.48, 0.42); // 16 deep teal
  if (i == 17) return vec3(0.38, 0.38, 0.40); // 17 dark grey
  if (i == 18) return vec3(0.10, 0.10, 0.12); // 18 black
  if (i == 19) return vec3(0.85, 0.55, 0.80); // 19 pink
  if (i == 20) return vec3(0.15, 0.65, 0.68); // 20 teal
  if (i == 21) return vec3(0.45, 0.28, 0.65); // 21 purple
  if (i == 22) return vec3(0.52, 0.55, 0.22); // 22 olive
  if (i == 23) return vec3(0.88, 0.72, 0.62); // 23 skin
  if (i == 24) return vec3(0.18, 0.62, 0.56); // 24 blue-green
  if (i == 25) return vec3(0.12, 0.44, 0.55); // 25 peacock
  if (i == 26) return vec3(0.78, 0.24, 0.18); // 26 vermilion
  if (i == 27) return vec3(0.79, 0.31, 0.49); // 27 rose
  if (i == 28) return vec3(0.42, 0.64, 0.24); // 28 grass
  if (i == 29) return vec3(0.48, 0.18, 0.23); // 29 wine red
  if (i == 30) return vec3(0.42, 0.48, 0.56); // 30 blue-grey
  if (i == 31) return vec3(0.91, 0.86, 0.75); // 31 warm white
  // 32~37 质感材质。颜色本身不重要 —— 观感来自 uMatRough/uMatMetal 的高光，
  // 这里给的是「不反光时它看起来像什么」。
  if (i == 32) return vec3(0.86, 0.91, 0.94); // 32 frosted glass
  // 白瓷：【不能是纯白】纯白 (0.96,0.95,0.93) 和 3 号白、31 号暖白撞在一起，
  // 玩家分不出来 —— 白瓷的辨识度应该来自「冷」，而不是「白」。
  // 拉低红、抬高蓝，得到一个偏蓝灰的瓷白，同时它 rough 只有 0.15，
  // 亮斑会很锐利，和白砖的哑光一眼能分开。
  if (i == 33) return vec3(0.80, 0.87, 0.99); // 33 porcelain (cool)
  if (i == 34) return vec3(0.83, 0.69, 0.22); // 34 gold
  if (i == 35) return vec3(0.78, 0.80, 0.82); // 35 silver
  if (i == 36) return vec3(0.72, 0.45, 0.20); // 36 copper
  if (i == 37) return vec3(0.16, 0.16, 0.19); // 37 polished stone
  return vec3(0.90, 0.18, 0.20);             //  0 red
}

void main() {
  // vColor 是打包整数：低 5 位材质号，高 3 位发光档。
  //   packed = mat | (glow << 6)，最大 63 | (7<<6) = 511，float32 精确可表示。
  // 打包后 VBO 每实例仍是 4 个 float，存储和渲染管线都不用改。
  int packed = int(vColor + 0.5);
  int mi = packed & 63;          // 材质 0..31
  int glowStep = packed >> 6;    // 发光档 0..7，0 = 不发光
  // Three-step shading by face normal. Cheap, and it is what makes a cube
  // read as a cube instead of a flat sticker.
  float shade = vNormal.y > 0.5 ? 1.0 : (vNormal.y < -0.5 ? 0.45 : 0.72);
  vec3 base = palette(mi);

  // ---- Edge outline ----
  // 相邻方块同色，整片会糊成一块平面 —— 沿每个面的边缘画一圈深色缝。
  // vLocal 是像素在单位立方体内的坐标（-0.5..0.5）。法线所在的轴是固定的，
  // 另外两个轴「横穿」这个面，向外到边缘是 0→0.5，所以 (0.5-|分量|) 就是
  // 到边缘的距离；取两者较小值：边缘处 0、面中心 0.5。
  //
  // 【必须选横穿轴，不能选法线轴】选错会得到恒定 0.5，整面都涂成边框。
  // 这个 bug 上线过一次。
  vec3 an = abs(vNormal);
  // Which two axes run ACROSS the face, given which axis the normal is.
  float a1, a2;
  if (an.x > 0.5) {
    a1 = abs(vLocal.y); a2 = abs(vLocal.z);   // face normal is X -> across Y,Z
  } else if (an.y > 0.5) {
    a1 = abs(vLocal.x); a2 = abs(vLocal.z);   // face normal is Y -> across X,Z
  } else {
    a1 = abs(vLocal.x); a2 = abs(vLocal.y);   // face normal is Z -> across X,Y
  }
  float edgeDist = min(0.5 - a1, 0.5 - a2);

  // fwidth makes the border one pixel wide no matter the distance, so a
  // far-away wall still shows its grid instead of turning into fog.
  //
  // Width: keep it as a thin LINE, not a groove.
  // Earlier value 0.010 was 2% of a 1 m cube - close up it read as a dark
  // trench cut between blocks rather than an outline. 0.004 is ~4 mm,
  // which still resolves at this camera distance but reads as a drawn edge.
  float w = max(fwidth(edgeDist), 1e-5);
  float border = 1.0 - smoothstep(0.004, 0.004 + w * 1.2, edgeDist);

  // 发光档 0..7，映射到 0..1。0 档不发光。
  float emissive = float(glowStep) / 7.0;

  // ---- 光照 ----
  // 和地面共用一套模型：方向光算朝向，天空光补背光面。
  // 两个输入都由引擎每帧传入，这里不造任何常量色。
  float ndl = max(dot(normalize(vNormal * 3.0 + vGrad), normalize(uSunDir)), 0.0);
  // 0.35 底光：完全背光的面也留一点，否则背面墙是死黑
  vec3 sunLit = uSunColor * (0.35 + 0.65 * ndl);
  // 朝上的面吃天顶色，朝下的面吃地平线色
  float up = normalize(vNormal * 3.0 + vGrad).y * 0.5 + 0.5;
  vec3 skyLit = mix(uSkyHorizon, uSkyTop, up) * 0.45;

  vec3 col = base * (sunLit + skyLit);
  // 三档朝向明暗只留 1/4 权重做辅助：没有它，相邻等亮的正交面
  // 在某些角度会糊成一片，看不出立方体
  col *= mix(1.0, shade, 0.12);

  // ---- 材质高光（磨砂玻璃 / 白瓷 / 抛光金属）----
  // 【为什么用 Blinn-Phong 而不是真 PBR】真 PBR 要环境贴图 + 预滤波，
  // 那是另一套渲染。这里只要「镜头一动，光斑会滑」这个观感，
  // 半程向量 + 幂次就够，几十行、零新资源。
  //
  // 【法线用切面法线，不用原始 vNormal】
  // vNormal 是六个轴对齐方向之一（只有 ±X/±Y/±Z），拿它算高光会在
  // 所有同朝向的面上打出同一块光斑，看起来像贴纸。
  // normalize(vNormal*3 + vGrad) 才是引擎已经在用的「掰斜后的法线」——
  // 和上面 ndl 用的是同一个，高光和漫反射对齐，不会分裂。
  //
  // 【金属度怎么起作用】
  // 金属没有漫反射：光被反射掉了。所以漫反射乘 (1 - metal)，
  // 高光按金属度着色（金属的高光带自身颜色，非金属是白高光）。
  float rough = uMatRough[mi];
  float metal = uMatMetal[mi];

  // ---- 玻璃：不在这里做手脚，交给 alpha 混合 ----
  // 玻璃走独立渲染批次（面不剔除、远到近画、关深度写入）。
  // 着色器只把材质 alpha 原样输出，混合由 GL 做。

  // 【门槛 0.80 不能改成 0.95】普通砖 rough=0.85，写 0.95 会全部进高光段，
  // 整个世界泛光像塑料。加新材质时 rough <= 0.80 才有反光。
  if (metal > 0.0 || rough < 0.80) {
    vec3 N = normalize(vNormal * 3.0 + vGrad);
    vec3 V = normalize(uCamPos - vWorld);
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);
    // 粗糙度决定光斑大小：rough 小 → 指数大 → 光斑小而锐（玻璃/镜面）
    float shininess = mix(220.0, 6.0, rough);
    float spec = pow(max(dot(N, H), 0.0), shininess);
    // 只让朝着太阳的面反光，背光面不该有高光
    spec *= smoothstep(-0.05, 0.25, dot(N, L));
    // 非金属白高光；金属用自己的颜色，且更亮（金属反射率普遍更高）
    vec3 specTint = mix(vec3(1.0), base, metal);
    vec3 specCol = specTint * spec * uSunColor * (0.55 + 0.9 * metal);
    // 漫反射按非金属度加权：金属几乎不漫反射，这是金属看起来「深」的来源
    col *= (1.0 - 0.75 * metal);
    col += specCol;
  }

  // ---- 自发光 ----
  // 发光要让颜色更纯，不是更白。所以先以亮度为轴提饱和，再加亮。
  // 直接加亮会把三通道一起抬高，颜色趋向白。
  vec3 glowCol = base;
  {
    float gl = dot(glowCol, vec3(0.2126, 0.7152, 0.0722));
    glowCol = mix(vec3(gl), glowCol, 1.0 + 0.6 * emissive);
    glowCol = clamp(glowCol, 0.0, 1.0);
  }
  // 8 档线性，满档 2.2（档 N 的系数 = N/7 × 2.2）。
  // 三通道都高的颜色（白、黄、粉）满档时会趋白，这是纯色加光的必然，
  // 单通道低的颜色（青、蓝）反而更艳。
  //
  // ---- 流光 ----
  // 只有发光的方块才有流光，不发光的不动。
  // 一条亮带沿 X + Z 斜向扫过整个世界，周期 12 秒。
  // 相位用世界坐标算，所以带子固定在空间里、随时间推移，
  // 而不是跟着方块走 —— 一大片建筑看起来就是"光在墙上流动"。
  // 强度 0.9：峰顶能越过 bloom 门槛，于是扫过时有光晕跟着走。
  float flow = 0.0;
  if (emissive > 0.0) {
    float phase = fract(uTime * 0.40 - (vWorld.x + vWorld.z) * 0.012);
    // 前 35% 是亮带，其余是暗区。smoothstep 两端做软过渡。
    flow = smoothstep(0.0, 0.30, phase) * (1.0 - smoothstep(0.30, 0.50, phase));
  }
  col += glowCol * emissive * (2.2 + flow * 3.0 * uFlow);
  // 保底：发光方块不比自身颜色暗
  col = max(col, base * emissive);
  // Darken the rim to 0.55 (was 0.35).
  // 0.35 crushed the edge nearly to black, which reads as a gap between
  // blocks - like they are floating apart. 0.55 keeps the material colour
  // recognisable at the rim while the seam is still perfectly visible.
  // 自发光材质不吃边线压暗 —— 否则格子亮暗交替，看起来像没发光
  col = mix(col, col * mix(1.0, 0.55, 1.0 - emissive), border);

  // ---- ACES 色调映射 ----
  // 太阳色本身超过 1.0（白天 ×1.6、黄昏 ×2.6），乘到 base 上会溢出。
  // 直接截断会把过亮的颜色压成纯白、丢掉色相。ACES 曲线把亮部平滑收进
  // 0..1，同时保住中间调的通道比例。海洋和方块共用同一条曲线。
  // 0.85 是曝光补偿：这个值下颜色最接近调色板原色。
  vec3 x = col * 0.85;
  col = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);

  // Distance fade so the far edge of a large build melts into the sky.
  float d = length(vWorld - uCamPos);
  float fogF = smoothstep(140.0, 300.0, d) * uFog;
  col = mix(col, vec3(0.80, 0.85, 0.90), fogF);
  o = vec4(col, uMatAlpha[mi]);
}`

  function buildVoxelGL() {
    voxProg = link(VS_VOXEL, FS_VOXEL, 'voxel')
    const cube = buildCube()
    voxIndexCount = cube.idx.length

    // 立方体模板（所有实例共享）
    voxVao = gl.createVertexArray()
    voxCubeVbo = gl.createBuffer()
    gl.bindVertexArray(voxVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, voxCubeVbo)

    const posVbo = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, posVbo)
    gl.bufferData(gl.ARRAY_BUFFER, cube.pos, gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(voxProg, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
    gl.vertexAttribDivisor(aPos, 0)

    const norVbo = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, norVbo)
    gl.bufferData(gl.ARRAY_BUFFER, cube.nor, gl.STATIC_DRAW)
    const aNor = gl.getAttribLocation(voxProg, 'aNormal')
    gl.enableVertexAttribArray(aNor)
    gl.vertexAttribPointer(aNor, 3, gl.FLOAT, false, 0, 0)
    gl.vertexAttribDivisor(aNor, 0)

    const ibo = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cube.idx, gl.STATIC_DRAW)

    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)

    voxUVP = gl.getUniformLocation(voxProg, 'uViewProj')
    voxUSun = gl.getUniformLocation(voxProg, 'uSunColor')
    voxUFog = gl.getUniformLocation(voxProg, 'uFog')
    voxUSunDir = gl.getUniformLocation(voxProg, 'uSunDir')
    voxUSkyTop = gl.getUniformLocation(voxProg, 'uSkyTop')
    voxUSkyHorizon = gl.getUniformLocation(voxProg, 'uSkyHorizon')
    voxUCamPos = gl.getUniformLocation(voxProg, 'uCamPos')
    voxUTime = gl.getUniformLocation(voxProg, 'uTime')
    voxUFlow = gl.getUniformLocation(voxProg, 'uFlow')
    // uCamPos 每帧传，见 drawVoxels

    // ---- 材质质感表：MATERIALS → uniform 数组，只传一次 ----
    // 长度固定 64（= 材质号位宽），没定义的槽保持默认哑光，
    // 这样着色器里 uMatRough[mi] 永远有值，不会读到 0 变成镜面。
    matRoughTable = new Float32Array(64).fill(0.85)
    matMetalTable = new Float32Array(64).fill(0.0)
    for (const m of MATERIALS) {
      if (m.id < 0 || m.id >= 64) continue
      matRoughTable[m.id] = m.rough
      matMetalTable[m.id] = m.metal
    }
    voxUMatRough = gl.getUniformLocation(voxProg, 'uMatRough')
    voxUMatMetal = gl.getUniformLocation(voxProg, 'uMatMetal')
    voxUMatAlpha = gl.getUniformLocation(voxProg, 'uMatAlpha')
    // 上传不在这里做 —— uniform 是程序级状态，dispose() 会把 voxProg 置空
    // 再重建（见 L1683），只在创建时传一次的话重建后表就丢了，
    // 表现为「退出地形再回来，玻璃又变回哑光」。所以放到 drawVoxels 每帧传。

    // 每个桶：一个实例缓冲 + 一个 VAO（属性配置同模板，只是换实例缓冲）
    for (let i = 0; i < BUCKET_COUNT; i++) {
      const vbo = gl.createBuffer()
      bucketVbo[i] = vbo
      const vao = gl.createVertexArray()
      bucketVao[i] = vao
      gl.bindVertexArray(vao)

      // 静态几何（共用同一批 buffer）
      gl.bindBuffer(gl.ARRAY_BUFFER, posVbo)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
      gl.vertexAttribDivisor(aPos, 0)
      gl.bindBuffer(gl.ARRAY_BUFFER, norVbo)
      gl.enableVertexAttribArray(aNor)
      gl.vertexAttribPointer(aNor, 3, gl.FLOAT, false, 0, 0)
      gl.vertexAttribDivisor(aNor, 0)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)

      // 实例属性：aOffset(3) + aColor(1)
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      const aOff = gl.getAttribLocation(voxProg, 'aOffset')
      gl.enableVertexAttribArray(aOff)
      gl.vertexAttribPointer(aOff, 3, gl.FLOAT, false, 28, 0)
      gl.vertexAttribDivisor(aOff, 1)
      const aCol = gl.getAttribLocation(voxProg, 'aColor')
      gl.enableVertexAttribArray(aCol)
      gl.vertexAttribPointer(aCol, 1, gl.FLOAT, false, 28, 12)
      gl.vertexAttribDivisor(aCol, 1)
      const aGrad = gl.getAttribLocation(voxProg, 'aGrad')
      if (aGrad >= 0) {
        gl.enableVertexAttribArray(aGrad)
        gl.vertexAttribPointer(aGrad, 3, gl.FLOAT, false, 28, 16)
        gl.vertexAttribDivisor(aGrad, 1)
      }

      // ---- 玻璃批：独立的 VAO + VBO ----
      // Glass cannot share this buffer: drawElementsInstanced's 4th argument is
      // a BYTE OFFSET into the index buffer, not an instance number, so there is
      // no way to skip the N opaque instances at the front of a shared buffer.
      // A second buffer is simpler than any offset trick, and it keeps the two
      // passes fully independent.
      {
        const gvbo = gl.createBuffer()
        bucketGlassVbo[i] = gvbo
        const gvao = gl.createVertexArray()
        bucketGlassVao[i] = gvao
        gl.bindVertexArray(gvao)
        gl.bindBuffer(gl.ARRAY_BUFFER, posVbo)
        gl.enableVertexAttribArray(aPos)
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)
        gl.vertexAttribDivisor(aPos, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, norVbo)
        gl.enableVertexAttribArray(aNor)
        gl.vertexAttribPointer(aNor, 3, gl.FLOAT, false, 0, 0)
        gl.vertexAttribDivisor(aNor, 0)
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
        gl.bindBuffer(gl.ARRAY_BUFFER, gvbo)
        gl.enableVertexAttribArray(aOff)
        gl.vertexAttribPointer(aOff, 3, gl.FLOAT, false, 28, 0)
        gl.vertexAttribDivisor(aOff, 1)
        gl.enableVertexAttribArray(aCol)
        gl.vertexAttribPointer(aCol, 1, gl.FLOAT, false, 28, 12)
        gl.vertexAttribDivisor(aCol, 1)
        if (aGrad >= 0) {
          gl.enableVertexAttribArray(aGrad)
          gl.vertexAttribPointer(aGrad, 3, gl.FLOAT, false, 28, 16)
          gl.vertexAttribDivisor(aGrad, 1)
        }
        gl.bindVertexArray(null)
      }

      gl.bindVertexArray(null)
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
  }

  // ---- 写入 / 删除 ----
  // 只改数据、打脏标，不碰 GL。真正的重建在 flushVoxels() 里。
  // glow：发光档 0..7，省略 = 0（不发光）。
  // 打包进同一个整数：低 5 位材质号，高 3 位发光档。
  // 这样 voxels 的 value 仍然是整数、VBO 仍然是 4 个 float，
  // 整个存储和渲染管线一行都不用改 —— 只多了一个可以逐格调的属性。
  function setVoxel(x, y, z, colorIdx, buildId, glow) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return false
    if (!inBounds(x, y, z)) return false
    const k = vkey(x, y, z)
    if (voxels.has(k)) return false          // 已有方块，不覆盖（要改色请先删）
    if (voxels.size >= MAX_VOXELS) { capacityDenied++; return false }   // 硬上限：记一次，供报警用

    const g = Number.isFinite(glow) ? Math.max(0, Math.min(7, Math.round(glow))) : 0
    const stored = (colorIdx | 0) | (g << 6)
    voxels.set(k, stored)
    // 记进撤销栈：撤销这条「放置」= 把它删掉
    noteCell(x, y, z, stored, true)
    const bid = buildId || 'default'
    noteChange(bid, 1)
    let set = buildings.get(bid)
    if (!set) { set = new Set(); buildings.set(bid, set) }
    set.add(k)
    // 反查表：渲染时靠它知道「这块属于哪栋楼、要不要跟着转」
    voxelOwner.set(k, bid)
    // 建筑变大了，包围盒中心可能移位 —— 让它下次用到时重算
    invalidateBounds(bid)

    // 打脏：自己和邻居所在的桶（邻居的面可能因此要重算）
    markDirtyAt(x, z)
    anyDirty = true
    return true
  }

  // ============================================================
  //  变更流：记录自上次拉取以来的增量
  // ============================================================
  // 读接口都是全量快照（query/readBuilding/catalog），
  // 调用方多数时候只需要"变了什么"。增量成本与存量无关。
  // 打点在 setVoxel / removeVoxel 两个底层写入口上，
  // 绕行路径（collectBuilding）需手动补记。只记录，不拦截。
  const deltaLog = new Map()   // buildId → { add, remove, warn:Set }

  function noteChange(buildId, n) {
    const bid = buildId || 'default'
    let d = deltaLog.get(bid)
    if (!d) { d = { add: 0, remove: 0, warn: new Set() }; deltaLog.set(bid, d) }
    d.add += n
  }

  // 记删除。绕过 removeVoxel 的路径（collectBuilding 为了避免重复入库，
  // 直接 voxels.delete）必须自己调这个，否则变更流会漏报。
  function noteRemove(buildId, n) {
    const bid = buildId || 'default'
    let d = deltaLog.get(bid)
    if (!d) { d = { add: 0, remove: 0, warn: new Set() }; deltaLog.set(bid, d) }
    d.remove += n
  }

  // 把一条警告挂到某栋建筑上（自检发现问题时用）
  function noteWarn(buildId, msg) {
    const bid = buildId || 'default'
    let d = deltaLog.get(bid)
    if (!d) { d = { add: 0, remove: 0, warn: new Set() }; deltaLog.set(bid, d) }
    d.warn.add(String(msg))
  }

  // ============================================================
  //  容量超限：必须报警，不能静默失败
  // ============================================================
  // 【实测的静默失败】灌到 500000 块上限后再 build 一个 20³：
  //   返回 {ok:true, total:8000, at:[...], size:[...]}
  //   实际落地 0 块。
  // 这是最坏的一类失败：AI 以为建好了，事实上一块都没落，而且没有任何提示。
  // 所以：
  //   · setVoxel 因上限失败时，记一次「被容量拒绝的块数」
  //   · submitAI 先预判，超了就明确报 ok:false 并把现状说清楚
  //   · 变更流里也给一条 warn，手机上刷一次 delta 就能看到
  let capacityDenied = 0   // 上一次提交以来，因上限被拒的块数

  // ============================================================
  //  成本账本：哪种做法最划算，用数据说话
  // ============================================================
  //  ── L3 能力层 · 成本类 ──
  // 【为什么要做】"块/token"一直是人肉测的。
  // 实测过：一次宏调用 45 token 出 6348 块（141 块/token），
  // 手写指令 250 token 出 1145 块（4.6 块/token）—— 差 30 倍。
  // 换个宏、换种写法比值就变，靠记记不住。
  // 引擎只记两样：输入花了多少字符（→ 估 token）、出了多少块。
  const ledger = new Map()   // 键 → { 次, 字符, 块 }

  // 粗估 token：中文 1 字 1 token，其余约 3.5 字符 1 token。够排序，不求精确。
  function roughTokens(s) {
    let cjk = 0
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c >= 0x4e00 && c <= 0x9fff) cjk++
    }
    return Math.round(cjk + (s.length - cjk) / 3.5)
  }

  function noteCost(key, chars, blocks) {
    let e = ledger.get(key)
    if (!e) { e = { 次: 0, 字符: 0, 块: 0 }; ledger.set(key, e) }
    e.次++
    e.字符 += chars
    e.块 += blocks
  }

  // 按「每 token 出多少块」排序，只给最划算的前几项
  function costLedger(opts) {
    const o = opts || {}
    const top = Math.max(1, Math.min(20, Math.trunc(o.数量 || 6)))
    const out = []
    for (const [k, e] of ledger) {
      const tok = Math.max(1, roughTokens('x'.repeat(e.字符)))
      out.push({ 做法: k, 次: e.次, 块: e.块, token: tok, 每token块数: Math.round(e.块 / tok) })
    }
    out.sort((a, b) => b.每token块数 - a.每token块数)
    return { 记录: ledger.size, 排行: out.slice(0, top) }
  }

  // ============================================================
  //  容量/成本逼近上限时的升级建议
  // ============================================================
  // 只回数字会让人就地重试，而撞墙时重试无效。
  // 排序：能改变打法的建议（建筑/代码层）在前，应急的（宏观层）在后。
  function advise(opts) {
    const o = opts || {}
    const 已用 = voxels.size
    const 剩余 = MAX_VOXELS - 已用
    const 比例 = 已用 / MAX_VOXELS
    const 栋数 = buildings.size
    const 提示 = []

    // ---- ① 代码层：有没有更便宜的引擎能力没用上 ----
    const 账 = costLedger({ 数量: 20 }).排行
    const 手写 = 账.find((x) => x.做法 === '手写指令')
    const 最佳 = 账[0]
    if (手写 && 最佳 && 最佳.做法 !== '手写指令' && 最佳.每token块数 > 手写.每token块数 * 2) {
      提示.push({
        层: '代码',
        现象: '手写指令 ' + 手写.每token块数 + ' 块/token，而「' + 最佳.做法 + '」是 ' + 最佳.每token块数 + ' 块/token',
        升级: '同样的事改用「' + 最佳.做法 + '」做，不用再手写坐标',
      })
    }
    if (手写 && 手写.次 >= 30 && 栋数 > 10) {
      提示.push({
        层: '代码',
        现象: '已经写了 ' + 手写.次 + ' 次单栋指令、' + 栋数 + ' 栋建筑',
        升级: '成片的东西交给 buildBlock（一次调用铺一片），单栋指令只留给例外',
      })
    }

    // ---- ② 宏观层：空间快用完了 ----
    if (比例 >= 0.8 && 栋数 > 0) {
      const 均 = Math.round(已用 / Math.max(1, 栋数))
      提示.push({
        层: '宏观',
        现象: '方块已用 ' + 已用 + ' / ' + MAX_VOXELS + '（' + Math.round(比例 * 100) + '%），平均每栋 ' + 均 + ' 块',
        升级: '不再加新建筑：把已有建筑往高处加层、把地面密集化、或拆掉低价值的换成高密度的',
      })
    }
    if (剩余 < 20000 && 剩余 > 0) {
      提示.push({
        层: '宏观',
        现象: '只剩 ' + 剩余 + ' 块余量',
        升级: '下一栋楼控制在 ' + Math.floor(剩余 / 3) + ' 块以内，或先 demolish 腾地方',
      })
    }

    // ---- ③ 建筑层：同一件事被做了很多次，说明还没提炼规律 ----
    if (栋数 >= 20) {
      提示.push({
        层: '建筑',
        现象: 栋数 + ' 栋建筑',
        升级: '把重复出现的形态沉淀成宏（一处改、处处受益），而不是每栋重新写一遍',
      })
    }

    if (!提示.length) return { 状态: '正常', 方块: 已用, 建议: [] }
    // 【排序依据：能捞回多少，不是有多急】
    // 宏观层只是应付眼前（腾地方、控制大小），治不了根。
    // 建筑层和代码层是「以后每一项都省」，属于乘数。
    // 所以即使逼近上限，也应该先看能改变打法的建议，再看应急的。
    提示.sort((a, b) => ({ 建筑: 0, 代码: 1, 宏观: 2 }[a.层] || 9) - ({ 建筑: 0, 代码: 1, 宏观: 2 }[b.层] || 9))
    return {
      状态: 比例 >= 0.8 ? '接近上限' : '有提示',
      方块: 已用,
      剩余,
      建议: 提示,
    }
  }
  
  // 取走变更并清空。拉取式：看完就没了，不会越积越多。
  // 没有变化时返回 null —— 调用方据此只回一个极小的响应。
  function takeDelta() {
    if (!deltaLog.size) return null
    const out = {}
    for (const [bid, d] of deltaLog) {
      const e = {}
      if (d.add) e.add = d.add
      if (d.remove) e.remove = d.remove
      if (d.warn.size) e.warn = [...d.warn]
      if (Object.keys(e).length) out[bid] = e
    }
    deltaLog.clear()
    return Object.keys(out).length ? out : null
  }

  // ============================================================
  //  找空地：给定尺寸，返回几块不与他人重叠的地块坐标
  // ============================================================
  //  ── L3 能力层 · 供给类 ──
  // 【现状问题】想建一栋新楼，唯一的办法是 voxel_query 把全世界的建筑列一遍，
  // 自己在内存里算交集 —— 20 栋时 323 token，一万栋时 10 万。
  // 而「哪里还空着」是一个几行代码就能算出几块矩形的事。
  //
  // 做法：把所有建筑投影到 XZ 平面，用矩形并集把地面涂满，
  // 再在网格上找足够大的空格子。只回「几个矩形」，不回建筑列表。
  function findSites(opts) {
    const o = opts || {}
    const w = Math.max(1, Math.trunc(o.宽 || o.w || 20))
    const d = Math.max(1, Math.trunc(o.深 || o.d || w))
    const gap = Math.max(0, Math.trunc(o.间距 === undefined ? 8 : o.间距))
    const limit = Math.max(1, Math.min(20, Math.trunc(o.数量 || 3)))
    const CELL = 8   // 扫描格：8 格一档，够放小建筑，也算得快
    // 【不要叫 NX/NZ】全引擎的 NX/NY/NZ 是六个邻居的方向偏移，
    // 这里的是「扫描网格的列数」，同名会让读代码的人（和下一个人）误判。
    const COLS = Math.floor(GRID_X / CELL)
    const ROWS = Math.floor(GRID_Z / CELL)

    // 占位图：被别人占着的扫描格。建筑包围盒外扩 gap。
    const busy = new Uint8Array(COLS * ROWS)
    for (const [, set] of buildings) {
      if (!set || !set.size) continue
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (const k of set) {
        const [x, , z] = unkey(k)
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (z < z0) z0 = z
        if (z > z1) z1 = z
      }
      const bx0 = Math.max(0, Math.floor((x0 - gap) / CELL))
      const bx1 = Math.min(COLS - 1, Math.floor((x1 + gap) / CELL))
      const bz0 = Math.max(0, Math.floor((z0 - gap) / CELL))
      const bz1 = Math.min(ROWS - 1, Math.floor((z1 + gap) / CELL))
      for (let i = bx0; i <= bx1; i++) for (let j = bz0; j <= bz1; j++) busy[i * ROWS + j] = 1
    }

    // 找连续空格子组成的块，够大就记下来
    const needX = Math.ceil(w / CELL)
    const needZ = Math.ceil(d / CELL)
    const out = []
    for (let i = 0; i + needX <= COLS && out.length < limit; i++) {
      for (let j = 0; j + needZ <= ROWS && out.length < limit; j++) {
        let ok = true
        for (let a = 0; a < needX && ok; a++) {
          for (let b = 0; b < needZ; b++) if (busy[(i + a) * ROWS + (j + b)]) { ok = false; break }
        }
        if (!ok) continue
        out.push([i * CELL, 96, j * CELL])   // [x, 建议高度, z]；地面都是 y=0
        // 占到的地方标记为占，避免相邻几块互相重叠
        for (let a = 0; a < needX; a++) for (let b = 0; b < needZ; b++) busy[(i + a) * ROWS + (j + b)] = 1
      }
    }
    return { 尺寸: [w, d], 间距: gap, 找到: out.length, 坐标: out }
  }

  // 整数键 → 格坐标 [x, y, z]
  // 放在这里（而不是收纳那一节），因为拆除也要用。
  // 函数声明会提升，写在后面也能跑，但读代码的人会以为没用。
  function unkey(k) {
    const z = k % GRID_Z
    const t = (k - z) / GRID_Z
    const y = t % GRID_Y
    const x = (t - y) / GRID_Y
    return [x, y, z]
  }

  // ============================================================
  //  公共原语：全引擎统一的遍历/相邻/尺寸
  // ============================================================
  // 【为什么要抽出来】
  // `for (const k of set) { const [x,y,z] = unkey(k) ... }` 这个写法在引擎里出现 9 次，
  // `maxX - minX + 1` 这种尺寸计算 5 次，6 邻居循环 3 次。
  // 散着写的时候，改一处漏一处是常态（今天在 collectBuilding 上就漏过一次）。
  //
  // 抽出来之后有几个好处：
  //   · 想加"顺便统计点什么"只改一处
  //   · 6 邻居的顺序成了一份契约，BFS 和面剔除再也不会各写各的
  //   · 尺寸永远从同一个公式来，sizes 不会因为少写一个 +1 而错

  // 六个方向的偏移。顺序固定：+X -X +Y -Y +Z -Z。
  // 面剔除、连通性 BFS、可进入洪水填充都依赖「顺序一致」这一点。
  const NX = [1, -1, 0, 0, 0, 0]
  const NY = [0, 0, 1, -1, 0, 0]
  const NZ = [0, 0, 0, 0, 1, -1]

  // 遍历一栋建筑的所有格子，回调拿到 (x, y, z, k, packed)。
  // packed 可能 undefined（owner 表里有、voxels 里没有的残格）。
  function eachCell(set, fn) {
    for (const k of set) {
      const [x, y, z] = unkey(k)
      fn(x, y, z, k, voxels.get(k))
    }
  }

  // 六个方向的邻居，回调拿到 (nx, ny, nz, k, packed)。
  function eachNeighbor(x, y, z, fn) {
    for (let i = 0; i < 6; i++) {
      const nx = x + NX[i], ny = y + NY[i], nz = z + NZ[i]
      fn(nx, ny, nz, vkey(nx, ny, nz), voxels.get(vkey(nx, ny, nz)))
    }
  }

  // 六个方向里「是空的」有几个 —— 面剔除和露出面统计都用它
  function exposedFaces(x, y, z) {
    let n = 0
    for (let i = 0; i < 6; i++) {
      if (!voxels.has(vkey(x + NX[i], y + NY[i], z + NZ[i]))) n++
    }
    return n
  }

  // 包围盒的尺寸 [宽, 高, 深]。所有 sizes 都从这一个公式来。
  function spanOf(bb) {
    return [bb.maxX - bb.minX + 1, bb.maxY - bb.minY + 1, bb.maxZ - bb.minZ + 1]
  }

  // 打包值 → 纯材质号。
  // voxels 里存的是 mat | (glow << 6)，凡是【按材质做事】的地方
  // （仓库计数、材质名、调色板查表）都必须先过这一道，
  // 否则 247 这种值会被当成材质号，仓库直接拒收、砖凭空消失。
  function matOf(stored) {
    return (stored | 0) & 63
  }

  // 拆掉一块，并按材质回收到仓库。
  // 【所有拆除都必须走这里】—— 挖一块、拆一栋、一键清空，三条路统一在这收砖，
  // 否则就会出现「有的拆法给砖、有的不给」，玩家会觉得砖凭空消失。
  function removeVoxel(x, y, z) {
    if (!inBounds(x, y, z)) return false
    const k = vkey(x, y, z)
    const mat = voxels.get(k)
    if (mat === undefined) return false
    const owner = voxelOwner.get(k)
    voxels.delete(k)
    voxelOwner.delete(k)
    // 回收入库（按材质计数，不记坐标）
    addStock(matOf(mat), 1)   // 打包值先解包，否则仓库认不出这个材质
    // 变更流：记下「谁少了一块」。删除时归属已经被抹掉，所以要在上面先取。
    if (owner) {
      let d = deltaLog.get(owner)
      if (!d) { d = { add: 0, remove: 0, warn: new Set() }; deltaLog.set(owner, d) }
      d.remove += 1
    }
    // 记进撤销栈：撤销这条「删除」= 把砖放回去
    noteCell(x, y, z, mat, false)
    // 从所有建筑里摘掉（一般只属于一个，但稳妥起见全扫）
    // 摘的同时必须让该建筑的包围盒失效 —— 见 440 行的约定。
    // 漏了这一句的后果：removeVoxel 之后 setBuildingRot 会用旧的包围盒中心当旋转轴，
    // 整栋偏位。setBuildingRot(488) / readBuilding(3634) 等 5 处都读这个缓存。
    //
    // 【摘空之后要把这个 id 一起删掉】
    // 只 set.delete(k) 不删 map 条目，会留下一堆「存在但 0 块」的幽灵建筑：
    // stats.buildings 把它们算进栋数，query 里显示 blocks:0，
    // 而 readBuilding 对空 Set 返回 null —— 三处互相矛盾（实测踩到过一次）。
    // 删除要在遍历结束后做，边遍历边删 map 会跳过条目。
    let 空了的 = null
    for (const [bid, set] of buildings) {
      if (!set.delete(k)) continue
      invalidateBounds(bid)
      if (set.size === 0) (空了的 || (空了的 = [])).push(bid)
    }
    // 删除要在遍历结束后做 —— 边遍历边删 Map 会跳过条目
    if (空了的) for (const bid of 空了的) buildings.delete(bid)

    markDirtyAt(x, z)
    anyDirty = true
    return true
  }

  // 清空世界，但【所有砖都回收到仓库】。
  // clearVoxels = 无条件丢弃（重置场景/测试）；demolishAll = 拆除，砖进仓库。
  //
  // 一键拆除还要【每栋建筑各存一份图纸】—— 必须拆之前打包，
  // 拆完 buildings 就空了，那时候没东西可打包。
  //
  // "固化过的" = buildId 是人起过名字的（不是 ai/user/testbox/macro:/bp: 这类）。
  // 只有被当成「一栋楼」对待过的才留图纸，施工碎片直接变散砖。
  const TRANSIENT_IDS = new Set([
    'ai', 'user', 'agent', 'testbox', 'saved',
    'pavilion', 'boat',
  ])
  function isSolidified(buildId) {
    if (typeof buildId !== 'string' || !buildId) return false
    const id = buildId
    if (TRANSIENT_IDS.has(id)) return false
    if (id.startsWith('macro:')) return false
    if (id.startsWith('bp:')) return false
    // 图片工具/面板建的组：程序生成的临时容器，不是「一栋楼」
    if (id.startsWith('image:')) return false
    if (id.startsWith('图片-')) return false
    // 「整体-001」这种自动名算固化过（voxel_merge 给的）
    if (id.startsWith('整体-')) return true
    // 其余带名字的就算
    return true
  }

  function demolishAll() {
    const totalBefore = voxels.size
    // 1. 只给【固化过的】建筑存图纸，其余全变散砖
    //
    // 【为什么要有这个区分】
    // 搭一栋楼常常分成好几次指令建出来（地基一次、主体一次、细节一次），
    // 于是变成好几个独立 buildId。这些零散件不是「一栋楼」，
    // 它们是施工过程中的废料 —— 拆的时候不该每块都存一张图纸，
    // 否则仓库里堆满「agent」「user」「saved」这种谁都不想再用的东西。
    //
    // 判定标准：buildId 是【具名】的（不是默认的 ai/user/testbox 之类）
    // 并且用户在建的时候给了 saveAs —— 也就是说，它被当成一栋楼对待过。
    // 满足这两条的就是「固化过的」，拆掉时存一张完整图纸。
    const savedNames = []
    const looseOnly = []
    for (const bid of Array.from(buildings.keys())) {
      const set = buildings.get(bid)
      if (!set || !set.size) continue
      if (!isSolidified(bid)) { looseOnly.push(bid); continue }
      // 名字冲突就往后面加序号，别覆盖已有的图纸
      let name = bid
      let k = 2
      while (blueprints.has(name)) { name = bid + '-' + k; k++ }
      const r = collectBuilding(bid, name)
      if (r) savedNames.push(r.name)
    }
    // 没固化的那些：只把方块从建筑表里摘掉，砖进仓库，不存图纸
    for (const bid of looseOnly) {
      const set = buildings.get(bid)
      if (set) for (const k of set) voxels.delete(k)
      buildings.delete(bid)
      buildingRot.delete(bid)
      buildingAnchor.delete(bid)
      invalidateBounds(bid)
    }
    // 2. 再把剩下的砖全部回收（collectBuilding 已经把建筑里的砖删了，
    //    这里扫的是「不属于任何建筑」的零散方块）
    let n = 0
    for (const [k, mat] of voxels) {
      addStock(matOf(mat), 1)   // 打包值先解包
      n++
      const [x, , z] = unkey(k)
      markDirtyAt(x, z)
    }
    voxels.clear()
    voxelOwner.clear()
    buildingAnchor.clear()
    buildingRot.clear()
    buildings.clear()
    boundsCache.clear()
    // 【全部标脏，不能只依赖上面那个循环】
    // 上面 markDirtyAt 只在「不属于任何建筑的零散方块」那一步调用。
    // 如果方块全在建筑里（最常见的情况），voxels 到这里已经是空的，
    // 那个循环一次都不跑 —— 分桶不会重建，画面就残留着已经删掉的方块：
    // 数据层 stats().total 是 0，渲染层 visible 还是几百块。
    // 所以这里无条件把 36 个桶全标脏，让下一帧统一重建。
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
    anyDirty = true
    // 【拆光之后标记一下，别让切地图把样板回填回来】
    // setVisible 的「从关到开 + 世界是空的」分支会读存档或搭样板凉亭，
    // 而 demolishAll 之后世界正好是空的 —— 用户看到的「清不干净」就是这个。
    emptiedByUser = true
    // count 是【拆之前的总块数】，不是最后扫到的零散块数。
    // 因为建筑里的砖在 collectBuilding 阶段就被删光了，这里的 n 会是 0。
    // 界面提示要显示真实数量，所以用拆之前的值。
    return { count: totalBefore, saved: savedNames, loose: n }
  }

  function clearVoxels() {
    // 这个是不给砖的硬清空：切场景、跑测试用。
    // 玩家那边一律走 demolishAll。
    voxels.clear()
    voxelOwner.clear()
    buildingAnchor.clear()
    buildingRot.clear()
    buildings.clear()
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
    anyDirty = true
  }
  // ---- 重建一个桶 ----
  // 遍历这个桶里的所有格，对每格 6 个面查邻居。
  // 注意：邻居查询走全局 voxels，所以跨桶的接触面也能正确剔除。
  function rebuildBucket(bid) {
    const bx = bid % BUCKET_N
    const bz = Math.floor(bid / BUCKET_N)
    // 【桶边界必须用格数，不能用米数】
    // x 是格坐标（0~191），桶宽必须换算成格（BUCKET_CELLS）。
    // 用米数 bx * BUCKET_M 只在 CELL=1 时凑巧成立；
    // CELL=0.5 时除了 x<16 的方块，其余全被过滤掉，
    // 表现为「世界里有几千块，但一个都看不见」。
    const x0 = bx * BUCKET_CELLS, x1 = x0 + BUCKET_CELLS
    const z0 = bz * BUCKET_CELLS, z1 = z0 + BUCKET_CELLS

    const data = new Float32Array(BUCKET_CAP * 7)
    let n = 0
    let g = BUCKET_CAP
    for (const [k, color] of voxels) {
      // 还原坐标
      const z = k % GRID_Z
      const t = (k - z) / GRID_Z
      const y = t % GRID_Y
      const x = (t - y) / GRID_Y
      // 过滤：不属于这个桶就跳过
      // 【注意】桶的归属按【原始】坐标算，不是旋转后的。
      // 旋转是纯渲染变换，不改变方块在数据里的格坐标。
      // 如果按旋转后算，一个方块可能落在别的桶里，那个桶不会重建它 → 消失。
      if (x < x0 || x >= x1 || z < z0 || z >= z1) continue

      // 剔除：只要有一个面朝向「非遮挡物」，这块就在这个桶里出现一次
      // 【玻璃的特殊处理】
      // 普通块：邻居存在就挡住这一面。
      // 透明块：邻居若是空气 → 当然可见；邻居若是别的块（包括别的玻璃）
      //         → 也可见，因为你能透过它看见。所以透明块六面全画。
      // 另外，透明块自己也不能挡住邻居：一块实心砖贴着玻璃，
      //        它朝玻璃那一面如果不画，透过玻璃看过去就是个空洞。
      //        判据在下面是「邻居是否不透明」，不是「邻居是否不存在」。
      const selfTransparent = isTransparentMat(color & 63)
      let visible = false
      for (const f of FACES) {
        const nx = x + f[0], ny = y + f[1], nz = z + f[2]
        const nk = vkey(nx, ny, nz)
        if (!voxels.has(nk)) { visible = true; break }
        // 邻居存在：只有「我是实心、邻居也实心」才剔除；
        // 任一一方透明，这一面都要画出来。
        if (!selfTransparent && !isTransparentMat(voxels.get(nk) & 63)) continue
        visible = true; break
      }
      if (!visible) continue

      const slot = selfTransparent ? (--g) : n
      const o = slot * 7

      // 【格坐标 → 世界米】
      // 乘 CELL：格子越小，同样格数占的米数越少。
      //   x=0   格 → -48 米（底板左边缘）
      //   x=96  格 → 0 米（正中，CELL=1 时；CELL=0.5 时是 x=192）
      data[o] = x * CELL + CELL * 0.5 - HALF
      // 抬高一点点：底面方块（y=0）的下表面正好落在 y=0 的底板上，
      // 两者共面会 z-fighting（一条一条闪的深度冲突）。
      // 抬高量跟着 CELL 缩，否则 0.5 米格时 1cm 会显得过高。
      data[o + 1] = y * CELL + CELL * 0.5 + CELL * 0.01
      data[o + 2] = z * CELL + CELL * 0.5 - HALF
      data[o + 3] = color
      // 邻域梯度：在 3×3×3 的 26 个邻居里"找空"。
      // 每个空格贡献一个背离它的方向，距离越远权重越小（1 或 0.5）。
      // 只看 6 个正交邻居时，梯度只有 0/±1 几档，曲面明暗还是阶梯；
      // 26 个一起算能得到连续的梯度，法线才会真正平滑过渡。
      {
        let gx = 0, gy = 0, gz = 0
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              if (dx === 0 && dy === 0 && dz === 0) continue
              if (voxels.has(vkey(x + dx, y + dy, z + dz))) continue
              // 斜对角贡献小一些，避免棱角被掰得太软
              const w = (dx && dy) || (dx && dz) || (dy && dz) ? 0.5 : 1.0
              gx += dx * w
              gy += dy * w
              gz += dz * w
            }
          }
        }
        data[o + 4] = gx
        data[o + 5] = gy
        data[o + 6] = gz
      }
      // ------------------------------------------------------------
      // n counts OPAQUE instances only. Glass slots were already taken
      // by the --g pointer, so incrementing n for glass would make the
      // opaque range overlap the glass range and double-count blocks.
      if (!selfTransparent) n++
      if (n >= g) break
    }

    const glassN = BUCKET_CAP - g
    bucketInst[bid] = n
    bucketGlassInst[bid] = glassN

    // Two independent uploads. Glass data is read straight from the tail
    // range [g, BUCKET_CAP) of the scratch array -- no copy needed at all,
    // because it now goes into its own buffer.
    const vbo = bucketVbo[bid]
    if (vbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n * 7), gl.DYNAMIC_DRAW)
    }
    const gvbo = bucketGlassVbo[bid]
    if (gvbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gvbo)
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(g * 7, BUCKET_CAP * 7), gl.DYNAMIC_DRAW)
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
  }

  // ---- 把脏桶全部重建 ----
  function flushVoxels() {
    if (!anyDirty) return   // ← 没修改就零成本
    for (let i = 0; i < BUCKET_COUNT; i++) {
      if (bucketDirty[i]) rebuildBucket(i)
    }
    anyDirty = false
    // 【改动之后自动存档】
    // 放在这里而不是每个 setVoxel 里：一次框选可能改几千块，
    // 逐块存档等于每块都写一次 localStorage，必卡死。
    // flush 每帧最多一次，而且只在真的有修改之后才走到这 —— 天然就是节流的。
    // 但连续拖动会每帧都存，所以再加一个时间窗：最长 2 秒存一次。
    maybeSave()
  }

  // 存档节流：距上次存档不足 2 秒就推迟，避免拖动时每帧写盘。
  let saveTimer = 0
  let lastSaveAt = 0
  function maybeSave() {
    const now = Date.now()
    if (now - lastSaveAt >= 2000) {
      lastSaveAt = now
      saveWorld()
      return
    }
    if (saveTimer) return
    saveTimer = window.setTimeout(() => {
      saveTimer = 0
      lastSaveAt = Date.now()
      saveWorld()
    }, 2000)
  }

  // ---- 画方块 ----
  function drawVoxels(cam, env) {
    // 【AI 队列和缓冲重建必须在渲染守卫之前】
    // 数据层和渲染层要分开：队列推进只管数据结构。
    // 如果写在 if (!voxProg) return 之后，一旦着色器创建失败
    // （低端显卡、驱动问题），队列就永远不会推进，指令会石沉大海且不报错。
    pumpAI()
    flushVoxels()

    if (!voxProg) return

    // 全部桶都空就直接返回（最常见的情况）
    let total = 0
    for (let i = 0; i < BUCKET_COUNT; i++) total += bucketInst[i]
    if (total === 0) return

    const e = env || {}
    const sun = e.sunColor || [1, 1, 1]
    gl.useProgram(voxProg)
    gl.uniformMatrix4fv(voxUVP, false, cam.viewProj)
    gl.uniform3fv(voxUSun, sun)
    gl.uniform1f(voxUFog, Number.isFinite(e.fog) ? e.fog : 0)
    gl.uniform3fv(voxUCamPos, cam.eye)
    // 光照输入：太阳方向和天空色。缺值时给安全默认（朝上、灰蓝），
    // 否则第一帧的 uniform 还是 0，画面会全黑。
    if (voxUSunDir) gl.uniform3fv(voxUSunDir, e.sunDir || [0.0, 1.0, 0.0])
    if (voxUSkyTop) gl.uniform3fv(voxUSkyTop, e.zenith || [0.45, 0.60, 0.85])
    if (voxUSkyHorizon) gl.uniform3fv(voxUSkyHorizon, e.horizon || [0.78, 0.85, 0.92])
    if (voxUTime) gl.uniform1f(voxUTime, Number.isFinite(e.time) ? e.time : 0)
    if (voxUFlow) gl.uniform1f(voxUFlow, flowStrength)
    // 材质质感表：每帧传（256 字节 ×2，可忽略）。
    // 放在这里而不是创建时，是因为程序会被 dispose/重建。
    if (voxUMatRough && matRoughTable) gl.uniform1fv(voxUMatRough, matRoughTable)
    if (voxUMatMetal && matMetalTable) gl.uniform1fv(voxUMatMetal, matMetalTable)
    if (voxUMatAlpha && matAlphaTable) gl.uniform1fv(voxUMatAlpha, matAlphaTable)

    // ---- PASS 1: opaque ----
    // Only buckets that actually hold opaque blocks are touched.
    gl.depthMask(true)
    gl.disable(gl.BLEND)
    for (let i = 0; i < BUCKET_COUNT; i++) {
      if (bucketInst[i] === 0) continue
      gl.bindVertexArray(bucketVao[i])
      gl.drawElementsInstanced(gl.TRIANGLES, voxIndexCount, gl.UNSIGNED_SHORT, 0, bucketInst[i])
    }

    // ---- PASS 2: glass ----
    // Two rules make glass read as glass:
    //   1. depth writes OFF -- a pane must not hide what is behind it.
    //   2. farthest bucket first -- alpha blending is order dependent,
    //      and bucket order alone is fixed by index, not by distance.
    // Sorting is over BUCKET_COUNT (36) entries, so it costs nothing.
    let anyGlass = false
    for (let i = 0; i < BUCKET_COUNT; i++) if (bucketGlassInst[i] > 0) { anyGlass = true; break }
    if (anyGlass) {
      const order = []
      for (let i = 0; i < BUCKET_COUNT; i++) {
        if (bucketGlassInst[i] === 0) continue
        // bucket centre in metres
        const bx = (i % BUCKET_N) * BUCKET_M + BUCKET_M * 0.5 - HALF
        const bz = Math.floor(i / BUCKET_N) * BUCKET_M + BUCKET_M * 0.5 - HALF
        const dx = bx - cam.eye[0], dz = bz - cam.eye[2]
        order.push([dx * dx + dz * dz, i])
      }
      order.sort((a, b) => b[0] - a[0])   // far to near

      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
      gl.depthMask(false)
      for (const item of order) {
        const i = item[1]
        gl.bindVertexArray(bucketGlassVao[i])
        // Glass has its own buffer, so the instance offset argument is 0.
        gl.drawElementsInstanced(gl.TRIANGLES, voxIndexCount, gl.UNSIGNED_SHORT, 0, bucketGlassInst[i])
      }
      gl.depthMask(true)
      gl.disable(gl.BLEND)
    }
    gl.bindVertexArray(null)
  }

  // ============================================================
  //  七、渲染
  // ============================================================
  // 调用方负责开 DEPTH_TEST / CULL_FACE，并在 finally 里还原到约定末态。
  // env 由引擎每帧传进来（太阳方向/颜色/天空色/雾），这里只读不改。
  function draw(cam, env) {
    // 【先推进 AI 队列，再做任何渲染早退】
    // 以前 draw 开头是 `if (!ready || !visible || disposed || !groundProg) return`，
    // 而 pumpAI() 在 drawVoxels() 里 —— 于是「方块大陆」没打开（visible=false）时，
    // 队列永远不推进，指令全沉底，query 里只是一个 done:0 的数字，看着像渲染问题。
    // 数据层必须独立于可见性：看不见也要继续长。
    // pumpAI 只动数据结构；flushVoxels 要 GL，所以只在资源就绪时才做。
    if (!disposed) {
      try { pumpAI() } catch (e) { /* 队列推进不影响渲染 */ }
      if (ready && groundProg) { try { flushVoxels() } catch (e) { /* 同上 */ } }
    }
    if (!ready || !visible || disposed || !groundProg) return
    if (!cam || !cam.viewProj) return

    const e = env || {}
    const sunDir = e.sunDir || [0.0, 1.0, 0.0]
    const sunColor = e.sunColor || [1.0, 1.0, 1.0]
    const skyTop = e.zenith || [0.5, 0.6, 0.8]
    const skyHorizon = e.horizon || [0.8, 0.85, 0.9]
    const fog = Number.isFinite(e.fog) ? e.fog : 0
    // 记住这一帧的相机，供拾取用
    if (e.vpInv) lastVpInv = e.vpInv
    if (Number.isFinite(e.screenW) && e.screenW > 0) lastW = e.screenW
    if (Number.isFinite(e.screenH) && e.screenH > 0) lastH = e.screenH

    // ---- 底座（大陆）----
    // 【两个独立开关】showPlate / showBuild
    //   只关底座 → 建筑浮在海面/草地上 = 「降临」效果
    //   只关建筑 → 只剩一块空工地
    //   都关     → 这一层整个不画（创世大陆不存在）
    // 所以底座和方块必须各自判断，不能共用一个 visible。
    if (showPlate) {
      gl.useProgram(groundProg)
      gl.uniformMatrix4fv(uVP, false, cam.viewProj)
      gl.uniform3fv(uEye, cam.eye)
      gl.uniform3fv(uSunDir, sunDir)
      gl.uniform3fv(uSunColor, sunColor)
      gl.uniform3fv(uSkyTop, skyTop)
      gl.uniform3fv(uSkyHorizon, skyHorizon)
      gl.uniform1f(uFog, fog)
      gl.uniform1f(uTime, e.time || 0)
      gl.uniform1f(uGridOn, 1.0)
      gl.bindVertexArray(groundVao)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }

    // 空间参考线默认不画。几何和着色器保留，需要调试网格时打开即可。

    // ---- 方块 ----
    // 放在最后：前面地板已经画完。内部自己判脏标记，没修改时几乎零成本。
    // 【不开背面剔除】WebGL 屏幕坐标 y 朝下，投影后绕序会翻一次，
    // CULL_FACE 会把朝向相机的面误判成背面剔掉（方块缺面、能看穿）。
    // 代价是多画背对相机的外表面，但内部面在几何阶段已剔除，量很小。
    // 【队列推进不能挂在渲染开关后面】
    // drawVoxels 里面第一件事就是 pumpAI()。以前这里写成
    //   if (voxProg && showBuild) drawVoxels(...)
    // 于是「建筑显示」关掉（showBuild=false）或者着色器没建起来时，
    // drawVoxels 整个不被调用 → pumpAI 永远不跑 → 队列卡在 done:0 不动，
    // 指令全部石沉大海，而且 query 里只是一个数字不变，看起来像渲染问题。
    // 实测就是踩了这个：parts.方块=false 时队列 stopped，打开后立刻恢复。
    //
    // 数据层必须自己有一个入口，和渲染完全解耦。
    if (voxProg && showBuild) {
      gl.disable(gl.CULL_FACE)
      try { drawVoxels(cam, env) } finally {
        gl.disable(gl.CULL_FACE)
      }
    } else {
      // 看不到也得继续长：推进队列 + 重建顶点缓冲，只是最后不提交绘制
      pumpAI()
      flushVoxels()
    }

    gl.bindVertexArray(null)
  }

  // ============================================================
  //  七、相机（主视角固定方向，只有距离可调）
  // ============================================================
  // 俯角固定（BASE_PITCH），只按 camDist 改斜距 —— 所以是「推拉」，不是「旋转」。
  function eye() {
    const r = Math.cos(BASE_PITCH) * camDist
    const y = Math.sin(BASE_PITCH) * camDist
    // 水平方向保持 BASE_EYE 那个朝向（从 +Z 看过来），只缩放长度
    const ux = BASE_DX / BASE_R
    const uz = BASE_DZ / BASE_R
    return [CAM_TARGET[0] + ux * r, CAM_TARGET[1] + y, CAM_TARGET[2] + uz * r]
  }

  function target() {
    return CAM_TARGET
  }

  // ============================================================
  //  开关
  // ============================================================
  function setVisible(on) {
    const wasVisible = visible
    visible = !!on
    if (visible) attachWheel()
    else detachWheel()
    // 【从关到开的那一次，决定世界里有什么】
    // 优先级：已存档的世界 > 空世界内置的样板凉亭 > 玩家自己搭的（不动）
    //   1. 内存里有东西（同一次生命周期内切过地图）→ 不动，玩家的东西还在
    //   2. 内存空但 localStorage 有存档（刷新过页面）→ 读存档
    //   3. 都没有（第一次进）→ 搭一座凉亭当样板
    //
    // 【但"用户主动拆光"和"第一次进"必须分开】
    // 早先 demolishAll 之后世界是空的，切一次地图（任何 setVisible(true)）
    // 就会走进分支 2/3，把样板凉亭和船重新填回来 —— 用户报的
    // 「demolish all 清不干净」就是这个。现在用 emptiedByUser 记住这一次。
    if (visible && !wasVisible && !emptiedByUser) {
      if (voxels.size === 0) {
        const loaded = loadWorld()
        if (loaded === 0) {
          // 第一次进来：同时搭一艘船（南边）和一座凉亭（中心）
          // 两个样板互为对照 —— 一个是「协议写出来的」，一个是「一块块搭出来的」
          // 注意传 clearFirst=false：先搭的那一个不能把后搭的清掉
          try { buildPavilion(Math.floor(GRID_X / 2), Math.floor(GRID_Z / 2), true) } catch (error) { /* 放不出来也不影响空底板 */ }
          try { buildBoat() } catch (error) { /* 同上 */ }
        }
      }
    }
    return visible
  }
  // 用户（或 AI）主动清空过世界 → 不要再自动回填样板。
  // 只有 resetWorld 会把它清掉（那是"我要重新来一遍"的明确意图）。
  let emptiedByUser = false
  // 引擎交进来的那张 canvas。滚轮是否接管相机要看它。


  // bindCanvas：ocean-engine 在 init 之前调用它。它必须存在——
  // 那句和 init 在同一个 try 块里，函数缺失会抛 TypeError 被吞掉，
  // init 永远不执行，整个方块大陆不显示。本版本不需要 canvas 本身，
  // 滚轮改按光标所在区域判断。
  function bindCanvas() {}

  // 显示/隐藏辅助网格（砖缝）。底座本身不受影响。
  // ocean-engine 每拍都会调，接口必须存在。
  function setGrid(on) {
    showGrid = !!on
    return showGrid
  }

  // 两个子开关：part = "plate"（底座/大陆）或 "build"（建筑）。
  // 两个都关 = 整层退场（归还相机、摘掉滚轮）；只要有一个开着，整层就活着。
  function setPart(part, on) {
    if (part === 'plate') showPlate = !!on
    else if (part === 'build') showBuild = !!on
    else return { showPlate, showBuild, visible }
    const anyOn = showPlate || showBuild
    if (!anyOn) {
      // 两个都关 → 整层退场（相机归还、滚轮摘掉）
      if (visible) setVisible(false)
    } else if (!visible) {
      // 有一个要开，但整层还是关的 → 打开整层
      setVisible(true)
    }
    return { showPlate, showBuild, visible }
  }

  function getParts() {
    return { showPlate, showBuild, visible }
  }

  // 滚轮缩放。
  // 只监听 wheel，不碰 pointerdown/move —— 拖拽类是「壁纸模式下点鱼和地面」
  // 那套交互的地盘（它挂在 document 捕获阶段），两者不能抢。
  let wheelEl = null
  let wheelHandler = null

  // 滚轮归谁？—— 光标在对话区里的时候，归对话区。
  //
  // 【判据只有一条】
  // 打开「看世界」后，光标第一个落点就在输入框里（要打字）。
  // 有字之后想在对话记录里上下翻，光标也还在那一块。
  // 所以只要光标在对话区域里，滚轮就该归它，不该跑去放大缩小地图。
  //
  // 反过来，光标在地图空白处时，滚轮才推拉相机。
  //
  // 【怎么认「对话区域」】
  // 不写死 DSH 的具体选择器（它随时会变），而是往上找：
  // 只要光标所在元素，或它的任意祖先，
  //   · 是可滚动容器（scrollHeight > clientHeight 且有 overflow）
  //   · 或者是输入类元素（input / textarea / contenteditable）
  // 就认为「这里能滚，别抢」。
  //
  // 这条判据不依赖任何具体类名，DSH 改版也不会失效。


  // 这个元素是不是「自己能滚」或「是输入框」
  function isScrollableOrInput(el) {
    if (!el || el.nodeType !== 1) return false
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable) return true
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null
    if (!style) return false
    const oy = style.overflowY
    if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
      if (el.scrollHeight > el.clientHeight + 1) return true
    }
    return false
  }

  function attachWheel() {
    if (wheelHandler) return
    wheelHandler = (e) => {
      if (!visible) return

      // 从光标所在元素往上走，碰到「能滚的」或「输入框」就放手
      let node = e.target
      let depth = 0
      while (node && depth < 12) {
        if (isScrollableOrInput(node)) return
        node = node.parentElement
        depth++
      }

      // deltaY > 0 = 往下滚 = 拉远
      const k = e.deltaY > 0 ? 1.1 : 1 / 1.1
      camDist = Math.max(CAM_DIST_MIN, Math.min(CAM_DIST_MAX, camDist * k))
      e.preventDefault()
    }
    wheelEl = window
    wheelEl.addEventListener('wheel', wheelHandler, { passive: false })
  }
  function detachWheel() {
    if (wheelEl && wheelHandler) wheelEl.removeEventListener('wheel', wheelHandler)
    wheelEl = null
    wheelHandler = null
  }


  // ============================================================
  //  九、清理
  // ============================================================
  function dispose() {
    if (disposed) return
    disposed = true
    // 滚轮监听必须在这里摘掉：不摘的话，插件关掉后 window 上还挂着一个
    // 闭住了整个模块的 handler，重新打开会叠成两份，而且旧的还能改 camDist。
    detachWheel()
    try {
      if (groundVbo) gl && gl.deleteBuffer(groundVbo)
      if (groundVao) gl && gl.deleteVertexArray(groundVao)
      if (groundProg) gl && gl.deleteProgram(groundProg)
      // 方块系统：立方体模板 + 36 个桶的缓冲和 VAO
      if (voxCubeVbo) gl && gl.deleteBuffer(voxCubeVbo)
      if (voxVao) gl && gl.deleteVertexArray(voxVao)
      if (voxProg) gl && gl.deleteProgram(voxProg)
      for (let i = 0; i < BUCKET_COUNT; i++) {
        if (bucketVbo[i]) gl && gl.deleteBuffer(bucketVbo[i])
        if (bucketVao[i]) gl && gl.deleteVertexArray(bucketVao[i])
        bucketVbo[i] = null
        bucketVao[i] = null
        bucketInst[i] = 0
        if (bucketGlassVbo[i]) gl && gl.deleteBuffer(bucketGlassVbo[i])
        if (bucketGlassVao[i]) gl && gl.deleteVertexArray(bucketGlassVao[i])
        bucketGlassVbo[i] = null
        bucketGlassVao[i] = null
        bucketGlassInst[i] = 0
      }
    } catch (error) { /* 上下文已失效 */ }
    voxCubeVbo = null
    voxVao = null
    voxProg = null
    groundVbo = null
    groundVao = null
    groundProg = null
    // 【数据不清空】
    // 不在这里清空世界。
    // 地形切换只是「换个地方看」，退出再回来作品应该还在。
    //
    // 现在区分两种销毁：
    //   dispose()  —— 模块被卸载/重载（离开这块地形）。数据保留在模块里，
    //                 不过脚本重新执行时整个模块是新的，所以真正跨重启的
    //                 持久化要等以后做存档（localStorage）。
    //   clearVoxels() —— 显式清空（玩家按拆除，或者调用方要重置）
    //
    // 注意：这只解决「同一次页面生命周期内切换地形」。
    // 刷新页面 / 重启 DSH 还是会丢 —— 那需要存档，是下一步。
    anyDirty = false
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 0
    ready = false
    visible = false
  }

  // ============================================================
  //  材质表（索引必须和着色器 palette 的顺序一致）
  // ============================================================
  // 39 种材质：0-31 颜色（纯色 → 浅/深 → 中间调），32-38 质感（见下）。
  // 顺序必须和着色器 palette() 一致 —— GLSL 不能让 JS 注入常量表，
  // 两边各存一份没法避免，改一边就必须改另一边。
  const MATERIALS = [
    { id: 0, name: '红', css: '#e62e33' },
    { id: 1, name: '黄', css: '#f2c71a' },
    { id: 2, name: '蓝', css: '#298cf2' },
    { id: 3, name: '白', css: '#f0f0ea' },
    { id: 4, name: '橙', css: '#f27a1a' },
    { id: 5, name: '绿', css: '#33b857' },
    { id: 6, name: '浅红', css: '#f79e9e' },
    { id: 7, name: '浅黄', css: '#fae68c' },
    { id: 8, name: '浅蓝', css: '#99c7fa' },
    { id: 9, name: '浅绿', css: '#a6e6ad' },
    { id: 10, name: '深红', css: '#9e1a1f' },
    { id: 11, name: '深黄', css: '#ad850a' },
    { id: 12, name: '深蓝', css: '#0d296b' },
    { id: 13, name: '深绿', css: '#0f5224' },
    { id: 14, name: '浅棕', css: '#d1ae80' },
    { id: 15, name: '棕', css: '#734d29' },
    { id: 16, name: '深绿松石', css: '#1f7a6b' },
    { id: 17, name: '深灰', css: '#616166' },
    { id: 18, name: '黑', css: '#1a1a1f' },
    { id: 19, name: '粉', css: '#d98ccc' },
    { id: 20, name: '青', css: '#26a6ad' },
    { id: 21, name: '紫', css: '#7347a6' },
    { id: 22, name: '橄榄', css: '#858c38' },
    { id: 23, name: '肤色', css: '#e0b89e' },
    // 24~31：中间调。原有 24 色偏「纯色 + 浅色 + 深色」，
    // 照片里大量是两色之间的过渡（树叶是黄绿之间、天空是蓝青之间），
    // 缺这些时最近匹配会落到浅色系上，加亮就发白。补齐这一段。
    { id: 24, name: '蓝绿', css: '#2d9e8f' },
    { id: 25, name: '孔雀蓝', css: '#1f6f8b' },
    { id: 26, name: '朱红', css: '#c73e2e' },
    { id: 27, name: '玫红', css: '#c94f7c' },
    { id: 28, name: '草绿', css: '#6ba33c' },
    { id: 29, name: '酒红', css: '#7a2e3a' },
    { id: 30, name: '蓝灰', css: '#6b7a8f' },
    { id: 31, name: '暖白', css: '#e8dcc0' },

    // 32~37：质感材质。同样的「颜色」，表面不同。
    // 【为什么不把 rough/metal 写在上面每一项里】
    // 上面 32 项全是哑光非金属（rough 0.85 / metal 0），逐项写是 32 行噪音。
    // 默认值在下面统一补，这里只写「和默认不一样」的那几种 ——
    // 加新材质时也一样：不写就是普通哑光块，行为完全不变。
    // 【玻璃是真透明，不是假通透】
    // alpha < 1 的材质走单独的渲染批次：面的剔除对它不生效（要能看见后面），
    // 绘制顺序按到相机的距离从远到近排，深度写入关闭。
    // 颜色给蓝绿是玻璃的标准观感 —— 厚层会叠出更深的颜色，那是混合自己算的。
    { id: 32, name: '玻璃', css: '#a8d4e0', rough: 0.06, metal: 0.0, alpha: 0.42 },
    // 颜色是偏蓝的冷瓷白，不是纯白 —— 纯白和白/暖白撞色，玩家分不出来。
    { id: 33, name: '白瓷', css: '#ccddff', rough: 0.15, metal: 0.0 },
    { id: 34, name: '金', css: '#d4af37', rough: 0.20, metal: 1.0 },
    { id: 35, name: '银', css: '#c8ccd0', rough: 0.18, metal: 1.0 },
    { id: 36, name: '铜', css: '#b87333', rough: 0.30, metal: 1.0 },
    { id: 37, name: '抛光石', css: '#2a2a30', rough: 0.10, metal: 0.0 },
    { id: 38, name: '磨砂玻璃', css: '#cfe0e8', rough: 0.55, metal: 0.0, alpha: 0.62 },
  ]

  // 没显式写质感/透明度的材质 = 哑光、非金属、完全不透明。
  // 补上默认值，让每项都有这些字段 —— 加新材质时不写就是普通石头。
  {
    const DEFAULT_ROUGH = 0.85
    const DEFAULT_METAL = 0.0
    const DEFAULT_ALPHA = 1.0
    for (const m of MATERIALS) {
      if (typeof m.rough !== 'number') m.rough = DEFAULT_ROUGH
      if (typeof m.metal !== 'number') m.metal = DEFAULT_METAL
      if (typeof m.alpha !== 'number') m.alpha = DEFAULT_ALPHA
    }
  }

  // 材质号 → 是否透明。渲染分两批时查它，别每次去 MATERIALS 里 find。
  // 长度 64 和材质号位宽一致；越界或未定义一律当作不透明（安全侧）。
  const matAlphaTable = new Float32Array(64).fill(1.0)
  for (const m of MATERIALS) {
    if (m.id >= 0 && m.id < 64) matAlphaTable[m.id] = m.alpha
  }
  function isTransparentMat(mat) {
    return (mat >= 0 && mat < 64) ? matAlphaTable[mat] < 0.999 : false
  }

  // ============================================================
  //  仓库：拆下来的砖按材质计数
  // ============================================================
  // 「拆出来的砖要能收起来」的最小实现：
  //   挖一块 / 拆除一片 → 按材质 +1 存进仓库
  //   仓库只记【数量】，不记坐标 —— 所以它是几个数字，不随建筑变大
  //
  // 这正是为什么拆楼不会让内存涨：砖的「个体」不重要，只有「有多少块」重要。
  // 每种材质一个计数槽。当前 32 种（MATERIALS 0~31），数组留到 64 以防以后再加。
  // 【必须是 64，不是 32】材质号位宽已经是 6 位（packed & 63，见 L830），
  // 加新材质时 id 会到 32~63。仓库若仍是 32，addStock 在 i>=32 时静默返回 ——
  // 拆下来的新材质砖会凭空消失，而且不报错。
  const warehouse = new Array(64).fill(0)

  function stockOf(mat) {
    const i = mat | 0
    if (i < 0 || i >= warehouse.length) return 0
    return warehouse[i]
  }
  function addStock(mat, n) {
    const i = mat | 0
    if (i < 0 || i >= warehouse.length) return
    warehouse[i] += n
  }
  function warehouseSnapshot() {
    const out = []
    for (const m of MATERIALS) out.push({ id: m.id, name: m.name, count: warehouse[m.id] })
    return out
  }

  // ============================================================
  //  基础宏：用一条指令生成一片格子
  // ============================================================
  // 全部遵守同一条铁律：宏只产出「坐标列表」，落子在 setVoxel 统一做校验。
  // 这样宏写得再野，越界/超限也会被底层拦住，不会炸世界。
  //
  // 每个宏返回写入的块数，失败返回 0。

  // box：实心长方体。从 (x,y,z) 起，尺寸 sx,sy,sz。
  function macroBox(x, y, z, sx, sy, sz, mat, buildId) {
    let n = 0
    for (let ix = 0; ix < sx; ix++) {
      for (let iy = 0; iy < sy; iy++) {
        for (let iz = 0; iz < sz; iz++) {
          if (setVoxel(x + ix, y + iy, z + iz, mat, buildId)) n++
        }
      }
    }
    return n
  }

  // hollow：空心盒（只留六面壳）。这是建房子最常用的形状 ——
  // 实心 8x8x8 是 512 块，空心只要 296 块，而且内部面还会被剔除。
  function macroHollow(x, y, z, sx, sy, sz, mat, buildId) {
    let n = 0
    for (let ix = 0; ix < sx; ix++) {
      for (let iy = 0; iy < sy; iy++) {
        for (let iz = 0; iz < sz; iz++) {
          const shell = ix === 0 || ix === sx - 1
            || iy === 0 || iy === sy - 1
            || iz === 0 || iz === sz - 1
          if (!shell) continue
          if (setVoxel(x + ix, y + iy, z + iz, mat, buildId)) n++
        }
      }
    }
    return n
  }

  // line：从起点到终点的直线，带一个整数厚度。
  // 用「按最长轴等分取整」而不是三维 Bresenham ——
  // 后者写法多、边界容易错，而这里只需要一条视觉上连得起来的线。
  // steps = 最长轴的距离，每步在三个轴上按比例插值取整，格子一定连在一起。
  function macroLine(x1, y1, z1, x2, y2, z2, mat, buildId, thick) {
    const t = Math.max(1, thick | 0)
    const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1
    const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
    let n = 0
    // steps=0 表示起终点重合，只放一个点
    for (let i = 0; i <= steps; i++) {
      const k = steps === 0 ? 0 : i / steps
      const x = Math.round(x1 + dx * k)
      const y = Math.round(y1 + dy * k)
      const z = Math.round(z1 + dz * k)
      for (let ix = 0; ix < t; ix++) {
        for (let iy = 0; iy < t; iy++) {
          for (let iz = 0; iz < t; iz++) {
            if (setVoxel(x + ix, y + iy, z + iz, mat, buildId)) n++
          }
        }
      }
    }
    return n
  }

  // stairs：楼梯。从 (x,y,z) 起，steps 级，每级沿 +Z 前进一格、向上抬 rise 格。
  function macroStairs(x, y, z, steps, width, mat, buildId, rise) {
    const r = Math.max(1, rise | 0)
    let n = 0
    for (let s = 0; s < steps; s++) {
      for (let w = 0; w < width; w++) {
        if (setVoxel(x + w, y + s * r, z + s, mat, buildId)) n++
        // 每级下面垫实，否则楼梯是悬空的一排
        for (let k = 1; k < r; k++) {
          if (setVoxel(x + w, y + s * r - k, z + s, mat, buildId)) n++
        }
      }
    }
    return n
  }

  // sphere：球（空心壳）。半径 r，中心 (cx,cy,cz)。
  // 空心壳判定：点在球面上 —— 距离 <= r 且 > r-1。
  function macroSphere(cx, cy, cz, r, mat, buildId) {
    const rr = r * r
    const r0 = (r - 1) * (r - 1)
    let n = 0
    for (let ix = -r; ix <= r; ix++) {
      for (let iy = -r; iy <= r; iy++) {
        for (let iz = -r; iz <= r; iz++) {
          const d = ix * ix + iy * iy + iz * iz
          if (d > rr || d <= r0) continue
          if (setVoxel(cx + ix, cy + iy, cz + iz, mat, buildId)) n++
        }
      }
    }
    return n
  }

  // 施工高度：-1 = 自动（落在这一列顶上），0..31 = 固定层。
  // 这是「能盖架空建筑」的关键：凉亭的屋顶必须固定在 y=4 那一层，
  // 不能随着每列已有的高度乱跑。
  let buildY = -1

  // ============================================================
  //  射线拾取：屏幕坐标 → 世界格子
  // ============================================================
  // 三步：
  //   1. 屏幕像素 → NDC
  //   2. NDC 两点（近/远）反投影成世界射线
  //   3. 射线与 y=0 平面求交 → 世界 XZ → 格子坐标
  //
  // 只对 y=0 的底板求交，不做体素 DDA。
  // 理由：现在只有一层地面可点，DDA 穿方块是「往已有方块上叠」才需要的，
  // 那是下一步。这个版本点哪儿就在哪块地砖上放一块。
  //
  // 需要调用方提供 viewProj 和逆矩阵（引擎每帧有，传进来即可）。
  // planeY：射线要和哪个高度的水平面求交（米，默认 0 = 地面）。
  // 点建筑时必须能指定高度 —— 建筑有高度，鼠标点在屋顶上，
  // 用 y=0 求交会落到建筑外侧很远的空地上。
  function pickGroundGrid(sx, sy, viewProjInv, screenW, screenH, planeY) {
    if (!viewProjInv) return null
    // 【坐标必须用 CSS 像素，不能用渲染像素】
    // 引擎传进来的 screenW/H 是 canvas 的绘制尺寸（= window.innerWidth × devicePixelRatio）。
    // 而鼠标事件的 clientX/clientY 是 CSS 像素。直接拿它们去除，在 DPR≠1 的屏幕上
    // 会整体偏掉一半 —— 这就是「鼠标落点和砖块落点没对齐」的真正原因。
    // NDC 是归一化的，所以这里用 CSS 尺寸换算即可，和 canvas 实际分辨率无关。
    const cssW = (window.innerWidth || screenW || 1)
    const cssH = (window.innerHeight || screenH || 1)
    const ndcX = (sx / cssW) * 2 - 1
    const ndcY = 1 - (sy / cssH) * 2
    const m = viewProjInv

    const unproject = (z) => {
      const cx = m[0] * ndcX + m[4] * ndcY + m[8] * z + m[12]
      const cy = m[1] * ndcX + m[5] * ndcY + m[9] * z + m[13]
      const cz = m[2] * ndcX + m[6] * ndcY + m[10] * z + m[14]
      const cw = m[3] * ndcX + m[7] * ndcY + m[11] * z + m[15]
      if (!(Math.abs(cw) > 1e-9)) return null
      return [cx / cw, cy / cw, cz / cw]
    }
    const a = unproject(-1)
    const b = unproject(1)
    if (!a || !b) return null

    const dy = b[1] - a[1]
    if (!(Math.abs(dy) > 1e-9)) return null
    const plane = Number.isFinite(planeY) ? planeY : 0
    const t = (plane - a[1]) / dy     // 求与指定高度平面的交点
    if (!(t > 0)) return null          // 射线朝上，打不到地面
    const wx = a[0] + (b[0] - a[0]) * t
    const wz = a[2] + (b[2] - a[2]) * t

    // 世界坐标（米）→ 格坐标
    // 和渲染那边是同一套换算的逆运算：米 → 格要除以 CELL。
    // 米 → 格要除以 CELL。
    const gx = Math.floor((wx + HALF) / CELL)
    const gz = Math.floor((wz + HALF) / CELL)
    if (gx < 0 || gx >= GRID_X || gz < 0 || gz >= GRID_Z) return null
    return { x: gx, z: gz, wx, wz }
  }

  // 直接落地一座凉亭（和 scenePlan 共用 shapePavilion）
  function buildPavilion(cx, cz, clearFirst) {
    if (clearFirst !== false) clearVoxels()
    const X = Number.isInteger(cx) ? cx : Math.floor(GRID_X / 2)
    const Z = Number.isInteger(cz) ? cz : Math.floor(GRID_Z / 2)
    let n = 0
    shapePavilion(X, Z, (x, y, z, m) => {
      if (setVoxel(x, y, z, m, 'pavilion')) n++
    })
    return n
  }

  // ============================================================
  //  存档：把世界存进 localStorage
  // ============================================================
  // 只解决「刷新页面 / 重开 DSH 之后东西还在」。
  // 存法：一条 "x,y,z,m" 记录一个方块，用逗号拼起来。
  //   6 万块时大约 1.5MB —— localStorage 一般有 5MB 上限，够用。
  //   存之前先看块数，超过 30000 就只存建筑的包围盒提示（不存全量），
  //   避免把 localStorage 写爆导致整个页面功能挂掉。
  //
  // 这不是最终方案（最终该用 IndexedDB），但够把「刷新就没了」这个痛点解决掉。
  // v2：材质从「白玉/石头/木头」换成「红/绿/蓝」。
  // 键名也一起升版 —— 否则会读到旧存档里的材质编号，
  // 那批编号在旧方案里代表白玉，新方案里变成红色，看着像数据坏了。
  const SAVE_KEY = 'dsh-weather-sandbox/voxel-world-v2'
  const SAVE_MAX = 30000

  function saveWorld() {
    try {
      if (voxels.size > SAVE_MAX) return false
      const parts = []
      for (const [k, m] of voxels) {
        const [x, y, z] = unkey(k)
        parts.push(x + ',' + y + ',' + z + ',' + m)
      }
      const text = parts.join(';')
      window.localStorage.setItem(SAVE_KEY, text)
      return true
    } catch (error) {
      // 配额满了 / 隐私模式禁用了 localStorage，都安静失败
      return false
    }
  }

  function loadWorld() {
    try {
      const text = window.localStorage.getItem(SAVE_KEY)
      if (!text) return 0
      voxels.clear()
      voxelOwner.clear()
      buildingAnchor.clear()
      buildingRot.clear()
      buildings.clear()
      // boundsCache 也要清：它按 buildId 缓存包围盒，
      // 不清的话加载新存档后会读到上一份世界的包围盒 ——
      // 旋转轴、拾取范围、快照锚点全都会错。
      boundsCache.clear()
      let n = 0
      for (const rec of text.split(';')) {
        if (!rec) continue
        const p = rec.split(',')
        if (p.length < 4) continue
        const x = +p[0], y = +p[1], z = +p[2], m = +p[3]
        if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) continue
        // 直接写 map（不走 setVoxel）：load 时要的是「重建」，不需要逐块触发脏标记逻辑
        voxels.set(vkey(x, y, z), Number.isInteger(m) ? m : 0)
        let set = buildings.get('saved')
        if (!set) { set = new Set(); buildings.set('saved', set) }
        set.add(vkey(x, y, z))
        n++
      }
      // 全部标脏，下一帧统一重建
      for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
      anyDirty = true
      return n
    } catch (error) {
      return 0
    }
  }

  function clearSave() {
    try { window.localStorage.removeItem(SAVE_KEY) } catch (error) { /* 忽略 */ }
  }

  // ============================================================
  //  撤销栈
  // ============================================================
  // 记录「每一次操作改了什么」，撤销一次就回到操作之前。
  // 粒度是【一次操作】不是一块：拖一下放 5 块 = 一条记录，不用点 5 下。
  //   { type: 'add',    cells: [...] }  撤销 = 删掉这些块
  //   { type: 'remove', cells: [...] }  撤销 = 放回这些块
  // 上限 200 步，再旧的丢掉（内存可控，实际拖动一般就几步）。
  const UNDO_MAX = 200
  const undoStack = []
  // 当前正在累积的操作。开工时 beginOp()，结束时 endOp()。
  // 拖动过程中每一块都进同一个 op，松手才提交 —— 这样「拖一下」= 一个撤销步。
  let pendingOp = null

  function beginOp() {
    // 上一个没提交就丢掉（一般不会发生，防御性）
    pendingOp = { cells: [] }
  }

  function noteCell(x, y, z, mat, isAdd) {
    if (!pendingOp) return
    pendingOp.cells.push([x, y, z, mat, isAdd ? 1 : 0])
  }

  function endOp() {
    if (!pendingOp) return null
    const cells = pendingOp.cells
    pendingOp = null
    if (!cells.length) return null
    undoStack.push(cells)
    if (undoStack.length > UNDO_MAX) undoStack.shift()
    return cells.length
  }

  // 撤销一步。返回 { type, count } 或 null（没东西可撤）
  function undo() {
    const cells = undoStack.pop()
    if (!cells) return null
    let n = 0
    // 【这里不能用 setVoxel / removeVoxel】
    // 那两个会调 noteCell 把撤销本身也记进新的操作里，导致撤销的撤销乱套。
    // 所以这里直接改 map + 标脏，走一条不记账的快路。
    for (const [x, y, z, mat, wasAdd] of cells) {
      const k = vkey(x, y, z)
      if (wasAdd) {
        // 「放」的逆操作是删，删掉的砖进仓库（和挖掉一致）
        const cur = voxels.get(k)
        if (cur !== undefined) {
          voxels.delete(k)
          voxelOwner.delete(k)
          addStock(matOf(cur), 1)   // 打包值先解包
          for (const set of buildings.values()) set.delete(k)
          markDirtyAt(x, z)
          n++
        }
      } else {
        // 「删」的逆操作是放回
        if (!voxels.has(k)) {
          voxels.set(k, mat | 0)
          addStock(mat | 0, -1)
          const bid = 'undo'
          let set = buildings.get(bid)
          if (!set) { set = new Set(); buildings.set(bid, set) }
          set.add(k)
          markDirtyAt(x, z)
          n++
        }
      }
    }
    anyDirty = true
    return { count: n, remaining: undoStack.length }
  }

  function canUndo() { return undoStack.length > 0 }
  function undoDepth() { return undoStack.length }
  function clearUndo() { undoStack.length = 0; pendingOp = null }

  // 标一个格及其 6 个邻居所在的桶为脏（邻居的面可能因此要重算）。
  // 桶按 XZ 二维分，y 不影响归属，所以只查两个方向。
  function markDirtyAt(x, z) {
    bucketDirty[bucketOf(x, z)] = 1
    for (const f of FACES) {
      const nx = x + f[0], nz = z + f[2]
      if (nx >= 0 && nx < GRID_X && nz >= 0 && nz < GRID_Z) bucketDirty[bucketOf(nx, nz)] = 1
    }
  }

  // ============================================================
  //  AI 模式：文本指令 → 解析 → 分帧生成
  // ============================================================
  //
  // 设计契约：AI 不吐坐标，只吐一句话；解析器展开成分帧生成，
  // 看得见方块一块块长出来，而且不卡。
  //
  // 【指令格式不在这里列举】
  // 权威清单在 parseCommands 里（读代码就是读规格），
  // 给 AI 看的那份在 index.js 各工具的 description。
  // 不在这里抄指令清单：过时的注释比没有注释更坏。

  // ---- 分帧队列 ----
  // 每条任务 = 一个宏展开后的坐标数组 + 当前进度。
  // 每帧每个任务最多处理 PER_FRAME 块 —— 超过就留到下一帧。
  // 每帧预算（块）。用 let 而不是 const：UI 上的「生长速度」要能改它。
  // 60 是默认值 —— 60fps 下约 3600 块/秒，一块 500 块的房子 2~3 秒长完，
  // 既看得见生长过程，又不至于等太久。
  let PER_FRAME = 60
  let aiQueue = []        // [{ name, cells:[[x,y,z,mat],...], at:0 }]
  let aiDone = 0          // 本批已完成块数
  let aiTotal = 0         // 本批总块数
  let aiActive = false

  // 解析一段文本，产出任务列表（只解析，不生成）。
  //
  // 【frame：先立轴，再说方位】
  // 用 box 建楼得自己算「南墙 z 等于几」，六个数字错一个整堵墙就歪。
  // 立轴之后所有指令用方位词，坐标由这里算：
  //   frame 88 88 111 103      ← 这块地 x 88..111，z 88..103
  //   wall 南 高8 厚2          ← 贴着南边立墙
  //   door 南 中心 宽8 高6     ← 南墙正中间开门
  // frame 跟着指令流走：写一条之后，后面的方位指令都相对它；frame off 回到纯坐标。

  // frame 当前值：{ x1, z1, x2, z2, y } —— y 是当前的施工高度
  // null 表示没有 frame，后面的方位指令会报错（而不是猜一个）
  //
  // 【必须每批重置，不能跨调用留着】
  // frameCur 是解析器的状态，而一次 submitAI 是「一次投入」。上一次投入立的 frame
  // 如果留到下一次，AI 忘了写 frame 时不会报错，而是【悄悄盖到上一栋楼的地上】。
  // 实测：第一次 frame 100 100，第二次只写 wall 北，墙直接建到了 100,100 ——
  // 建楼的人完全看不出错在哪。所以 parseCommands 开头一律清空。
  let frameCur = null

  // 方位词 → 那条边的矩形
  // 返回 { x, z, w, d, axis }：
  //   axis='x' 表示这条边沿 X 方向延伸（南/北墙），厚在 Z 上加
  //   axis='z' 表示沿 Z 方向延伸（东/西墙），厚在 X 上加
  function frameEdge(side, thick) {
    if (!frameCur) return null
    const { x1, z1, x2, z2 } = frameCur
    const w = x2 - x1 + 1
    const d = z2 - z1 + 1
    const th = Math.max(1, thick | 0)
    switch (side) {
      case '南': return { x: x1, z: z2 - th + 1, w, d: th, axis: 'x' }
      case '北': return { x: x1, z: z1, w, d: th, axis: 'x' }
      case '西': return { x: x1, z: z1, w: th, d, axis: 'z' }
      case '东': return { x: x2 - th + 1, z: z1, w: th, d, axis: 'z' }
      default: return null
    }
  }

  // 在一条边上定位：offset 是「沿着边方向」的偏移，align 是 'left'|'center'|'right'
  // 返回起始坐标和长度。长度超过边长就截断（不报错，画得出来最重要）。
  function frameSpan(edge, offset, size, align) {
    const along = edge.axis === 'x' ? edge.w : edge.d
    const len = Math.max(1, Math.min(Math.max(1, size | 0), along))
    let start
    if (align === 'center') {
      start = Math.floor((along - len) / 2)
    } else if (align === 'right') {
      start = along - len - Math.max(0, offset | 0)
    } else {
      // 默认 left
      start = Math.max(0, offset | 0)
    }
    start = Math.max(0, Math.min(start, along - len))
    return { start, len }
  }

  // 把一条边 + 偏移 + 尺寸，换算成实际格坐标
  function framePlace(edge, offset, size, align) {
    const sp = frameSpan(edge, offset, size, align)
    if (edge.axis === 'x') {
      return { x: edge.x + sp.start, z: edge.z, w: sp.len, d: edge.d }
    }
    return { x: edge.x, z: edge.z + sp.start, w: edge.w, d: sp.len }
  }

  // 把「墙 + 门/窗」这类指令展开成 box 任务
  // cells 由调用方收集：这里是纯函数，产出 [{x,y,z,w,h,d,mat,hollow}]
  function frameWallBox(place, y, h, mat) {
    return { x: place.x, y, z: place.z, w: place.w, h: Math.max(1, h | 0), d: place.d, mat: mat | 0 }
  }

  // ---- ↺ 循环：repeat N { ... } [dx dy dz] ----
  // 把大括号里的指令整体复制 N 次，第 k 次整体平移 (k*dx, k*dy, k*dz)。
  //   例：repeat 5 { box 0 0 0 1 8 1 1 } 4 0 0   ← 一排 5 根柱子
  //
  // 【为什么是前处理而不是一条新指令】
  // repeat 包住的是「任意指令」，包括 frame/wall 那种不是纯数字的。
  // 把它当普通指令就得给每个分支都加平移逻辑；当文本展开则一次解决所有指令。
  //
  // 括号内可以有嵌套大括号，也可以有分号/换行。这里做最朴素的花括号配对，
  // 不配对就报错（宁可报错，不要悄悄少建）。
  function expandRepeats(text, errors) {
    if (text.indexOf('repeat') < 0) return text
    // 嵌套：把一段展开后里面可能还有 repeat，写到某个点开始一直没变就停。
    // 加深度上限 —— 有人写 repeat 20 { repeat 20 { repeat 20 {...} } } 时
    // 展开结果是 8000 份文本，不设上限会直接卡死。
    let cur = String(text)
    for (let depth = 0; depth < 6; depth++) {
      const next = expandOnce(cur, errors)
      if (next === cur || next.indexOf('repeat') < 0) return next
      cur = next
    }
    errors.push('repeat 嵌套超过 6 层，后面的不再展开')
    return cur
  }

  function expandOnce(text, errors) {
    const src = String(text)
    let out = ''
    let i = 0
    while (i < src.length) {
      const m = /repeat\s+(\d+)\s*\{/i.exec(src.slice(i))
      if (!m) { out += src.slice(i); break }
      out += src.slice(i, i + m.index)
      const want = parseInt(m[1], 10)
      const count = Math.min(500, Math.max(1, want))
      // 截断了要说 —— 悄悄少建 500 次比报错更糟
      if (want > 500) errors.push('repeat ' + want + ' 超过上限，只重复了 500 次')
      const bodyStart = i + m.index + m[0].length
      // 花括号配对
      let depth = 1
      let j = bodyStart
      while (j < src.length && depth > 0) {
        if (src[j] === '{') depth++
        else if (src[j] === '}') depth--
        j++
      }
      if (depth !== 0) {
        errors.push('repeat 的大括号没有闭合，后面的内容全部忽略')
        return out
      }
      const body = src.slice(bodyStart, j - 1)
      // 大括号后面可以跟 3 个平移量
      const tail = /^\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)/.exec(src.slice(j))
      const dx = tail ? Number(tail[1]) : 0
      const dy = tail ? Number(tail[2]) : 0
      const dz = tail ? Number(tail[3]) : 0
      const next = j + (tail ? tail[0].length : 0)
      // 展开：每轮把 body 整体平移。不解析 body，所以嵌套指令也能用。
      for (let k = 0; k < count; k++) out += shiftNumbers(body, dx * k, dy * k, dz * k) + ';'
      i = next
    }
    return out
  }

  // 把一段文本里的坐标数字整体加偏移量。用于 repeat 的平移。
  //
  // 【只动坐标，不动指令名】
  // 所有几何指令的前 3 个数字都是 (x, y, z)。line 有 6 个坐标。
  // 但绝不能盲目替换所有数字 —— 实测 `frame2d` 里的 2 被当成坐标平移，
  // 展开成 frame2d/frame6d/frame10d，后三条全成了「不认识的指令」。
  // 做法：每段先切出指令名，只对剩下的部分做数字替换。
  function shiftNumbers(body, dx, dy, dz) {
    if (!dx && !dy && !dz) return body
    const d = [dx, dy, dz]
    return body.split(';').map((seg) => {
      // 保留前导空白 + 指令名，只平移后面的数字。
      // 指令名可能自带数字（frame2d），所以名字部分要吞掉 ["A-Za-z_][A-Za-z0-9_]*。
      const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)([\s\S]*)$/.exec(seg)
      if (!m) return seg
      const [, lead, name, rest] = m
      const isLine = name.toLowerCase() === 'line'
      let n = 0
      const shifted = rest.replace(/-?\d+/g, (tok) => {
        const idx = n++
        // 前 3 个总是坐标；line 的第 4~6 个也是坐标
        if (idx < 3 || (isLine && idx < 6)) return String(Number(tok) + d[idx % 3])
        return tok
      })
      return lead + name + shifted
    }).join(';')
  }

  function parseCommands(text) {
    const tasks = []
    const errors = []
    // 认不出来的参数键（如「厚2」敲成了「厚度2」）。只记不改：引擎照旧用默认值，
    // 但 submitAI 会把它写进返回值 —— 静默兜底改成明示兜底。
    const unknown = []
    // 发光档被夹住的次数。必须声明在函数作用域：clampGlow 在每行的循环体内部，
    // 声明在那一层就变成「每行清零」，而且函数末尾的 return 根本看不见它。
    let glowClamped = 0
    // 【每批重新开始：清掉上一批留下的 frame】
    // 详见 frameCur 的声明处。不清的话，忘写 frame 的指令会沿用上一批的地。
    frameCur = null
    if (!text || typeof text !== 'string') return { tasks, errors: ['空指令'], unknown }
    // 先把 repeat 展开成普通指令文本，后面的解析器完全不用知道循环的存在
    text = expandRepeats(text, errors)

    for (const raw of text.split(/[\n;]/)) {
      const line = raw.trim()
      if (!line) continue
      const p = line.split(/\s+/)
      const cmd = p[0].toLowerCase()
      const num = (i) => {
        const v = Number(p[i])
        return Number.isFinite(v) ? Math.trunc(v) : NaN
      }
      // 从 from 到 to 这些位置是否都是合法数字。to 省略时只查 from 这一个。
      // 【必须处理 to 省略】
      // 以前写成只支持 (a,b) 签名，表驱动里有 okNums(8) 这种单参调用：
      // to 是 undefined，`i <= undefined` 一次都不循环，直接返回 true，
      // 于是「可选参数存在与否」永远判成存在，取到一个 NaN。
      // node --check 查不出这种错，是回归测试抓到的。
      const okNums = (from, to) => {
        const end = Number.isFinite(to) ? to : from
        for (let i = from; i <= end; i++) if (!Number.isFinite(num(i))) return false
        return true
      }
      // 发光档只允许 0..7。超了就夹住，NaN 给 0 —— 和 setVoxel 的限制一致。
      // 夹住是对的（比报错温和），但完全不出声会让 AI 以为 9 档生效了，所以记个数回去。
      const clampGlow = (v) => {
        if (!Number.isFinite(v)) return 0
        const g = Math.trunc(v)
        if (g > 7 || g < 0) glowClamped++
        return Math.max(0, Math.min(7, g))
      }

      // ---- 键值对参数：让参数顺序无关，AI 不必记位置 ----
      //   wall 北 高8 厚2 材质1      ← 带名字，随便写
      //   wall 北 8 2 1             ← 也可以纯数字
      // 返回 { 高:8, 厚:2, 材质:1, _nums:[8,2,1] }
      // 中文名和英文名都认，避免 AI 记不住用哪种。
      // 【认不出来的键名要记下来】
      // 以前 `wall 南 高8 厚度2` 里的「厚度2」匹配不上任何键，被直接吞掉 ——
      // 墙还是按默认厚 2 建，AI 以为改过。6.14 的「传错参数名，忽略，用 defaults」
      // 就在这里。现在记进 unknown，由 submitAI 汇总成 warning 报回去。
      const kv = (from) => {
        const out = { _nums: [], _unknown: [] }
        for (let i = from; i < p.length; i++) {
          const tok = p[i]
          const m2 = tok.match(/^([\u4e00-\u9fa5a-zA-Z_]+)(-?\d+)$/)
          if (m2) {
            const key = m2[1].toLowerCase()
            out[key] = Number(m2[2])
          } else if (/^-?\d+$/.test(tok)) {
            out._nums.push(Number(tok))
          } else {
            out._unknown.push(tok)
          }
        }
        return out
      }
      // 取值：先按名字找（中英文都试），找不到就按顺序取第 n 个数字
      // 顺便把「一个数字对应的名字都没命中」的键记下来。
      // 典型错法：把「材质」写成「材料」，参数就被无声吞掉，引擎用默认材质。
      const pick = (obj, names, nth, dflt) => {
        for (const nm of names) {
          if (Number.isFinite(obj[nm])) return obj[nm]
        }
        if (Number.isFinite(obj._nums[nth])) return obj._nums[nth]
        return dflt
      }
      // 把这一行认不出来的键名收进 unknown（带上是哪一行，AI 好定位）
      // 两类都算：
      //   ① 根本没被正则匹配成键的裸词（_unknown）
      //   ② 匹配成了键、但这个指令没认这个名字的（如「厚度2」—— 墙只认 厚/厚t/t）
      const noteUnknown = (obj, names) => {
        if (!obj) return
        if (obj._unknown && obj._unknown.length) {
          for (const t of obj._unknown) unknown.push(line + ' 里的「' + t + '」不认识，已忽略')
        }
        if (Array.isArray(names)) {
          for (const k of Object.keys(obj)) {
            if (k === '_nums' || k === '_unknown') continue
            if (names.includes(k)) continue
            unknown.push(line + ' 里的「' + k + (Number.isFinite(obj[k]) ? obj[k] : '') + '」不被这个指令接受（它只认 ' + names.join('/') + '），已忽略')
          }
        }
      }

      // ---- frame：立轴 ----
      if (cmd === 'frame') {
        // frame x1 z1 x2 z2 [y]   —— 立一块地，可选起始高度
        // frame off               —— 取消，回到纯坐标模式
        //
        // 【为什么要有可选 y】
        // 收分塔、退台、台地的做法是「每层换一块更小的地、再抬高一点」。
        // 原来的 frame 只记 x/z，重立时 y 归零 —— 第二层又落回地面，
        // 塔永远叠不起来。加上 y 之后：
        //   frame 100 100 109 109   ← 底层，从 y=0 起
        //   wall 南 高8 ...         ← 墙从 0 长到 8
        //   frame 101 101 108 108 8 ← 换地，从 y=8 起（正好接在墙顶）
        //   wall 南 高6 ...
        // 不写 y 就和以前完全一样（归零），老指令不受影响。
        if (p[1] === 'off' || p[1] === 'none') {
          frameCur = null
          continue
        }
        if (p.length < 5 || !okNums(1, 4)) {
          errors.push(line + ' <-- frame 需要 4 个坐标 x1 z1 x2 z2 [y]')
          continue
        }
        // frame 最多 5 个参数（4 个坐标 + 可选 y）。多出来的以前被无声丢掉：
        //   `frame 100 100 105 106 floor 17 wall 南 高4` → ok:true、total:0、零报错。
        // repeat 的循环体里忘写分号就会展开成这样，整段消失且看不出来。
        if (p.length > 6) {
          errors.push(line + ' <-- frame 后面多了 ' + (p.length - 6) + ' 个参数（'
            + p.slice(6).join(' ') + '），是不是漏了分号或者换行？')
          continue
        }
        const ax = Math.min(num(1), num(3)), bx = Math.max(num(1), num(3))
        const az = Math.min(num(2), num(4)), bz = Math.max(num(2), num(4))
        const baseY = p.length >= 6 && okNums(5) ? Math.max(0, num(5)) : 0
        frameCur = { x1: ax, z1: az, x2: bx, z2: bz, y: baseY, top: baseY }
        continue
      }

      // ---- 方位指令：全部相对当前 frame ----
      // 这些指令的共同点：第一个参数是方位词，不是数字。
      if (cmd === 'floor' || cmd === 'ceil') {
        // floor 材质2 [y3]      铺满整块地
        // ceil  材质1 y10       盖一层顶
        if (!frameCur) { errors.push(line + ' <-- 先写 frame 立轴'); continue }
        const o = kv(1)
        const fm = pick(o, ['材质', 'mat', 'm'], 0, NaN)
        if (!Number.isFinite(fm)) { errors.push(line + ' <-- 需要材质 0/1/2'); continue }
        // floor 的默认高度 = 当前 frame 的起始高度（不是写死的 0）——
        // 「换一块地、抬高一点、再铺一层」是台地的基本写法。
        // ceil 的默认高度 = 当前 frame 的墙顶。
        const fy = pick(o, ['y', '高', 'base'], 1, cmd === 'ceil' ? (frameCur.top | 0) : (frameCur.y | 0))
        const fw = frameCur.x2 - frameCur.x1 + 1
        const fd = frameCur.z2 - frameCur.z1 + 1
        const fyT = Math.trunc(fy)
        tasks.push({ name: 'box', args: [frameCur.x1, fyT, frameCur.z1, fw, 1, fd, fm] })
        // 【floor 铺完把地面抬高一层】
        // 否则 `floor; wall 高4` 里墙会从 y=0 起建，那一行正好撞上地板、
        // 被 setVoxel 静默跳过 —— 墙永远少一行，而且没有任何提示。
        // 抬高之后：地板在 y，墙从 y+1 起，正好接上。
        // 显式写了 y 的 floor 同样抬高（它是"这一层的地面"）。
        if (cmd === 'floor' && fyT + 1 > (frameCur.y | 0)) frameCur.y = fyT + 1
        if (fyT + 1 > (frameCur.top | 0)) frameCur.top = fyT + 1
        // floor/ceil 只认材质和高度，没有「厚」
        noteUnknown(o, ['材质', 'mat', 'm', 'y', '高', 'base'])
        continue
      }

      if (cmd === 'wall') {
        // wall 南|北|东|西 高8 厚2 材质1 y0
        // 纯数字也行：wall 南 8 2
        const side = p[1]
        if (!frameCur) { errors.push(line + ' <-- 先写 frame 立轴'); continue }
        if (!['南', '北', '东', '西'].includes(side)) {
          errors.push(line + ' <-- 方位要写 南/北/东/西')
          continue
        }
        const o = kv(2)
        const wh = Math.max(1, pick(o, ['高', 'h', 'height'], 0, 8))
        const wt = Math.max(1, pick(o, ['厚', 't', 'thick'], 1, 2))
        const wm = pick(o, ['材质', 'mat', 'm'], 2, 1)
        const wy = pick(o, ['y', '底', 'base'], 3, frameCur.y | 0)
        const ed = frameEdge(side, wt)
        const wyT = Math.trunc(wy), whT = Math.trunc(wh)
        // 记住这条边的墙厚：door/win 要按真实墙厚开洞。
        // 以前 door/win 里写死 frameEdge(side, 2)，墙厚 1 时洞口落到墙外一格、
        // 窗台还会在墙外凭空多出一排方块。frame 重立时 th 自然丢掉，不用清。
        if (!frameCur.th) frameCur.th = {}
        frameCur.th[side] = Math.max(1, Math.trunc(wt))
        tasks.push({ name: 'box', args: [ed.x, wyT, ed.z, ed.w, whT, ed.d, wm] })
        // 记住墙顶：屋顶默认盖在这里，不用再让 AI 算 y
        if (wyT + whT > (frameCur.top | 0)) frameCur.top = wyT + whT
        // wall 认「高/厚/材质/y」四组键，中英文都算
        noteUnknown(o, ['高', 'h', 'height', '厚', 't', 'thick', '材质', 'mat', 'm', 'y', '底', 'base'])
        continue
      }

      if (cmd === 'roof') {
        // roof 收分1 层4 每层1 材质2 y10
        // 纯数字：roof 1 4
        if (!frameCur) { errors.push(line + ' <-- 先写 frame 立轴'); continue }
        const o = kv(1)
        const inset = Math.max(0, pick(o, ['收分', 'inset', '缩'], 0, 1))
        const levels = Math.max(1, pick(o, ['层', '层数', 'levels', 'n'], 1, 3))
        const rh = Math.max(1, pick(o, ['每层', '每层高', 'step', 'h'], 2, 1))
        const rm = pick(o, ['材质', 'mat', 'm'], 3, 2)
        const ry = pick(o, ['y', '底', 'base'], 4, frameCur.top | 0)
        noteUnknown(o, ['收分', 'inset', '缩', '层', '层数', 'levels', 'n', '每层', '每层高', 'step', 'h', '材质', 'mat', 'm', 'y', '底', 'base'])
        let rx = frameCur.x1, rz = frameCur.z1
        const rw = frameCur.x2 - frameCur.x1 + 1
        const rd = frameCur.z2 - frameCur.z1 + 1
        let ry2 = Math.trunc(ry)
        for (let k = 0; k < Math.trunc(levels); k++) {
          const cw = rw - Math.trunc(inset) * 2 * k
          const cd = rd - Math.trunc(inset) * 2 * k
          if (cw <= 0 || cd <= 0) break
          tasks.push({ name: 'box', args: [rx + Math.trunc(inset) * k, ry2, rz + Math.trunc(inset) * k, cw, Math.trunc(rh), cd, rm] })
          ry2 += Math.trunc(rh)
        }
        continue
      }

      if (cmd === 'door' || cmd === 'win') {
        // door 南|北|东|西 偏移 宽 高 [材质] [y]
        // win  同上，但默认开在墙中间高度
        // 偏移可以写 中心 / 左N / 右N
        const side = p[1]
        if (!frameCur) { errors.push(line + ' <-- 先写 frame 立轴'); continue }
        const isDoor = cmd === 'door'
        // 墙厚用 wall 记下的真实厚度（这一边没写过 wall 才退回 2）
        const th = (frameCur.th && frameCur.th[side]) || 2
        const edge = frameEdge(side, th)
        if (!edge) { errors.push(line + ' <-- 方位要写 南/北/东/西'); continue }

        // 解析偏移：中心 / 左3 / 右2 / 数字
        let offset = 0
        let align = 'left'
        const offTok = p[2] || '中心'
        if (offTok === '中心' || offTok === 'center' || offTok === 'c') {
          align = 'center'
        } else if (offTok.startsWith('左')) {
          align = 'left'
          offset = Number(offTok.slice(1)) || 0
        } else if (offTok.startsWith('右')) {
          align = 'right'
          offset = Number(offTok.slice(1)) || 0
        } else {
          align = 'left'
          offset = Number(offTok) || 0
        }

        // 【宽/高/材质/y 必须走 kv + pick，不能用裸 num()】
        // 以前写的是 num(3)/num(4)：`宽3 高3` 这种键值写法 Number('宽3') = NaN，
        // 于是永远落到默认值 4×6，而且一个字都不报 —— AI 以为门是 3×3 的。
        // 实测：7×5 的墙上 `door 南 中心 宽3 高3` 挖掉了 4 列 × 5 层（整墙通高）。
        // 偏移那块（中心/左N/右N）不是键值对，先判断它在不在，再决定从哪开始收键值。
        const hasOff = /^(中心|center|c|左-?\d+|右-?\d+|-?\d+)$/.test(p[2] || '')
        const o = kv(hasOff ? 3 : 2)
        const dw = Math.max(1, Math.trunc(pick(o, ['宽', 'w', 'width'], 0, isDoor ? 4 : 2)))
        const dh = Math.max(1, Math.trunc(pick(o, ['高', 'h', 'height'], 1, isDoor ? 6 : 3)))
        // 人体尺度：1 格 = 0.5 米。
        // 门高 < 4 格（< 2 米）人进不去 —— 这是建之前就能判的，代价为零。
        if (isDoor && dh < 4) {
          errors.push(line + ' <-- 门高 ' + dh + ' 格只有 ' + (dh * 0.5) + ' 米，人进不去（门高需 ≥ 4 格）')
        }
        const dm = pick(o, ['材质', 'mat', 'm'], 2, 2)
        // 【材质给了就装窗玻璃，没给就只开洞】
        // 以前材质只用在窗台那一条上，洞永远是空的 —— 传 `材质32` 也不会出玻璃，
        // 而成语上 `材质` 写在 win 上显然是想「要一块玻璃」。实际 0 块，很容易被骗。
        // 现在：显式给了材质 → 挖完再把这块用该材质补回去（玻璃幕墙的常规做法）。
        // 不给材质 → 保持旧行为，只开洞 + 窗台。
        const hasMat = ['材质', 'mat', 'm'].some((k) => Number.isFinite(o[k]))
        noteUnknown(o, ['宽', 'w', 'width', '高', 'h', 'height', '材质', 'mat', 'm', 'y', '底', 'base'])
        const baseY = frameCur.y | 0
        const yPick = pick(o, ['y', '底', 'base'], 3, NaN)
        // 门默认贴地；窗默认开在【墙的竖直中间】。
        // 以前写死 baseY + 4：5 高的墙上窗直接顶到最上面一行，跟墙高完全无关。
        const wallTop = Math.max(0, (frameCur.top | 0) - baseY)
        const dy = Number.isFinite(yPick)
          ? Math.trunc(yPick)
          : (isDoor ? baseY : baseY + Math.max(0, Math.floor((wallTop - dh) / 2)))

        const place = framePlace(edge, offset, dw, align)
        // 门洞：挖空那块（用 box 在同样的位置无法「挖」，
        // 这里改成「在外墙上开一个缺口」—— 先画墙，再由调用方补。
        // 来源 记下是哪条指令、开在哪个方位 ——
        // 挖不到时（墙不在这批里 / 位置算错）warning 能直接点名，不用猜。
        tasks.push({
          name: 'cut',
          args: [place.x, dy, place.z, place.w, dh, place.d],
          来源: cmd + ' ' + side + ' (' + place.x + ',' + dy + ',' + place.z + ')',
        })
        // 窗台：在洞下方补一条，厚度跟墙一致（以前用写死的 2，墙厚 1 时外挑一格，
        // 看起来像墙外凭空多了两块砖）
        if (!isDoor && dy - 1 >= 0) {
          tasks.push({ name: 'box', args: [place.x, dy - 1, place.z, place.w, 1, th, dm] })
        }
        // 玻璃：先挖再补，顺序不能反（补早了会被 cut 挖掉）
        if (!isDoor && hasMat) {
          tasks.push({ name: 'box', args: [place.x, dy, place.z, place.w, dh, th, dm] })
        }
        continue
      }

      if (cmd === 'col') {
        // col 南|北|东|西 间距 高 [材质] [y]
        if (!frameCur) { errors.push(line + ' <-- 先写 frame 立轴'); continue }
        const side = p[1]
        const edge = frameEdge(side, 1)
        if (!edge) { errors.push(line + ' <-- 方位要写 南/北/东/西'); continue }
        const gap = Math.max(1, num(2) || 4)
        const ch = Math.max(1, num(3) || 8)
        const cm = p.length >= 5 && Number.isFinite(num(4)) ? num(4) : 1
        const cy = p.length >= 6 && Number.isFinite(num(5)) ? num(5) : (frameCur.y | 0)
        const along = edge.axis === 'x' ? edge.w : edge.d
        for (let o = 0; o < along; o += gap) {
          const place = framePlace(edge, o, 1, 'left')
          tasks.push({ name: 'box', args: [place.x, cy, place.z, 1, ch, 1, cm] })
        }
        continue
      }

      if (cmd === 'clear') {
        tasks.push({ name: 'clear', cells: null })
        continue
      }

      // ---- 纯数字指令：一张表定规格 ----
      // 这些指令同构：名字 + N 个数字 + 若干可选尾巴。
      // 加新形状只加一行，不要另写一段解析。
      // 字段：[最少几个必需数字, 指令长这样（给报错用）, 参数构造器]
      const NUMERIC = {
        box:    [7, 'x y z 宽 高 深 材质 [发光]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? clampGlow(n(8)) : 0]],
        hollow: [7, 'x y z 宽 高 深 材质 [发光]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? clampGlow(n(8)) : 0]],
        line:   [7, 'x1 y1 z1 x2 y2 z2 材质 [厚]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? n(8) : 1]],
        frame2d: [7, 'x y z 宽 高 厚 材质 [发光] [轴]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? clampGlow(n(8)) : 0, ok(9) ? (n(9) === 1 ? 1 : 0) : 0]],
        stairs: [6, 'x y z 步数 宽 材质 [升]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), ok(7) ? n(7) : 1]],
        sphere: [5, 'cx cy cz 半径 材质', (n) => [n(1), n(2), n(3), n(4), n(5)]],
        cut:    [6, 'x y z 宽 高 深', (n) => [n(1), n(2), n(3), n(4), n(5), n(6)]],
        paint:  [7, 'x y z 宽 高 深 材质 [发光]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? clampGlow(n(8)) : 0]],
        // slope x y z 宽 高 深 材质 [发光] [轴] [最高点] [形态]
        //   轴 0/省略 = 沿 Z 升高    轴 1 = 沿 X 升高
        //   最高点 hi = 升起多少格后封顶（0 = 不封顶）
        //   形态 0/省略 = 实心楔子（挡土墙、山墙、台阶式立面）
        //        1      = 薄壳坡面（坡屋顶、雨棚 —— 每排只建顶面那 1 格）
        slope:  [7, 'x y z 宽 高 深 材质 [发光] [轴] [最高点] [形态]', (n, ok) => [
          n(1), n(2), n(3), n(4), n(5), n(6), n(7),
          ok(8) ? clampGlow(n(8)) : 0,
          ok(9) ? (n(9) === 1 ? 1 : 0) : 0,
          ok(10) ? n(10) : 0,
          ok(11) ? (n(11) === 1 ? 1 : 0) : 0,
        ]],
        // cyl cx cy cz 半径 高 材质 [发光]
        //   竖直圆柱，按圆截面逐层铺。半径 1 时退化成 1 格宽柱。
        cyl:    [6, 'cx cy cz 半径 高 材质 [发光]', (n, ok) => [n(1), n(2), n(3), Math.max(1, n(4)), Math.max(1, n(5)), n(6), ok(7) ? clampGlow(n(7)) : 0]],
        // fill x y z 宽 高 深 材质 [发光] —— ⊕ 异或：只填空格，已占的跳过
        //   和 box 的区别：box 撞了也算 overwritten 报警告；fill 撞了是预期内，
        //   不报。它表达的意图是「把这块补满」，不是「在这里建一个盒」。
        fill:   [7, 'x y z 宽 高 深 材质 [发光]', (n, ok) => [n(1), n(2), n(3), n(4), n(5), n(6), n(7), ok(8) ? clampGlow(n(8)) : 0]],
        // mirror x y z 宽 高 深 材质 [发光] [轴] —— ⇋ 荡：把一块镜像到对侧
        //   轴 0/省略 = 绕 Z 轴镜像（左右翻，x → 2cx - x）
        //   轴 1      = 绕 X 轴镜像（前后翻，z → 2cz - z）
        //   原块和目标块都建：这就是「建一半，翻出另一半」在一个盒子里完成。
        //   和 voxel_mirror 工具的区别：那个作用于整栋建筑，这个作用于一片区域。
        mirror: [7, 'x y z 宽 高 深 材质 [发光] [轴]', (n, ok) => [n(1), n(2), n(3), Math.max(1, n(4)), Math.max(1, n(5)), Math.max(1, n(6)), n(7), ok(8) ? clampGlow(n(8)) : 0, ok(9) ? (n(9) === 1 ? 1 : 0) : 0]],
        // arch x y z 跨度 高 厚 材质 [发光] [轴]
        //   半圆拱：从 x 到 x+跨度，拱心在中点，高 = 半径。
        //   轴 0/省略 = 拱门朝 Z（拱在 XY 平面），轴 1 = 朝 X。
        arch:   [7, 'x y z 跨度 高 厚 材质 [发光] [轴]', (n, ok) => [n(1), n(2), n(3), Math.max(1, n(4)), Math.max(1, n(5)), Math.max(1, n(6)), n(7), ok(8) ? clampGlow(n(8)) : 0, ok(9) ? (n(9) === 1 ? 1 : 0) : 0]],
      }
      const spec = NUMERIC[cmd]
      if (spec) {
        const [need, shape] = spec
        if (p.length < need + 1 || !okNums(1, need)) {
          errors.push(line + ' 需要 ' + need + ' 个数字：' + shape)
          continue
        }
        const args = spec[2](num, okNums)
        // 材质号必须在 0..39 之间。超出的以前被静默接受，画出来是黑块或者随机色。
        // 材质在参数里的位置：box/hollow/fill/mirror 是第 7 个数字（idx 6），
        // line 也是 idx 6，stairs/cyl/arch/slope 的材质位各不相同，
        // 所以按「第 7 个数字」这个最常见位置检查，其余用各自的下标。
        const matIdx = { box: 6, hollow: 6, fill: 6, mirror: 6, line: 6, cut: -1, paint: 6, frame2d: 6, stairs: 5, cyl: 5, arch: 6, slope: 6, sphere: 4 }
        const mi = matIdx[cmd]
        if (mi !== undefined && mi >= 0 && args[mi] !== undefined) {
          const mv = args[mi]
          if (!(mv >= 0 && mv < MATERIALS.length)) {
            errors.push(line + ' 材质号 ' + mv + ' 超出范围（0~' + (MATERIALS.length - 1) + '）')
            continue
          }
        }
        tasks.push({ name: cmd, args })
        continue
      }

      errors.push(line + ' 不认识的指令')
    }
    return { tasks, errors, unknown, glowClamped }
  }

  // 把一个宏任务展开成坐标数组（这一步很便宜，只是算坐标，不碰 GL）
  function expandTask(task) {
    if (task.name === 'clear') return null
    const a = task.args
    const cells = []
    // 元组是 [x,y,z,mat,glow]。glow 省略时 undefined，pumpAI 兜成 0。
    // 越界丢掉的格子记进 clipped（不记的话调用方以为全建上了）。
    let clipped = 0
    const push = (x, y, z, m, g) => {
      if (!inBounds(x, y, z)) { clipped++; return }
      cells.push([x, y, z, m, g])
    }
    // 遍历长方体的每一格，对每格调 fn(lx, ly, lz)。
    // box / hollow / cut / paint 都用它，加新形状不要再另写三重循环。
    const walkBox = (w, h, d, fn) => {
      for (let x = 0; x < w; x++)
        for (let y = 0; y < h; y++)
          for (let z = 0; z < d; z++) fn(x, y, z)
    }
    // 【去重】同一条指令里的 push 会重复命中同一格，必须按坐标去重后再返回。
    //   为什么：total 是 cells.length 累加出来的，不去重它就是「push 次数」，
    //   不是「会落下的块数」。实测：
    //     line 20 格 厚2 → push 168 次，真实格 88
    //     arch 跨度6 高6 厚2 → push 248 次，真实格 52
    //     arch 跨度4 高4 → push 244 次，真实格 36
    //   去重后 total 与实际落地块数一致，AI 不用再 query 复核。
    const dedup = (arr) => {
      if (arr.length < 2) return arr
      const seen = new Set()
      const out = []
      for (const c of arr) {
        const k = vkey(c[0], c[1], c[2])
        if (seen.has(k)) continue
        seen.add(k)
        out.push(c)
      }
      return out
    }
    // cut / paint：整片长方体扫一遍，只是产出的格子长相不同。
    //   cut   → -1（删）    paint → -2 + 材质 + 发光（改）
    // 越界的同时记 clipped，不要另跑一遍只为了数它。
    if (task.name === 'cut' || task.name === 'paint') {
      const isCut = task.name === 'cut'
      walkBox(a[3], a[4], a[5], (x, y, z) => {
        const cx = a[0] + x, cy = a[1] + y, cz = a[2] + z
        if (!inBounds(cx, cy, cz)) { clipped++; return }
        cells.push(isCut ? [cx, cy, cz, -1] : [cx, cy, cz, -2, a[6] | 0, a[7] | 0])
      })
      return { cells: dedup(cells), clipped }
    }
    switch (task.name) {
      case 'box':
      case 'fill':
        // box 与 fill 的格子生成完全一样，区别只在 submitAI 怎么统计冲突：
        // fill 撞到已有方块是「故意填空隙」，不算异常。
        walkBox(a[3], a[4], a[5], (x, y, z) => push(a[0] + x, a[1] + y, a[2] + z, a[6], a[7]))
        break
      // cyl：竖直圆柱。逐层按圆的截面铺，每层相同。
      //   判定：格中心 (dx,dz) 到圆心的距离 <= r，即 dx²+dz² <= r²（含 0.5 容差取整）。
      //   扫描范围必须是 r（不是 r-1），否则边缘被截掉、看起来变方。
      //   实测（2026-12-04 逐半径量过）：r=1 → 1 格；r=2 → 9；r=3 → 21；r=4 → 37；r=5 → 69。
      //   与圆盘判定 dx²+dz² <= (r-0.5)²+0.5 逐个吻合。
      //   （旧注释写的 5/13 是错的，会把做圆塔的人预期带偏 —— 已按实测更正。）
      case 'cyl': {
        const cx = a[0], cy = a[1], cz = a[2], r = a[3], H = a[4]
        const rr = (r - 0.5) * (r - 0.5) + 0.5
        const span = r
        for (let dx = -span; dx <= span; dx++)
          for (let dz = -span; dz <= span; dz++) {
            if (dx * dx + dz * dz > rr) continue
            for (let y = 0; y < H; y++) push(cx + dx, cy + y, cz + dz, a[5], a[6])
          }
        break
      }
      // arch：拱门 = 两侧立柱 + 顶部半圆拱圈。
      //   跨度 S（格数）→ 圆心落在 S/2-0.5 处，这样左右严格对称。
      //   立柱：两端各 1 格，从地面到起拱高度（Hh - r）。
      //   拱圈：圆心处往上画半圆，只画立柱以上那段（0°/180° 是柱脚，跳过）。
      //   轴 0 = 拱在 XY 平面（门朝 Z），轴 1 = 拱在 ZY 平面。
      case 'arch': {
        const alongX = a[8] !== 1
        const S = a[3], Hh = a[4], T = a[5]
        const cx = (S - 1) / 2          // 对称圆心（格坐标）
        const r = Math.min(S / 2, Hh)
        const put = (d, h) => {
          for (let t = 0; t < T; t++) {
            const x = alongX ? a[0] + d : a[0] + t
            const z = alongX ? a[2] + t : a[2] + d
            push(x, a[1] + h, z, a[6], a[7])
          }
        }
        // 两侧立柱：从地面到起拱高度
        const spring = Math.max(0, Math.round(Hh - r))
        for (let h = 0; h < spring; h++) { put(0, h); put(S - 1, h) }
        // 半圆拱圈：圆心 (cx, spring)，0°→180°，跳过两端（那是柱脚）
        // 【不要再 + (S - 1) / 2】
        // 以前这里写成 `cx - cos*r + (S-1)/2`：cx 本身就是 (S-1)/2（格坐标的圆心），
        // 又加了一次，整个拱圈右移半个跨度，而立柱还留在 0 和 S-1 —— 两边坐标系不一致。
        // 实测现象：S=6 时拱只有 9 格宽、左柱 3 高右柱 5 高、x=1 整列断掉、中间多一根通高柱。
        for (let deg = 2; deg <= 178; deg += 3) {
          const rad = (deg * Math.PI) / 180
          const d = Math.round(cx - Math.cos(rad) * r)
          const h = Math.round(spring + Math.sin(rad) * r)
          put(d, h)
          put(d, Math.max(0, h - 1))
        }
        break
      }
      // slope：斜面，每沿一条轴走一步高度 +1。
      //   a[8] 轴（0 沿 Z / 1 沿 X）、a[9] 封顶高度（0 不封顶）、a[10] 形态
      // 【两种形态都要】坡屋顶/雨棚是薄壳（只建坡面那层，能看见梁架）；
      // 挡土墙/山墙是实心楔子。实测 8x1x8：实心 288 块、薄壳 64 块，差 4.5 倍。
      case 'slope': {
        const alongZ = a[8] !== 1
        const W = a[3], H = Math.max(1, a[4]), D = a[5]
        const cap = a[9] > 0 ? a[9] : 1e9
        const shell = a[10] === 1
        const steps = alongZ ? D : W
        const width = alongZ ? W : D
        for (let s = 0; s < steps; s++) {
          const hh = H + Math.min(s, Math.max(0, cap - H))
          for (let u = 0; u < width; u++)
            for (let y = shell ? hh - 1 : 0; y < hh; y++)
              push(alongZ ? a[0] + u : a[0] + s, a[1] + y, alongZ ? a[2] + s : a[2] + u, a[6], a[7])
        }
        break
      }
      // mirror：把一个长方体里面的形状镜像到对侧，原块和目标块都建。
      //   a[8]=0 绕 Z 轴翻（x → 2cx - x），a[8]=1 绕 X 轴翻（z → 2cz - z）
      //   镜像面在盒子的中线上：所以盒子必须是对称的，翻过去才严丝合缝。
      case 'mirror': {
        const W = a[3], H = a[4], D = a[5]
        const alongZ = a[8] !== 1
        for (let x = 0; x < W; x++)
          for (let y = 0; y < H; y++)
            for (let z = 0; z < D; z++) {
              const mx = alongZ ? (W - 1 - x) : x
              const mz = alongZ ? z : (D - 1 - z)
              push(a[0] + x, a[1] + y, a[2] + z, a[6], a[7])
              push(a[0] + mx, a[1] + y, a[2] + mz, a[6], a[7])
            }
        break
      }
      case 'hollow':
        walkBox(a[3], a[4], a[5], (x, y, z) => {
          const shell = x === 0 || x === a[3] - 1
            || y === 0 || y === a[4] - 1
            || z === 0 || z === a[5] - 1
          if (shell) push(a[0] + x, a[1] + y, a[2] + z, a[6], a[7])
        })
        break
      // frame2d：竖直平面上的矩形环（窗框、门框、镜框、匾额边框）
      //   frame2d X Y Z 宽 高 厚 材质 [发光] [轴]
      //   轴省略 = 沿 X 展开；轴=1 = 沿 Z 展开
      // 退化是对的：宽或高为 1 时是一条线，宽高都 < 3 时没有内孔、整片实心。
      case 'frame2d': {
        const alongX = a[8] !== 1              // a[8]: 0=沿X（默认），1=沿Z
        const W = a[3], H = a[4], T = Math.max(1, a[5])
        for (let u = 0; u < W; u++)
          for (let v = 0; v < H; v++) {
            const edge = u === 0 || u === W - 1 || v === 0 || v === H - 1
            if (!edge) continue
            for (let t = 0; t < T; t++) {
              const x = alongX ? a[0] + u : a[0] + t
              const z = alongX ? a[2] + t : a[2] + u
              push(x, a[1] + v, z, a[6], a[7])
            }
          }
        break
      }
      case 'line': {
        const [x1, y1, z1, x2, y2, z2, mat, thick] = a
        const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1
        const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
        for (let i = 0; i <= steps; i++) {
          const k = steps === 0 ? 0 : i / steps
          const bx = Math.round(x1 + dx * k)
          const by = Math.round(y1 + dy * k)
          const bz = Math.round(z1 + dz * k)
          for (let ox = 0; ox < thick; ox++)
            for (let oy = 0; oy < thick; oy++)
              for (let oz = 0; oz < thick; oz++) push(bx + ox, by + oy, bz + oz, mat)
        }
        break
      }
      case 'stairs': {
        const [x, y, z, steps, width, mat, rise] = a
        for (let s = 0; s < steps; s++)
          for (let w = 0; w < width; w++) {
            push(x + w, y + s * rise, z + s, mat)
            for (let k = 1; k < rise; k++) push(x + w, y + s * rise - k, z + s, mat)
          }
        break
      }
      case 'sphere': {
        const [cx, cy, cz, r, mat] = a
        const rr = r * r, r0 = (r - 1) * (r - 1)
        for (let dx = -r; dx <= r; dx++)
          for (let dy = -r; dy <= r; dy++)
            for (let dz = -r; dz <= r; dz++) {
              const d = dx * dx + dy * dy + dz * dz
              if (d <= rr && d > r0) push(cx + dx, cy + dy, cz + dz, mat)
            }
        break
      }
    }
    return { cells: dedup(cells), clipped }
  }

  // 提交一段文本：解析 + 展开 + 入队。返回摘要。
  // saveAs：建完自动存成这张图纸（可省）。不给就不存。
  //   —— 存不存是唯一需要 AI 判断的事，其余（去重、版本、命名、清理）全自动。
  // 来源：只用于成本账本归类（手写指令 / 街区 / 宏 / 图片…）。不影响任何建造行为。
  // ============================================================
  //  预演（Dry-run）：不通过就不建
  // ============================================================
  // 【为什么需要这个】
  // 以前的顺序是「建 → analyze → 发现不对 → 拆 → 重来」。
  // 一次返工的代价是：建 N 块 + 拆 N 块 + 重写指令 + 重新等生长。
  // 而「悬空 / 没接地 / 人进不去」这些判据在**放下第一块之前**就已经能算出来。
  //
  // 所以：先把这批方块写进一个影子 Set（不碰真正的 voxels），
  // 用同一套判定跑一遍；通过了才真的入队。
  //
  // 【关键取舍】影子检查不能再看 voxels，要看「voxels + 这批的增量」。
  // 所以所有判定都接受一个 has(k) 谓词，而不是直接摸 voxels。
  function makeProbe(extraCells) {
    // extraCells: Map<k, packed> —— 本批会新增的格子
    return {
      has: (k) => voxels.has(k) || extraCells.has(k),
      // 本批新增的格子会被已存方块"吞掉"吗
      冲突数: 0,
    }
  }

  // 用影子世界跑一遍判定。返回 { ok, 问题, 提示 }
  //
  // 【判定哲学：空间是三维的，不接地不是错】
  // 世界是 840×128×840 ≈ 9000 万格。柱子、挑台、空中楼阁都是合法设计，
  // 所以这里**不检查"接不接地"**——那是我早先想错了。
  //
  // 只检查两件事：
  //   ① 孤立：整批方块既没连着 y=0，也没连着任何一个已存在的方块 → 悬空的孤岛
  //      （这是唯一真正可疑的情况：多半是坐标算错了）
  //   ② 进不去：盖了四面墙和顶，却没留门
  function dryRun(cells, opts, dug) {
    const o = opts || {}
    const 被挖 = dug || new Set()
    if (!cells.length) return { ok: true, 问题: [], 提示: [] }
    const extra = new Map()
    for (const c of cells) extra.set(vkey(c[0], c[1], c[2]), c)
    const has = (k) => voxels.has(k) || extra.has(k)

    // 包围盒
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (const c of cells) {
      if (c[0] < x0) x0 = c[0]
      if (c[1] < y0) y0 = c[1]
      if (c[2] < z0) z0 = c[2]
      if (c[0] > x1) x1 = c[0]
      if (c[1] > y1) y1 = c[1]
      if (c[2] > z1) z1 = c[2]
    }
    const 问题 = []

    // 【不检查"悬空"和"接地"——那不是错误，是设计】
    // 空间是 840×128×840 ≈ 9000 万格，空中楼阁、悬浮岛、挑台都是合法做法。
    // 早先我用"连不连接到地面"当判据，拦下的全是正常建筑（球、空壳、挑檐、悬空岛）。
    // 结论：悬空不需要任何提示，造它就是想要那个效果。

    // ---- 可进入：盖了墙和顶却没门 ----
    // 只在"用了方位指令"（wall/door/win/floor/ceil/roof/col）时才查 ——
    // 那才是在盖房子。球、空壳、台阶的内部封闭是正常的。
    const 是房子 = o.是房子

    // ---- ③ 可进入：内部封闭 + 没有门 = 人进不去 ----
    // 【别用"有没有朝外的面"判断】墙顶、屋檐朝外的面到处都是，那样永远测不出封闭。
    // 正确做法和 analyzeBuilding 的「可进入」完全一致：
    //   从包围盒外面做洪水填充（只走空气），填不到的内部空格 = 封死的空腔。
    if (是房子 && o.可进入 !== false && cells.length <= 20000) {
      // vkey 对负数/超界的坐标会算出错的键，所以先过 inBounds
      const hasAt = (x, y, z) => {
        if (!inBounds(x, y, z)) return false
        const k = vkey(x, y, z)
        if (被挖.has(k)) return false          // 本批会被挖掉 → 当成空的
        return voxels.has(k) || extra.has(k)
      }
      // 【底部当"是实的"处理】
      // 引擎里 y=0 以下没有大地，而墙通常只建墙不建地板 ——
      // 如果允许空气从 y=-1 灌进来，任何房子都会"从地下进得去"（实测密室永远通过）。
      // 真实的可达性只走侧向和顶部：把 y<y0 一律当成实心地面。
      const 有实心 = (x, y, z) => (y < y0) || hasAt(x, y, z)
      const PAD = 1
      const bx0 = x0 - PAD, bx1 = x1 + PAD
      const by0 = y0, by1 = y1 + PAD
      const bz0 = z0 - PAD, bz1 = z1 + PAD
      const seen = new Set()
      const q = []
      for (let y = by0; y <= by1; y++) {
        for (let x = bx0; x <= bx1; x++) {
          for (let z = bz0; z <= bz1; z++) {
            const onEdge = x === bx0 || x === bx1 || z === bz0 || z === bz1 || y === by1
            if (!onEdge) continue
            const k = vkey(x, y, z)
            if (有实心(x, y, z) || seen.has(k)) continue
            seen.add(k); q.push([x, y, z])
          }
        }
      }
      let head = 0
      while (head < q.length) {
        const [x, y, z] = q[head++]
        for (let i = 0; i < 6; i++) {
          const nx = x + NX[i], ny = y + NY[i], nz = z + NZ[i]
          if (nx < bx0 || nx > bx1 || ny < by0 || ny > by1 || nz < bz0 || nz > bz1) continue
          const k = vkey(nx, ny, nz)
          if (有实心(nx, ny, nz) || seen.has(k)) continue
          seen.add(k); q.push([nx, ny, nz])
        }
      }
      // 包围盒内部、外部灌不进去的空气格
      let 封闭空腔 = 0
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++)
          for (let z = z0; z <= z1; z++)
            if (!hasAt(x, y, z) && !seen.has(vkey(x, y, z))) 封闭空腔++
      if (封闭空腔 > 8) {
        // 【只拦"用方位指令造的房子"】
        // 试过三种几何判据（够不够大、有没有地板、底顶面积占比），
        // hollow 空壳和 sphere 球每次都跟着房子一起被误拦 ——
        // 它们的内部也确实是封闭空腔，但本来就不用进人。
        // 最准的判据是【看用户用了什么指令】：wall/door/win/floor 是造房子的，
        // hollow/box/sphere/cyl 是造几何体的。只有后者才谈得上"人进不去"。
        if (o.是房子) {
          问题.push('人进不去：内部有 ' + 封闭空腔 + ' 格封死的空间，从外面走了不进去。加 door，或先 cut 一个口')
        }
      }
    }

    return { ok: 问题.length === 0, 问题 }
  }

  // 来源：只用于成本账本归类（手写指令 / 街区 / 宏 / 图片…）。不影响任何建造行为。
  // dryRunFirst：预演开关。默认开 —— 建完才发现问题是最贵的返工。
  //   传 false 可以硬建（比如明知脚下没地也要搭一段悬挑）。
  function submitAI(text, buildId, saveAs, 来源, dryRunFirst) {
    const 预演开启 = dryRunFirst !== false
    const { tasks, errors, unknown, glowClamped } = parseCommands(text)
    if (!tasks.length && errors.length) return { ok: false, errors, unknown }
    // 【容量预判：满了就别装作建得下】
    // 以前灌到上限后再建，返回 ok:true + total:8000，实际落地 0 块。
    // 这里提前算「这一批大概要多少块」，已知要爆就直接拒绝，并把现状说清楚。
    const 剩余 = MAX_VOXELS - voxels.size
    if (剩余 <= 0) {
      const msg = '世界方块已满（' + voxels.size + ' / ' + MAX_VOXELS + '），这次一块都没建。'
      try { noteWarn(buildId || 'default', msg) } catch (e) { /* 忽略 */ }
      return { ok: false, total: 0, error: msg, 建议: '先拆掉一些再建，或用 findSites 换一块空地' }
    }
    const bid = buildId || ('ai:' + Date.now())
    let total = 0
    let clipped = 0
    let overwritten = 0   // 只统计撞到【别的建筑】的块数
    let selfOverlap = 0   // 自身结构重叠（墙角、楼层、门窗嵌墙）—— 正常，不报
    let 全被吞 = 0        // 整条指令完全没落地的条数（想加东西但全撞上了）
    const 全被吞样本 = []
    let 空挖 = 0          // 整条 cut 完全挖不到的条数（门窗开在空气里）
    const 空挖样本 = []
    let cuts = 0          // cut 要删的格子数：减法，不进 total
    let foreignCuts = 0   // cut 打到【别的建筑】的格子数：拒绝拆，报出来
    // 本批会落下的包围盒。建完直接给调用方 at/size ——
    // 以前 build 只回一个 total，AI 想知道建在哪、多大，必须再 query 一次（193 token）。
    const bbox = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity }
    // 本批已展开的格子。同批多条指令互相重叠时 voxels 里查不到（都在队列里）。
    const batch = new Set()
    // 【预演收集器】在真正入队之前，把所有会新增的格子攒一份，
    // 跑完 dryRun 再决定建不建。见下面 dryRun 的定义。
    const 预演格子 = []
    // 本批 cut 掉的格子（门洞/窗洞）。预演时必须把它们当成"空的"，
    // 否则同批的 wall+door 会被误判成密室。
    const 预演挖掉 = new Set()
    // 本批用过方位指令（wall/door/win/floor/ceil/roof/col）→ 这是在盖房子。
    // 只用 box/hollow/sphere/cyl 的是几何体，内部封闭也不用进人，不查可进入。
    const 用过方位指令 = /^\s*(floor|ceil|wall|roof|door|win|col)\b/m.test(String(text || ''))
    // 入队前的队列长度 —— 预演失败时只撤本批，不能把上一批还在长的也清掉
    const 入队前长度 = aiQueue.length
    for (const t of tasks) {
      if (t.name === 'clear') {
        aiQueue.push({ name: 'clear', cells: null, at: 0, buildId: bid })
        continue
      }
      const ex = expandTask(t)
      const cells = ex && ex.cells
      clipped += ex ? (ex.clipped || 0) : 0
      if (!cells || !cells.length) {
        // 展开为空分两种，要说清楚是哪一种：全在界外，还是尺寸算出来是 0。
        errors.push(ex && ex.clipped
          ? t.name + ' ← 全部 ' + ex.clipped + ' 块都在世界外，一块没建'
          : t.name + ' ← 尺寸算出来是 0 块（宽/高/深 有非正数，或者只画了空壳）')
        continue
      }
      // 数这次有多少块落不下去，并且分清两种：
      //   ① 撞到【别的建筑】—— 真的可能建错了，要报
      //   ② 撞到【自己】—— 墙角的两面墙、楼层盖楼板、门窗嵌在墙里，
      //      这些是建筑结构的正常现象，不算问题
      //
      // 【为什么必须分开】
      // 实测 46 座建筑里 13 座都会报「N 块位置已被占」，全是 ② 这种。
      // AI 每次都得读一遍、判断是不是真出错 —— 纯浪费 token，
      // 而且看多了会开始忽略警告，真出问题时反而不看了。
      //
      // 判断依据：voxelOwner 记着每块属于哪个 buildId。
      // 如果那块已经属于本次的 bid，就是 ②；属于别人（或没登记）才是 ①。
      // fill 例外：它的语义就是「把空缺补满」，两者都不算问题。
      const isFill = t.name === 'fill'
      // cut 只拆本批自己建的方块。box/paint 撞到别人会被拒，cut 也须一致，
      // 否则会在无提示的情况下削掉相邻建筑。
      let use = cells
      if (t.name === 'cut') {
        const keep = []
        const cutSeen = new Set()
        // 【统计三种挖不动的情况，说清是哪条指令】
        // 用户报过：「door/win 撞方块会静默不落地，warning 只报数量不报是哪条」。
        // door/win 生成的就是 cut，所以这里必须带上 t.来源（门窗会自报位置）。
        let 挖空处 = 0
        for (const c of cells) {
          const ck = vkey(c[0], c[1], c[2])
          // 【判定"是不是自己的"要分两种情况】
          //   · 已在世界里的格子：看 voxelOwner
          //   · 还在本批队列里、没落地的格子：batch 记着本批建过它 —— 那就是自己的
          // 以前只看 voxelOwner，而墙和门在同一批时墙还没落地，
          // `voxels.has(ck)` 为 false，本批的墙被误判成"别人的"，整片门洞被吞掉。
          const inWorld = voxels.has(ck)
          if (inWorld) {
            const ow = voxelOwner.get(ck)
            if (ow !== undefined && ow !== bid) { foreignCuts++; continue }
          } else if (!batch.has(ck)) {
            // 既不在世界里、也不是本批建的：没东西可挖
            挖空处++
            continue
          }
          if (cutSeen.has(ck)) continue
          cutSeen.add(ck)
          keep.push(c)
          // 【挖掉本批刚建的格子，要冲销 total】
          // 以前 cut 只记 cuts、不减 total：`wall + door` 同批时，
          // 墙报了 90、门挖掉 12，total 仍是 90，而实际只剩 78。
          // total 的语义必须是「最后会剩多少块」，否则 AI 拿它对账永远对不上。
          // 只冲销本批自己建的（batch 里有）—— 挖别处的格子本来就不在 total 里。
          if (batch.has(ck)) total--
          batch.delete(ck)
        }
        use = keep
        // 一条都没挖到 → 明确说是哪个门/窗没落地，而不是只给个数字
        if (!use.length) {
          空挖++
          if (空挖样本.length < 3) 空挖样本.push(t.来源 || 'cut')
          continue
        }
      } else {
        // 【跨指令去重】dedup 只保证单条指令内不重复；
        // `box A; box B` 两块相交时，交集那几格在两条指令里各出现一次，
        // total 就会把它们算两遍（实测报 128、实落 120）。
        // output 只保留第一次出现的那个（材质以先写的为准，和落地行为一致）。
        // 【整条指令被前面建的方块完全吞掉，要出声】
        // 必须在跨指令去重【之前】判：去重会把重复格子滤光让 cells 变空，
        // 那时再判就永远判不出来（实测第一版写错了位置，警告从不触发）。
        // `box A` 先填满一片，再 `box B` 想在这片上加东西时，B 会 100% 撞上。
        // 只算 selfOverlap（正常结构重叠）就看不见 —— 实测做 6 色建筑时
        // 后 5 条全被吞，返回只有 total:216 没有任何提示。
        // 【paint 和 cut 不参与这个检测】它们的语义就是作用在已有方块上，
        // "落在已有方块上"是它们的正常状态，不是"被吞掉"（实测误报过 paint）。
        if (t.name !== 'fill' && t.name !== 'paint') {
          // 【判"落地"要同时看 world 和 batch】
          // submitAI 阶段方块还在队列里没落地，voxels 里查不到；
          // 本批已经排进去的格子记在 batch 里。只看 voxels 会永远判成"能落地"。
          let 落地预估 = 0
          for (const c of cells) {
            const ck = vkey(c[0], c[1], c[2])
            if (!voxels.has(ck) && !batch.has(ck)) 落地预估++
          }
          if (落地预估 === 0) {
            全被吞++
            if (全被吞样本.length < 3) 全被吞样本.push(t.name)
          }
        }
        if (t.name !== 'fill') {
          const sorted = []
          for (const c of cells) {
            const ck = vkey(c[0], c[1], c[2])
            if (batch.has(ck)) continue
            batch.add(ck)
            sorted.push(c)
          }
          cells.length = 0
          for (const c of sorted) cells.push(c)
          if (!cells.length) continue
        }
        for (const c of cells) {
          const ck = vkey(c[0], c[1], c[2])
          if (!isFill) {
            if (voxels.has(ck)) {
              if (voxelOwner.get(ck) === bid) selfOverlap++
              else overwritten++
            }
          }
          if (c[0] < bbox.x0) bbox.x0 = c[0]
          if (c[1] < bbox.y0) bbox.y0 = c[1]
          if (c[2] < bbox.z0) bbox.z0 = c[2]
          if (c[0] > bbox.x1) bbox.x1 = c[0]
          if (c[1] > bbox.y1) bbox.y1 = c[1]
          if (c[2] > bbox.z1) bbox.z1 = c[2]
        }
      }
      aiQueue.push({ name: t.name, cells: use, at: 0, buildId: bid })
      // cut 是减法，不进 total（门洞宏报 48、实际只建 16 就是这么来的）。
      if (t.name === 'cut') cuts += use.length
      else total += use.length
      // 预演收集：会新增的方块进 预演格子；
      // cut 要单独记一份"会被挖掉的格子"，否则同批里 `wall + door` 会被判成密室
      // （预演时墙上还是实心的，看不到门洞）。
      if (t.name === 'cut') { for (const c of use) 预演挖掉.add(vkey(c[0], c[1], c[2])) }
      else for (const c of use) 预演格子.push(c)
    }
    // ============================================================
    //  【预演：不通过就不建】★ 这是整套改动的核心
    // ============================================================
    // 到这里所有坐标已经算好、还一块都没落地。用影子世界跑一遍判定：
    // 过不了就把刚入队的任务全部撤回，一块都不建。
    //
    // 为什么撤回而不是"压根不入队"：入队循环里同时在做 total/cuts/bbox 统计，
    // 重排容易错；而 aiQueue 是本批刚 push 的，splice 尾部即可精确回滚。
    if (预演格子.length && 预演开启) {
      let 预演结果 = null
      // 是"房子"才查可进入：用户用了方位指令（frame/wall/door/win/floor/ceil/roof/col）
      // 说明他在盖房子；只用 box/hollow/sphere/cyl 的是几何体，不用进人。
      try { 预演结果 = dryRun(预演格子, { 是房子: 用过方位指令 }, 预演挖掉) } catch (err) { 预演结果 = null }
      if (预演结果 && !预演结果.ok) {
        aiQueue.length = 入队前长度
        return {
          ok: false,
          拒绝: '预演没通过，一块都没建',
          问题: 预演结果.问题,
          total: 0,
          id: bid,
          提示: '改完再建；确定要硬建可以传 预演:false',
        }
      }
    }
    if (aiQueue.length) {
      // 进度按「本批」计量：上一批跑完就从 0 重数，还在跑就接着累加。
      // aiDone 只增不减（resetAI 才清零），直接加会越滚越大。
      // 必须先判断 aiActive 再赋值 —— 反过来条件永远为 true。
      if (!aiActive) aiDone = 0
      aiActive = true
      aiTotal = aiDone + total
    }
    // 整批算一个撤销步
    if (aiQueue.length && typeof beginOp === 'function') beginOp()
    // 存快照要等方块长完（队列在跑时 buildings 里是半成品），先登记。
    if (saveAs) {
      pendingSnapshot.push({ buildId: bid, name: String(saveAs).slice(0, 24) })
    }
    // 建完自动自检：把结论挂进变更流，不用调用方再单独问一次。
    // 只挑最便宜、最能说明「是不是建歪了」的四项。
    if (aiQueue.length) pendingCheck.push({ buildId: bid })
    // 只给有信息量的字段：空 errors、内部 queued 不给（约 25 token 噪音）。
    const res = { ok: true, total }
    if (cuts) res.cuts = cuts
    // 这栋建筑在世界里的 id：调用方不用 query 就知道之后该拿什么名字去 move/merge/拆
    res.id = bid
    // 建在哪、多大：省掉「建完再 query 一次确认」的往返
    if (bbox.x0 !== Infinity) {
      res.at = [bbox.x0, bbox.y0, bbox.z0]
      res.size = [bbox.x1 - bbox.x0 + 1, bbox.y1 - bbox.y0 + 1, bbox.z1 - bbox.z0 + 1]
    }
    if (errors.length) res.errors = errors
    if (unknown.length) res.unknown = unknown
    if (clipped) res.clipped = clipped
    if (overwritten) res.overwritten = overwritten
    // 展开总数 = 加法 + 越界裁掉的；期望落下 = 加法 - 撞到别人的 - 自身重叠的
    const expanded = total + clipped
    const expect = total - overwritten - selfOverlap
    const notes = []
    if (clipped) notes.push(clipped + ' 块在世界外被裁掉')
    if (overwritten) notes.push(overwritten + ' 块位置被别的建筑占着、不会覆盖')
    if (foreignCuts) notes.push(foreignCuts + ' 块属于别的建筑、cut 不会拆它')
    if (unknown.length) notes.push(unknown.length + ' 个参数名不认识、已用默认值')
    if (glowClamped) notes.push(glowClamped + ' 个发光档超出 0~7、已夹住')
    if (全被吞) {
      notes.push(全被吞 + ' 条指令完全没落地（位置已被前面建的方块占满，如 '
        + 全被吞样本.join('/') + '）。要改材质用 paint，要叠形状先 cut')
    }
    if (空挖) {
      notes.push(空挖 + ' 处门窗没挖到墙（如 ' + 空挖样本.join('；')
        + '）—— 门/窗要和墙写在同一批，且方位要对')
    }
    if (notes.length) {
      res.warning = '展开 ' + expanded + ' 块，实际会落下约 ' + expect + ' 块：' + notes.join('；')
    }
    // 成本账本：记「这次写了多少字符，出了多少块」。
    // 按来源分类，否则街区生成的 9000 块会算到「手写指令」头上，把比值拉得没法看。
    // 来源 === null 表示「调用方自己记账」（宏就是这样：它记的是参数，不是展开后的长指令）。
    try {
      if (来源 !== null) noteCost(来源 || '手写指令', String(text || '').length, total)
    } catch (e) { /* 记账失败不影响建造 */ }
    return res
  }

  // 建完待存快照的请求。pumpAI 清空队列时统一处理。
  const pendingSnapshot = []
  let lastSnapshots = []   // 最近一次的结果，供调用方读

  // 建完待自检的请求。方块必须全部落地才能算 —— 队列没跑完时 buildings 是半成品。
  const pendingCheck = []

  // 自检结论 → 变更流的 warn 字段。
  // 只报「不像话」的，正常的一句话都不多花。
  function runPendingChecks() {
    for (const req of pendingCheck.splice(0, pendingCheck.length)) {
      let a = null
      try { a = analyzeBuilding(req.buildId, { 项: ['接地', '悬空', '色数', '高宽比', '层净高'] }) } catch (e) { a = null }
      if (!a) continue
      const bad = []
      if (a.接地 === false) bad.push('没接地')
      if (a.悬空 > 0) bad.push('悬空 ' + a.悬空 + ' 块')
      if (a.色数 > 6) bad.push('色数 ' + a.色数 + ' 偏多')
      if (a.高宽比 > 6) bad.push('太瘦 1:' + a.高宽比)
      // 层高 < 6 格（3 米）时人在里面站不直。
      // 只在真的有封闭空腔时判 —— 实心块、露天结构没有"层高"可言。
      if (a.层净高 && a.层净高.最矮 > 0 && a.层净高.最矮 < 6) {
        bad.push('层净高 ' + a.层净高.最矮 + ' 格（' + (a.层净高.最矮 * 0.5) + ' 米），人站不直')
      }
      // 正常建筑：一条都不加，delta 里就只剩那个 add 数字
      if (bad.length) noteWarn(req.buildId, bad.join('，'))
    }
  }

  // 每帧调一次：推进队列。
  // 返回 { active, done, total } 供 UI 显示进度。
  // 队列清空时的收尾：结束撤销步 + 存待办的快照 + 清理旧版本。
  function onQueueDrained() {
    if (typeof endOp === 'function') endOp()
    aiActive = false
    // 【自检必须在快照之前】snapshotBuilding 会把方块收走（收纳），
    // 之后 analyze 就没东西可算了。
    if (pendingCheck.length) {
      try { runPendingChecks() } catch (error) { /* 自检失败不影响建造结果 */ }
    }
    // 【撞墙时直接把升级建议挂进变更流】
    // 不是等 AI 想起来问，而是建完就告诉它「这条路的余量不多了」。
    // 只在真的接近上限时才挂，平时一个字节都不多花。
    try {
      if (voxels.size / MAX_VOXELS >= 0.8) {
        const a = advise()
        if (a.建议 && a.建议.length) noteWarn('世界', a.建议[0].层 + '层：' + a.建议[0].升级)
      }
    } catch (error) { /* 建议失败不影响建造结果 */ }
    if (!pendingSnapshot.length) return
    lastSnapshots = []
    for (const req of pendingSnapshot.splice(0, pendingSnapshot.length)) {
      try {
        const r = snapshotBuilding(req.buildId, req.name)
        if (r) lastSnapshots.push(r)
      } catch (error) { /* 存不下不影响已经建好的东西 */ }
    }
    // 存完顺手清一遍老版本（同名只保留最新几个），调用方不用管
    try { pruneBlueprints() } catch (error) { /* 忽略 */ }
  }

  function pumpAI() {
    if (!aiQueue.length) {
      if (aiActive) onQueueDrained()
      return { active: false, done: aiDone, total: aiTotal }
    }
    let budget = PER_FRAME
    while (budget > 0 && aiQueue.length) {
      const task = aiQueue[0]
      if (task.name === 'clear') {
        demolishAll()
        aiQueue.shift()
        continue
      }
      const cells = task.cells
      const take = Math.min(budget, cells.length - task.at)
      for (let i = 0; i < take; i++) {
        const c = cells[task.at + i]
        if (c[3] === -1) {
          // cut：删掉这一格（门洞/窗洞）
          if (removeVoxel(c[0], c[1], c[2])) aiDone++
        } else if (c[3] === -2) {
          // paint：把这一格【已有】的方块换材质。
          //   c[4] = 新材质，c[5] = 新发光档
          //
          // 【不走 setVoxel / removeVoxel】
          // setVoxel 遇到已有方块直接 return false（不覆盖），
          // removeVoxel 会把砖退回仓库 —— 而改色不是拆除，退砖会让库存虚增。
          // 所以这里直接改 voxels 的值，归属表和环境脏标完全不动。
          const k = vkey(c[0], c[1], c[2])
          if (voxels.has(k)) {
            const g = Math.max(0, Math.min(7, c[5] || 0))
            voxels.set(k, (c[4] | 0) | (g << 6))
            markDirtyAt(c[0], c[2])
            aiDone++
          }
        } else if (setVoxel(c[0], c[1], c[2], c[3], task.buildId, c[4] || 0)) {
          aiDone++
        }
      }
      task.at += take
      budget -= take
      if (task.at >= cells.length) aiQueue.shift()
    }
    if (!aiQueue.length) onQueueDrained()
    return { active: aiQueue.length > 0, done: aiDone, total: aiTotal }
  }

  function aiStatus() {
    return { active: aiQueue.length > 0, done: aiDone, total: aiTotal, queued: aiQueue.length }
  }

  function resetAI() {
    aiQueue = []
    aiDone = 0
    aiTotal = 0
    aiActive = false
  }

  // 直接落地一条船（和 scenePlan 共用 shapeBoat）
  function buildBoat(cx, cz) {
    const X = Number.isInteger(cx) ? cx : Math.floor(GRID_X / 2) - 6
    const Z = Number.isInteger(cz) ? cz : Math.floor(GRID_Z / 2) + 10
    let n = 0
    shapeBoat(X, Z, (x, y, z, m) => {
      if (setVoxel(x, y, z, m, 'boat')) n++
    })
    return n
  }

  // ============================================================
  //  宏仓库（升级版：带参数的封装）
  // ============================================================
  // 宏仓库：存【模板 + 参数】，不是固定文本。
  //   { name: "凉亭", template: "box {cx} 0 {cz} ...", params: {cx:96, cz:96} }
  // 调用时把 {cx} 换成实际值 —— 同一个宏能做出一百个不同位置的凉亭。
  // 模板里也可以写算式：{x+w-t}（见 evalArith）。
  //
  // 引擎原语（box/hollow/line…）人定、写死；宏 AI/用户写、带参数、可复用。
  const MACRO_KEY = 'dsh-weather-sandbox/macro-lib-v2'
  const macros = new Map()   // name → { template, params, desc, uses, lastUsed }

  // ---- 内置骨架（随插件出厂，永远在）----
  // 8 个最通用的建筑元素。即使用户把 localStorage 清空、或者换一台机器，
  // 这几个也一定在 —— 新手打开就能用，不会面对一个空仓库。
  //
  // 【只暴露推不出来的参数】
  // 派生值一律用算式（x+w-t），不要写死成第二个参数 ——
  // 写死就会出现「改了 w 墙还在老位置」。判断标准：能不能由别的参数推出来。
  const BUILTIN_MACROS = [
    {
      name: '台基',
      desc: '两级收分台基，所有建筑的地面',
      // 第二级内收 1 格，尺寸减 2
      template: 'box {x} 0 {z} {w} 1 {d} {材质}; box {x+1} 1 {z+1} {w-2} 1 {d-2} {材质}',
      params: { x: 80, z: 80, w: 20, d: 20, 材质: 2 },
      mat: 2,
    },
    {
      name: '方墙',
      desc: '四面墙，墙厚 t，内部中空',
      // 南北两面通长；东西两面夹在中间，所以深度是 d
      template: 'box {x} {y} {z} {w} {h} {t} {材质}; box {x} {y} {z+d-t} {w} {h} {t} {材质}; '
        + 'box {x} {y} {z} {t} {h} {d} {材质}; box {x+w-t} {y} {z} {t} {h} {d} {材质}',
      params: { x: 80, y: 2, z: 80, w: 20, h: 8, t: 2, d: 20, 材质: 1 },
      mat: 1,
    },
    {
      name: '柱列',
      desc: '一排柱子，沿 z 方向每隔 gap 立一根',
      // 固定 4 根（模板长度写死），位置由 gap 推出来
      template: 'box {x} {y} {z} 1 {h} 1 {材质}; box {x} {y} {z+gap} 1 {h} 1 {材质}; '
        + 'box {x} {y} {z+gap*2} 1 {h} 1 {材质}; box {x} {y} {z+gap*3} 1 {h} 1 {材质}',
      params: { x: 88, y: 2, z: 88, h: 8, gap: 6, 材质: 1 },
      mat: 1,
    },
    {
      name: '阶梯顶',
      desc: '四层收分屋顶，每层向内缩 inset',
      // 每一层都由 x/w/y/inset 推出来
      template: 'box {x} {y} {z} {w} 1 {d} {材质}; '
        + 'box {x+inset} {y+step} {z+inset} {w-2*inset} 1 {d-2*inset} {材质}; '
        + 'box {x+2*inset} {y+2*step} {z+2*inset} {w-4*inset} 1 {d-4*inset} {材质}; '
        + 'box {x+3*inset} {y+3*step} {z+3*inset} {w-6*inset} 1 {d-6*inset} {材质}',
      params: { x: 80, y: 10, z: 80, w: 20, d: 20, inset: 1, step: 1, 材质: 2 },
      mat: 2,
    },
    {
      name: '台阶',
      desc: '三级台阶，每级降 1 格',
      // 三级各降 1 格，位置全由 y/z 推出来
      template: 'box {x} {y} {z} {w} 1 1 {材质}; box {x} {y-1} {z+1} {w} 1 1 {材质}; box {x} {y-2} {z+2} {w} 1 1 {材质}',
      params: { x: 86, z: 80, w: 8, y: 2, 材质: 2 },
      mat: 2,
    },
    {
      name: '门洞',
      desc: '在墙上挖穿一个门洞，并加门柱（真正通人）',
      // 顺序不能反：先 cut 挖穿、再立两侧门柱。
      // 反过来（先立柱后挖洞）柱子会被挖掉一角。
      template: 'cut {x} {y} {z} {w} {h} {d}; '
        + 'box {x-1} {y} {z} 1 {h} {d} {材质}; box {x+w} {y} {z} 1 {h} {d} {材质}',
      params: { x: 88, y: 3, z: 80, w: 8, h: 6, d: 2, 材质: 2 },
      mat: 2,
    },
    {
      name: '窗洞',
      desc: '在墙上挖穿一个窗洞，并加窗台（真正透光）',
      // 先挖穿，再在洞口下方补一条窗台
      template: 'cut {x} {y} {z} {w} {h} {d}; box {x-1} {y-1} {z} {w+2} 1 {d} {材质}',
      params: { x: 84, y: 6, z: 80, w: 4, h: 3, d: 2, 材质: 2 },
      mat: 2,
    },
    {
      name: '院墙',
      desc: '四面院墙，高度 h，墙厚 1',
      template: 'box {x} {y} {z} {w} {h} 1 {材质}; box {x} {y} {z+d-1} {w} {h} 1 {材质}; '
        + 'box {x} {y} {z} 1 {h} {d} {材质}; box {x+w-1} {y} {z} 1 {h} {d} {材质}',
      params: { x: 70, y: 2, z: 70, w: 40, d: 40, h: 4, 材质: 1 },
      mat: 1,
    },
  ]

  // 把内置骨架装进仓库。同名的不覆盖 —— 用户改过的保持用户的版本。
  function seedBuiltinMacros() {
    let n = 0
    let upgraded = 0
    for (const m of BUILTIN_MACROS) {
      const cur = macros.get(m.name)
      if (cur) {
        // 【老宏迁移：材质参数化】
        // 8 个内置宏原来把材质写死在模板里（字面量 1 或 2）。仓库里已经存在
        // localStorage 的一份，光改 BUILTIN_MACROS 不会生效 —— loadMacroLib 读的是旧的那份。
        // 判定办法：把新模板里的 {材质} 换回原来的字面量，如果和存着的一模一样，
        // 说明用户没动过这个宏，可以安全升级；动过就保留用户的版本。
        if (typeof cur.template === 'string' && !cur.template.includes('{材质}')
          && cur.template === m.template.replace(/\{材质\}/g, String(m.mat))) {
          cur.template = m.template
          cur.params = { ...m.params, ...(cur.params || {}) }
          if (!Number.isFinite(Number(cur.params.材质))) cur.params.材质 = m.params.材质
          upgraded++
        }
        continue
      }
      macros.set(m.name, {
        template: m.template,
        params: m.params,
        desc: m.desc,
        uses: 0,
        lastUsed: 0,
        builtin: true,
        createdAt: Date.now(),
      })
      n++
    }
    if (upgraded) saveMacroLib()
    return n
  }


  // 读存储里的用户宏，然后补上内置骨架。
  //
  // 【必须被调用】漏了这一步，刷新页面后宏就只剩内存里那一次会话的。
  // 由 init 和第一次访问宏仓库时调用（见 ensureMacrosLoaded）。
  function loadMacroLib() {
    try {
      const raw = window.localStorage.getItem(MACRO_KEY)
      if (raw) {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          macros.clear()
          for (const m of arr) {
            if (!m || typeof m.name !== 'string') continue
            // 兼容：老版存的是 text，新版是 template
            const template = typeof m.template === 'string' ? m.template
              : (typeof m.text === 'string' ? m.text : null)
            if (!template) continue
            macros.set(m.name, {
              template,
              params: (m.params && typeof m.params === 'object') ? m.params : {},
              desc: typeof m.desc === 'string' ? m.desc : '',
              uses: Number.isFinite(m.uses) ? m.uses : 0,
              lastUsed: Number.isFinite(m.lastUsed) ? m.lastUsed : 0,
              // 归档判据需要知道「什么时候建的」。老数据没有这个字段，
              // 退回用 lastUsed（常年为 0），再由 sweepMacros 决定去留。
              createdAt: Number.isFinite(m.createdAt) ? m.createdAt : 0,
              archived: m.archived === true,
            })
          }
        }
      }
    } catch (error) {
      // 存储坏了也要有内置的，不能让用户面对一个空仓库
    }
    // 不管存储读没读到，内置骨架一定补上
    seedBuiltinMacros()
    macrosLoaded = true
    return macros.size
  }

  // 惰性加载：任何访问宏仓库的入口先调它。
  // 这样即使 init 里没加载（比如引擎只被读数据），也不会看到空仓库。
  let macrosLoaded = false
  function ensureMacrosLoaded() {
    if (!macrosLoaded) loadMacroLib()
  }

  function saveMacroLib() {
    try {
      const arr = []
      for (const [name, m] of macros) {
        arr.push({
          name,
          template: m.template,
          params: m.params,
          desc: m.desc,
          uses: m.uses,
          lastUsed: m.lastUsed,
        })
      }
      window.localStorage.setItem(MACRO_KEY, JSON.stringify(arr))
      return true
    } catch (error) { return false }
  }

  // 把模板里的 {名字} 或 {算式} 替换成实际值，没给的参数原样留着。
  // 模板可以写 {x+w-t}，派生参数跟着基础参数走 ——
  // 写死成第二个参数就会出现「改了 w 墙还在老位置」。
  //
  // 【安全边界：这不是 eval】只认数字、参数名、+ - * / ( ) 和空格。
  // 自己写递归下降求值器，不用 Function/eval —— 模板来自 localStorage，
  // 也是 AI 写的，不该有执行任意代码的口子。
  //
  // 算不出来时返回原文让 parseCommands 报错，绝不用 0 兜底
  // （那会把「写错」变成「建了个别的东西」）。
  const ARITH = /^[0-9A-Za-z_\u4e00-\u9fa5+\-*/().\s]+$/

  function evalArith(expr, params) {
    const s = String(expr)
    if (!ARITH.test(s)) return null
    let i = 0
    const peek = () => s[i]
    const skip = () => { while (i < s.length && /\s/.test(s[i])) i++ }

    function parseExpr() {
      let v = parseTerm()
      if (v === null) return null
      skip()
      while (peek() === '+' || peek() === '-') {
        const op = s[i++]
        const r = parseTerm()
        if (r === null) return null
        v = op === '+' ? v + r : v - r
        skip()
      }
      return v
    }
    function parseTerm() {
      let v = parseFactor()
      if (v === null) return null
      skip()
      while (peek() === '*' || peek() === '/') {
        const op = s[i++]
        const r = parseFactor()
        if (r === null) return null
        if (op === '/' && r === 0) return null      // 除零 → 算不出来
        v = op === '*' ? v * r : v / r
        skip()
      }
      return v
    }
    function parseFactor() {
      skip()
      if (peek() === '-') { i++; const v = parseFactor(); return v === null ? null : -v }
      if (peek() === '+') { i++; return parseFactor() }
      if (peek() === '(') {
        i++
        const v = parseExpr()
        if (v === null) return null
        skip()
        if (peek() !== ')') return null
        i++
        return v
      }
      // 数字
      const numMatch = /^\d+(\.\d+)?/.exec(s.slice(i))
      if (numMatch) { i += numMatch[0].length; skip(); return Number(numMatch[0]) }
      // 参数名（字母/下划线/中文开头）
      const nameMatch = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*/.exec(s.slice(i))
      if (nameMatch) {
        i += nameMatch[0].length
        const key = nameMatch[0]
        if (!params || !Object.prototype.hasOwnProperty.call(params, key)) return null
        const n = Number(params[key])
        return Number.isFinite(n) ? n : null
      }
      return null
    }

    skip()
    const v = parseExpr()
    skip()
    if (v === null || i !== s.length) return null     // 有没吃掉的字符 → 不合法
    return Number.isFinite(v) ? v : null
  }

  // 把模板里的 {名字} 或 {算式} 替换成实际值，没给的参数原样留着。
  //
  // 【第 4 个参数 extra】给累积量用。宏里可以写「层」这个特殊变量：
  //   repeat 5 { box {x} {y+层*层高} {z} {w} {层高} {d} {材质} } 0 0 0
  //   第 0 层 y=y0，第 1 层 y=y0+层高…… 这就是"上一层"的替代品。
  // 早先宏只能算绝对坐标，叠塔每层都得手动传 y（实测：7 层宝塔要手写 7 遍）。
  function expandTemplate(template, params, extra) {
    const env = extra ? { ...(params || {}), ...extra } : params
    const 替换占位符 = (s) => String(s).replace(/\{([^{}]+)\}/g, (whole, inner) => {
      const key = String(inner).trim()
      if (env && Object.prototype.hasOwnProperty.call(env, key)) {
        const n = Number(env[key])
        if (Number.isFinite(n)) return String(Math.trunc(n))
      }
      const v = evalArith(key, env)
      if (v !== null) return String(Math.trunc(v))
      return whole
    })

    // 【先把 repeat 的循环体保护起来，再替换占位符】
    // 花括号有两种含义，正则分不清：
    //   {x+1}      占位符 → 替换
    //   { box ... } repeat 的循环体 → 原样保留（里面可能还有占位符）
    // 早先只用 /\{([^{}]+)\}/ 一刀切，循环体里只要再嵌一个 {层*3} 就整段崩
    // （正则不跨嵌套），{层*3} 原样留下，一路报 need。
    //
    // 现在：扫到 `repeat N {` 就按括号配对找到它对应的 }，
    // 把整段循环体挖出来存进 保护，用哨兵顶替；替换完再递归放回去。
    let text = String(template)
    const 保护 = []
    const 挖出循环体 = (s) => {
      let out = ''
      let i = 0
      while (i < s.length) {
        // 找到 repeat ... { 的位置
        const m = /(^|[;\n]|\s)repeat\s+/i.exec(s.slice(i))
        if (!m) { out += s.slice(i); break }
        const repStart = i + m.index + m[1].length
        // 从这个 { 开始配对
        const open = s.indexOf('{', repStart)
        if (open < 0) { out += s.slice(i); break }
        // repeat 和 { 之间不能有别的 { （那是占位符不是循环体）
        if (s.slice(repStart, open).includes('{')) { out += s.slice(i); break }
        let depth = 0
        let close = -1
        for (let j = open; j < s.length; j++) {
          if (s[j] === '{') depth++
          else if (s[j] === '}') { depth--; if (depth === 0) { close = j; break } }
        }
        if (close < 0) { out += s.slice(i); break }
        out += s.slice(i, open)
        保护.push(s.slice(open, close + 1))
        out += '\u0000' + (保护.length - 1) + '\u0000'
        i = close + 1
      }
      return out
    }
    text = 挖出循环体(text)
    text = 替换占位符(text)
    // 循环体放回去时也要替换它内部的占位符（递归，处理嵌套和 {层}）
    text = text.replace(/\u0000(\d+)\u0000/g, (m, k) => expandTemplate(保护[Number(k)], params, extra))
    return text
  }

  // 带「层」变量的展开：模板里如果引用了 层（`{层}` 或 `{层*3}` 都算），
  // 就按 层数 逐层生成。
  //   expandLayered('box {x} {y+层*3} {z} 4 3 4 1', {x:0,y:0,z:0}, 5)
  //   → 5 条指令，y 递增
  // 没有引用 层 就原样展开一次，行为不变。
  function expandLayered(template, params, layers) {
    const n = Math.max(1, Math.min(64, Math.trunc(layers || 1)))
    const src = String(template)
    // 【判据：模板里出现「层」就展开】
    // 试过三种更聪明的正则（只认裸 {层}、只认花括号内、要求无嵌套），
    // 每一种都会漏掉 `repeat 3 { box {层*3} ... }` 这种情况 ——
    // {层*3} 处在外层花括号里，那些正则都匹配不到（实测，每次都是它）。
    // 简单判据反而最可靠：模板里有这个字，就按层展开；
    // 没有的话展开一次，行为完全不变。
    const 用了层 = src.includes('层')
    if (!用了层) return expandTemplate(src, params)
    const out = []
    for (let i = 0; i < n; i++) out.push(expandTemplate(src, params, { 层: i, 层数: n }))
    return out.join('\n')
  }

  // 存一个宏。
  //   name      中文名（人看得懂）
  //   template  带 {参数} 的指令模板
  //   params    默认参数
  //   desc      一句话说明
  function saveMacro(name, template, params, desc) {
    ensureMacrosLoaded()
    const n = String(name || '').trim().slice(0, 24)
    const t = String(template || '').trim()
    if (!n || !t) return null

    // 存之前先展开一次验证 —— 存一个坏宏进仓库是给未来的自己埋雷
    // 用 expandLayered：模板里写了 {层} 的，按 params.层数 展开后再验，
    // 否则「层」算不出来，一个合法宏会被误判成"无法解析"（实测踩过）。
    const probe = expandLayered(t, params || {}, (params && params.层数) || 1)
    const { tasks, errors } = parseCommands(probe)
    if (!tasks.length) return { error: '无法解析', errors, expanded: probe }

    macros.set(n, {
      template: t,
      params: (params && typeof params === 'object') ? params : {},
      desc: String(desc || '').slice(0, 60),
      uses: 0,
      lastUsed: 0,
      createdAt: Date.now(),
    })
    saveMacroLib()
    // 存新宏时顺手清一遍：长期没用过的标归档
    try { sweepMacros() } catch (e) { /* 清扫失败不影响存宏 */ }
    return { name: n, commands: tasks.length, params: Object.keys(params || {}) }
  }

  // 宏目录分两级：默认只给名字+说明+参数名（约 20 token/个），
  // detail=true 才带完整模板（几百字符）。不要一上来全拉。
  // uses 只在内部用于排序，不返回（对调用方是噪音）。
  function listMacros(detail) {
    ensureMacrosLoaded()
    const out = []
    for (const [name, m] of macros) {
      const row = {
        name,
        desc: m.desc || '',
        params: Object.keys(m.params || {}),
      }
      // 【uses 要露出来】
      // 以前只在内存里排序用，不返回 —— 于是「用了 500 次的宏」和「一次没用的宏」
      // 在目录里长得一模一样，AI 分不清哪些是被验证过的。
      // 用一次给一个字符，很便宜；不用的宏根本不出现在目录里（见下面的过滤）。
      if (detail) {
        row.template = m.template
        row.defaults = m.params
      }
      out.push({ row, uses: m.uses || 0 })
    }
    // 常用的排前面
    out.sort((a, b) => (b.uses - a.uses) || a.row.name.localeCompare(b.row.name))
    const now = Date.now()
    // 归档的不进目录（但按名字 run 仍然能用 —— 归档不是删除）
    const visible = out.filter((x) => macroState(x.row && macros.get(x.row.name), now) !== 'archived')
    const used = visible.filter((x) => x.uses > 0)
    const unused = visible.filter((x) => x.uses === 0)
    const rows = used.map((x) => ({ ...x.row, uses: x.uses }))
    // 【没被用过的：逐个列出名字，只是不带说明和参数名】
    // 早先这里压成一行「（未使用 N 个）：a b c …」，结果 AI 完全看不见这些宏存在 ——
    // 想用某个宏得先知道它叫什么，压成一行等于把它从仓库里抹掉。
    // 现在每个占 ~3 token（只有名字），11 个约 33 token，换回「看得见」。
    // 要参数就 macroDetail(名字)，那一步才付钱。
    for (const x of unused) rows.push({ name: x.row.name, uses: 0 })
    return rows
  }

  // 单个宏的详情（AI 想用某个封装的完整信息时调）
  function macroDetail(name) {
    ensureMacrosLoaded()
    const m = macros.get(name)
    if (!m) return null
    return {
      name,
      desc: m.desc || '',
      template: m.template,
      defaults: m.params,
      uses: m.uses || 0,
    }
  }

  // ============================================================
  //  宏归档：只用行为数据决定去留，不做质量评价
  // ============================================================
  // 【判据】三类，全是客观事实：
  //   ① 用过的       → 保留，按次数排在前面
  //   ② 从没用过     → 折叠成一行（不是删，按名字仍能调）
  //   ③ 很久没用了   → 标记 archived，目录里完全不出现
  //
  // 「很久」按【调用次数为 0 且创建超过 N 天】判，不看"好不好"。
  // 这样淘汰依据是使用痕迹，不是评价 —— 评价会撒谎，痕迹不会。
  const ARCHIVE_DAYS = 30

  function macroState(m, now) {
    if (!m) return '未用'
    const uses = m.uses || 0
    if (m.archived) return 'archived'
    if (m.builtin) return uses > 0 ? '常用' : '未用'   // 内置的不归档
    if (uses > 0) return uses >= 5 ? '常用' : '用过'
    const born = Number.isFinite(m.createdAt) ? m.createdAt : (m.lastUsed || 0)
    if (born && now - born > ARCHIVE_DAYS * 86400000) return 'archived'
    return '未用'
  }

  // 把长期没用的宏真正标成 archived（只改标记，不删数据）。
  // 由调用方决定何时跑 —— 每次写宏时顺手跑一次最自然。
  function sweepMacros() {
    ensureMacrosLoaded()
    const now = Date.now()
    let changed = 0
    for (const [, m] of macros) {
      if (m.archived) continue
      // 【内置宏不归档】它们是出厂功能，不是"用久了没用过的垃圾"。
      // 归档掉会让新用户拿到一个空仓库，而且按名字调仍然能用，逻辑上自相矛盾。
      if (m.builtin) continue
      if ((m.uses || 0) > 0) continue
      const born = Number.isFinite(m.createdAt) ? m.createdAt : (m.lastUsed || 0)
      if (born && now - born > ARCHIVE_DAYS * 86400000) { m.archived = true; changed++ }
    }
    if (changed) saveMacroLib()
    return changed
  }

  function removeMacro(name) {
    ensureMacrosLoaded()
    const ok = macros.delete(name)
    if (ok) saveMacroLib()
    return ok
  }

  // 调用宏。overrides 里的参数会覆盖默认值 —— 同一个宏建到不同位置。
  function runMacro(name, overrides, buildId) {
    ensureMacrosLoaded()
    const m = macros.get(name)
    if (!m) return null
    const params = { ...(m.params || {}), ...(overrides && typeof overrides === 'object' ? overrides : {}) }
    // 【分层展开】模板里写了 {层} 就按 层数 逐层生成。
    // 这是"引用上一层"的替代方案：层是 0,1,2…，乘上层高就能累加。
    const text = expandLayered(m.template, params, params.层数)
    // 【占位符没算出来要点名】
    // expandTemplate 算不出来的占位符会原样留在文本里，以前一路走到解析器，
    // 报的是「需要 7 个数字」—— 不说是哪个占位符、也不说缺哪个参数，
    // 调用方只能试三次才凑齐（`{y2}` 还是 `{w2}`？）。
    //
    // 【但 repeat 的循环体不是占位符】
    // `repeat 5 { box 100 0 100 2 6 2 1 }` 里的 { ... } 是循环体，
    // 它长得和占位符一模一样 —— 早先这里无差别地扫 /\{[^{}]+\}/，
    // 于是每个带 repeat 的宏都被判成"有占位符算不出来"，报 need 报的是整段循环体。
    // 现在先把循环体挖掉再扫。
    const 查残留 = (() => {
      let s = String(text)
      const 挖 = (str) => {
        let out = ''
        let i = 0
        while (i < str.length) {
          const m = /(^|[;\n]|\s)repeat\s+/i.exec(str.slice(i))
          if (!m) { out += str.slice(i); break }
          const repStart = i + m.index + m[1].length
          const open = str.indexOf('{', repStart)
          if (open < 0) { out += str.slice(i); break }
          if (str.slice(repStart, open).includes('{')) { out += str.slice(open + 1); i = open + 1; continue }
          let depth = 0
          let close = -1
          for (let j = open; j < str.length; j++) {
            if (str[j] === '{') depth++
            else if (str[j] === '}') { depth--; if (depth === 0) { close = j; break } }
          }
          if (close < 0) { out += str.slice(i); break }
          out += str.slice(i, open)
          // 循环体内部还要查（里面的 {x} 没替换一样是错），递归
          out += ' ' + 挖(str.slice(open + 1, close)) + ' '
          i = close + 1
        }
        return out
      }
      return 挖(s)
    })()
    const leftover = [...new Set(查残留.match(/\{[^{}]+\}/g) || [])]
    if (leftover.length) {
      return {
        ok: false,
        error: '宏「' + name + '」有占位符算不出来：' + leftover.join(' '),
        need: leftover.map((s) => s.slice(1, -1)),
        known: Object.keys(m.params || {}),
      }
    }
    m.uses = (m.uses || 0) + 1
    m.lastUsed = Date.now()
    saveMacroLib()
    // 【不回传参数和描述】
    // 不返回参数和描述：调用方刚传过，界面也不读（只读按钮上的 dataset.macro），
    // 每次要占 ~46 token。
    // 成本账本：宏只记【调用方真的敲了什么】—— 宏名 + 参数。
    // 展开后的指令是引擎自己算的，不占 AI 预算，所以传 来源=null 让 submitAI 不要记。
    const _r = submitAI(text, buildId || ('macro:' + name), null, null)
    try {
      noteCost('宏:' + name, String(name).length + JSON.stringify(overrides || {}).length,
        _r && _r.total ? _r.total : 0)
    } catch (e) { /* 记账失败不影响建造 */ }
    return _r
  }

  // ============================================================
  //  几何生成器（唯一实现）
  // ============================================================
  // 每个形状只写一次，用一个 emit 回调决定「直接落地」还是「收集成列表」：
  //   emit = (x, y, z, m) => setVoxel(x, y, z, m, id)       落地
  //   emit = (x, y, z, m) => { cells.push([x, y, z, m]) }   列表
  //
  // 几何只有一份（buildPavilion 和场景计划共用），改一处就行。
  // 坐标是相对中心的偏移，和格子精度无关：CELL 改大改小都不用动这里。

  // 中式凉亭：台基 → 柱 → 额枋 → 斗拱 → 攒尖顶 → 飞檐 → 宝顶 → 台阶
  function shapePavilion(cx, cz, emit) {
    const X = cx, Z = cz
    const p = (dx, y, dz, m) => emit(X + dx, y, Z + dz, m)

    for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) p(dx, 0, dz, 2)
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) p(dx, 1, dz, 2)
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) p(dx, 2, dz, 0)

    const spots = [[-4, -4], [4, -4], [-4, 4], [4, 4]]
    for (let y = 3; y <= 6; y++) {
      for (const [px, pz] of spots) {
        p(px, y, pz, 0)
        if (y >= 4 && y <= 5) {
          p(px + 1, y, pz, 0); p(px - 1, y, pz, 0)
          p(px, y, pz + 1, 0); p(px, y, pz - 1, 0)
        }
      }
    }

    for (const [ax, az, bx, bz] of [
      [-4, -4, 4, -4], [4, -4, 4, 4], [4, 4, -4, 4], [-4, 4, -4, -4],
    ]) {
      const steps = Math.max(Math.abs(bx - ax), Math.abs(bz - az))
      for (let i = 0; i <= steps; i++) {
        const t = steps === 0 ? 0 : i / steps
        p(Math.round(ax + (bx - ax) * t), 6, Math.round(az + (bz - az) * t), 0)
      }
    }

    for (const [px, pz] of spots) {
      p(px, 7, pz, 2)
      p(px + 1, 7, pz, 2); p(px - 1, 7, pz, 2)
      p(px, 7, pz + 1, 2); p(px, 7, pz - 1, 2)
    }

    for (const [y, r] of [[8, 6], [9, 5], [10, 4], [11, 3], [12, 1]]) {
      for (let dx = -r; dx <= r; dx++)
        for (let dz = -r; dz <= r; dz++)
          if (Math.max(Math.abs(dx), Math.abs(dz)) === r) p(dx, y, dz, 1)
    }

    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      p(sx * 7, 8, sz * 7, 1)
      p(sx * 6, 9, sz * 6, 1)
    }

    p(0, 13, 0, 2); p(0, 14, 0, 2); p(0, 15, 0, 2)
    p(1, 14, 0, 2); p(-1, 14, 0, 2); p(0, 14, 1, 2); p(0, 14, -1, 2)

    for (let i = 0; i < 3; i++)
      for (let dx = -2; dx <= 2; dx++) p(dx, 2 - i, 7 + i, 2)
  }

  // 小船：龙骨 → 船底 → 船身 → 船舷 → 甲板 → 船舱 → 桅杆 → 帆 → 舵
  function shapeBoat(cx, cz, emit) {
    const X = cx, Z = cz
    const box = (x, y, z, w, h, d, m) => {
      for (let a = 0; a < w; a++) for (let b = 0; b < h; b++) for (let c = 0; c < d; c++)
        emit(X + x + a, y + b, Z + z + c, m)
    }
    const shell = (x, y, z, w, h, d, m) => {
      for (let a = 0; a < w; a++) for (let b = 0; b < h; b++) for (let c = 0; c < d; c++) {
        const s = a === 0 || a === w - 1 || b === 0 || b === h - 1 || c === 0 || c === d - 1
        if (s) emit(X + x + a, y + b, Z + z + c, m)
      }
    }
    box(6, 0, 2, 8, 1, 4, 2)
    box(3, 1, 1, 14, 1, 6, 2)
    box(1, 2, 0, 18, 1, 8, 2)
    box(0, 3, 0, 20, 1, 1, 0)
    box(0, 3, 9, 20, 1, 1, 0)
    box(0, 3, 1, 1, 1, 8, 0)
    box(19, 3, 1, 1, 1, 8, 0)
    box(1, 3, 1, 18, 1, 8, 1)
    box(-1, 3, 3, 1, 1, 4, 2)
    box(20, 3, 3, 1, 1, 4, 2)
    shell(7, 4, 2, 6, 3, 6, 0)
    box(9, 7, 4, 1, 6, 1, 2)
    box(8, 9, 1, 1, 3, 7, 1)
    box(20, 1, 3, 1, 4, 4, 2)
  }

  // ============================================================
  //  场景计划：把内置场景算成坐标列表，交给 AI 队列逐帧生长
  // ============================================================
  // buildPavilion / buildBoat 都是「调用时立刻 setVoxel 摆完」。
  // scenePlan 改为两步：先用收集函数拿到坐标（不写 voxels），
  // 再塞进 aiQueue 由 pumpAI 逐帧放，才有生长动画。
  // 不用手写 box 指令：几何用相对中心的偏移，格子精度变化时自动适配。
  function scenePlan(name, cx, cz) {
    const X = Number.isFinite(cx) ? Math.trunc(cx) : Math.floor(GRID_X / 2)
    const Z = Number.isFinite(cz) ? Math.trunc(cz) : Math.floor(GRID_Z / 2)
    const cells = []

    // 假 put：只收集坐标，不写 voxels
    const collect = (x, y, z, m) => {
      if (!inBounds(x, y, z)) return false
      cells.push([x, y, z, m])
      return true
    }

    if (name === 'pavilion') {
      shapePavilion(X, Z, collect)
    } else if (name === 'boat') {
      shapeBoat(X, Z, collect)
    } else {
      return null
    }

    if (!cells.length) return { ok: false, error: 'nothing to build (out of bounds?)' }

    // 整批算一个撤销步
    if (typeof beginOp === 'function') beginOp()
    aiQueue.push({ name: 'scene:' + name, cells, at: 0, buildId: 'scene:' + name + ':' + Date.now() })
    // 和 submitAI 同一套计量：上一批跑完了就重新从 0 开始数
    if (!aiActive) aiDone = 0
    aiActive = true
    aiTotal = aiDone + cells.length

    return { ok: true, commands: 1, total: cells.length }
  }



  // ============================================================
  //  快照：把一栋建筑【复制】成图纸，不拆它
  // ============================================================
  // collectBuilding 是「收纳」：存图纸 + 原地清空 + 砖进仓库。
  // 但「建完自动存档」要的是另一件事：【留个副本，建筑继续留在世界上】。
  // 两者目的相反，所以不能复用。
  //
  // 【去重逻辑全部在这里，AI 不用管】
  //   · 内容完全相同 → 跳过，不存
  //   · 同名但内容不同 → 存成 "名字 v2" / "名字 v3"
  //   · 名字不同 → 新建
  // 这样 AI 只需要给个名字，版本管理和去重由电脑做。
  function cellHash(cells) {
    // 简单稳定的哈希：坐标和材质揉进一个整数。
    // 不需要密码学强度，只要「一样的东西算出一样的值」。
    let h = 2166136261
    for (const c of cells) {
      h ^= (c[0] & 0x3ff)
      h = Math.imul(h, 16777619)
      h ^= (c[1] & 0x3f)
      h = Math.imul(h, 16777619)
      h ^= (c[2] & 0x3ff)
      h = Math.imul(h, 16777619)
      h ^= (c[3] & 0x7)
      h = Math.imul(h, 16777619)
    }
    return (h >>> 0)
  }

  // ============================================================
  //  相似度：这个我要造的，是不是已经有现成的
  // ============================================================
  // 【为什么要做】再造一栋楼之前，如果库里已经有一个几乎一样的，
  // 那 286 token 的指令就是白写的。但"像不像"没法靠看，得算。
  //
  // 做法：给一组尺寸特征（不同层数 → 宽深），和每个宏/图纸的尺寸比。
  // 只比"体量轮廓"，不比材质——同一栋楼换个颜色还是那栋楼。
  // 输出按相似度排序，只回名字和分值，不回结构。
  function similarTo(target, opts) {
    const o = opts || {}
    const top = Math.max(1, Math.min(10, Math.trunc(o.数量 || 3)))
    const minScore = Number.isFinite(o.阈值) ? o.阈值 : 0.75

    // 目标签名：尺寸三元组；给尺寸就用尺寸，给名字就从图纸取
    let tw, th, td
    if (Array.isArray(target)) {
      tw = target[0]; th = target[1]; td = target[2]
    } else if (typeof target === 'object' && target) {
      tw = target.宽 || target.w; th = target.高 || target.h; td = target.深 || target.d
    } else {
      ensureBlueprintsLoaded()
      const bp = blueprints.get(String(target))
      if (!bp) return { ok: false, error: '没有这个：' + target }
      tw = bp.size[0]; th = bp.size[1]; td = bp.size[2]
    }
    if (!tw || !th) return { ok: false, error: '需要尺寸（宽/高/深）或一张已有的图纸名' }
    if (!td) td = tw

    // 体量相似度：三个轴的比例差越小越像。
    // 用几何平均，避免「一个轴对了另一个差很远」被平均掉。
    const sim = (a, b) => {
      if (!a || !b) return 0
      const r1 = Math.min(a, b) / Math.max(a, b)
      return r1
    }
    const score = (w, h, d) => {
      const s = sim(tw, w) * sim(th, h) * sim(td, d)
      return Math.cbrt(s)
    }

    const out = []
    ensureMacrosLoaded()
    for (const [name, m] of macros) {
      const p = m.params || {}
      const w = Number.isFinite(p.w) ? p.w : null
      const h = Number.isFinite(p.h) ? p.h : null
      const d = Number.isFinite(p.d) ? p.d : (w)
      // 宏的参数不全一样，只对有 w/h 的才比
      if (w === null || h === null) continue
      const sc = score(w, h, d)
      if (sc >= minScore) out.push({ 类型: '宏', 名: name, 相似: Number(sc.toFixed(2)), 尺寸: [w, h, d] })
    }
    ensureBlueprintsLoaded()
    for (const [name, bp] of blueprints) {
      if (!bp.size) continue
      const sc = score(bp.size[0], bp.size[1], bp.size[2])
      if (sc >= minScore) out.push({ 类型: '图纸', 名: name, 相似: Number(sc.toFixed(2)), 尺寸: bp.size.slice(0, 3) })
    }
    out.sort((a, b) => b.相似 - a.相似)
    return { 目标: [tw, th, td], 阈值: minScore, 命中: out.slice(0, top) }
  }

  // ============================================================
  //  街区生成：一次调用铺一片，而不是一栋一栋摆
  // ============================================================
  // 【为什么要做】一栋一栋造，每次都要：找地方 → 写指令 → 确认。
  // 而一片街区里每栋房子的动作是完全一样的，只是坐标不同。
  //
  // 输入：区域、地块尺寸、间距、房子样式、高度随机区间。
  // 输出：铺了几栋、占多大地、有没有因为到上限提前停。
  //
    // 每栋高度不同是最便宜的避免均质的手段，所以参数里带高度区间。
    //
    // 引擎没有随机源，用【坐标哈希】代替 ——
    // 同一块地、同样的参数，永远得到同样的一片房，重跑可复现。
  // ============================================================
  //  街区语汇：用规划概念说话，不用坐标
  // ============================================================
  // 【和 buildBlock 的区别】
  // buildBlock 是"一个固定配方的函数"：出几栋房，参数只有位置和尺寸。
  // 这里是"街区级的建筑语汇"：说的是真实规划里就有的概念 ——
  //   街宽 / 退线 / 地块 / 废墟 —— 一次调用，一座街区。
  //
  // 参数（全部可选，括号是默认）：
  //   街宽      街道的宽度（8）        ← 建筑之间的通道，不是缝
  //   退线      建筑离街多远（2）      ← 临街 0，退后 4
  //   地块宽    每个地块多大（14）
  //   地块深    每个地块多深（14）
  //   列/行     几列几块（3×3）
  //   最矮/最高 楼层高度区间（5~9）
  //   废墟      几块地做成废墟（0）    ← 按坐标哈希挑，可复现
  //   墙材质/屋顶材质/废墟材质
  //
  // 布局算法：
  //   每个地块之间的间距 = 街宽，建筑从地块边缘缩进 退线。
  //   所以相邻两栋楼之间的实际空隙 = 街宽 + 退线*2。
  function buildDistrict(opts) {
    const o = opts || {}
    const x0 = Math.max(0, Math.trunc(o.起X || o.x0 || 0))
    const z0 = Math.max(0, Math.trunc(o.起Z || o.z0 || 0))
    const 街宽 = Math.max(1, Math.trunc(o.街宽 === undefined ? 8 : o.街宽))
    const 退线 = Math.max(0, Math.trunc(o.退线 === undefined ? 2 : o.退线))
    const 地块宽 = Math.max(4, Math.trunc(o.地块宽 || 14))
    const 地块深 = Math.max(4, Math.trunc(o.地块深 || 地块宽))
    const cols = Math.max(1, Math.trunc(o.列 || 3))
    const rows = Math.max(1, Math.trunc(o.行 || 3))
    const hMin = Math.max(2, Math.trunc(o.最矮 || 5))
    const hMax = Math.max(hMin, Math.trunc(o.最高 || hMin + 4))
    const 废墟数 = Math.max(0, Math.trunc(o.废墟 || 0))
    const wallMat = Number.isFinite(o.墙材质) ? o.墙材质 : 1
    const roofMat = Number.isFinite(o.屋顶材质) ? o.屋顶材质 : 24
    const ruinMat = Number.isFinite(o.废墟材质) ? o.废墟材质 : 17   // 深灰
    const bid = o.buildId || ('街区:' + Date.now())

    // 一块地占 [地块宽, 地块深]，块与块之间的间距就是街宽
    const pitchX = 地块宽 + 街宽
    const pitchZ = 地块深 + 街宽
    const cmds = []
    let 建成 = 0
    let 废墟建成 = 0
    let 跳过 = 0
    let stopped = null

    const noise = (a, b) => {
      let h = 2166136261
      h = Math.imul(h ^ (a & 0xffff), 16777619)
      h = Math.imul(h ^ (b & 0xffff), 16777619)
      return ((h >>> 0) % 10000) / 10000
    }

    // 先算出所有地块中心，按哈希挑出哪些当废墟（可复现）
    const 地块列表 = []
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        地块列表.push({ r, c, px: x0 + c * pitchX, pz: z0 + r * pitchZ })
      }
    }
    // 按哈希排序取前 N 个做废墟 —— 同样的参数永远挑中同样几块
    const 废墟集 = new Set()
    if (废墟数 > 0 && 地块列表.length) {
      const 排序 = [...地块列表].sort((a, b) => noise(a.px, a.pz) - noise(b.px, b.pz))
      for (let i = 0; i < Math.min(废墟数, 排序.length); i++) 废墟集.add(排序[i].r + ',' + 排序[i].c)
    }

    for (const { r, c, px, pz } of 地块列表) {
      // 建筑占地 = 地块缩进退线
      const bw = 地块宽 - 退线 * 2
      const bd = 地块深 - 退线 * 2
      if (bw < 4 || bd < 4) { stopped = '退线太大，地块放不下建筑'; continue }
      const bx = px + 退线
      const bz = pz + 退线
      // 屋顶外挑 1 格，边界按 bw+2 判
      if (bx - 1 < 0 || bz - 1 < 0 || bx + bw + 1 > GRID_X || bz + bd + 1 > GRID_Z) {
        stopped = '超出世界边界'; continue
      }
      // 这块地上已经有东西就跳过
      let busy = false
      for (let ix = bx; ix < bx + bw && !busy; ix += 2)
        for (let iz = bz; iz < bz + bd; iz += 2)
          if (voxels.has(vkey(ix, 0, iz))) { busy = true; break }
      if (busy) { 跳过++; continue }

      const hh = hMin + Math.floor(noise(bx, bz) * (hMax - hMin + 1))
      const 是废墟 = 废墟集.has(r + ',' + c)

      if (是废墟) {
        // 【废墟：不是"少建几块"，是"塌了一半"】
        // 只留 3 面墙，高度砍到 1/3，用深色材质，顶不封
        const rh = Math.max(1, Math.floor(hh / 3))
        cmds.push('box ' + bx + ' 0 ' + bz + ' ' + bw + ' ' + rh + ' 1 ' + ruinMat)
        cmds.push('box ' + bx + ' 0 ' + pz + ' 1 ' + rh + ' ' + bd + ' ' + ruinMat)
        if (noise(bz, bx) > 0.5) {
          cmds.push('box ' + (bx + bw - 1) + ' 0 ' + pz + ' 1 ' + rh + ' ' + bd + ' ' + ruinMat)
        }
        // 断垣：留几块残墙立着
        const 残高 = rh + Math.floor(noise(bx + 7, bz + 7) * rh)
        cmds.push('box ' + (bx + Math.floor(bw / 2)) + ' 0 ' + (bz + bd - 1) + ' 1 ' + 残高 + ' 1 ' + ruinMat)
        废墟建成++
      } else {
        // 正常建筑：四面墙 + 外挑屋檐 + 居中门洞
        cmds.push('box ' + bx + ' 0 ' + bz + ' ' + bw + ' ' + hh + ' 1 ' + wallMat)
        cmds.push('box ' + bx + ' 0 ' + (bz + bd - 1) + ' ' + bw + ' ' + hh + ' 1 ' + wallMat)
        cmds.push('box ' + bx + ' 0 ' + bz + ' 1 ' + hh + ' ' + bd + ' ' + wallMat)
        cmds.push('box ' + (bx + bw - 1) + ' 0 ' + bz + ' 1 ' + hh + ' ' + bd + ' ' + wallMat)
        cmds.push('box ' + (bx - 1) + ' ' + hh + ' ' + (bz - 1) + ' ' + (bw + 2) + ' 1 ' + (bd + 2) + ' ' + roofMat)
        const dw = Math.min(3, Math.max(2, bw - 4))
        const dx = bx + Math.floor((bw - dw) / 2)
        cmds.push('cut ' + dx + ' 0 ' + (bz + bd - 1) + ' ' + dw + ' 4 1')
        建成++
      }
    }

    if (!cmds.length) return { ok: false, error: '这块区域放不下任何地块' }
    const r = submitAI(cmds.join('\n'), bid, null, null)
    try {
      noteCost('街区生成', JSON.stringify(opts || {}).length + 6, r && r.total ? r.total : 0)
    } catch (e) { /* 记账失败不影响建造 */ }
    const res = {
      ok: r.ok !== false,
      id: bid,
      地块: 建成 + 废墟建成,
      正常: 建成,
      废墟: 废墟建成,
      指令: cmds.length,
      total: r.total,
      at: r.at,
      size: r.size,
      街宽,
      退线,
    }
    if (跳过) res.已占用跳过 = 跳过
    if (stopped) res.stopped = stopped
    if (r.warning) res.warning = r.warning
    if (r.errors) res.errors = r.errors
    return res
  }

  function buildBlock(opts) {
    const o = opts || {}
    const x0 = Math.max(0, Math.trunc(o.起X || o.x0 || 0))
    const z0 = Math.max(0, Math.trunc(o.起Z || o.z0 || 0))
    const w = Math.max(2, Math.trunc(o.地块宽 || o.w || 14))
    const d = Math.max(2, Math.trunc(o.地块深 || o.d || w))
    const gap = Math.max(1, Math.trunc(o.间距 === undefined ? 4 : o.间距))
    const cols = Math.max(1, Math.trunc(o.列 || o.cols || 4))
    const rows = Math.max(1, Math.trunc(o.行 || o.rows || 4))
    const hMin = Math.max(2, Math.trunc(o.最矮 || o.hMin || 5))
    const hMax = Math.max(hMin, Math.trunc(o.最高 || o.hMax || hMin + 4))
    const wallMat = Number.isFinite(o.墙材质) ? o.墙材质 : 1
    const roofMat = Number.isFinite(o.屋顶材质) ? o.屋顶材质 : 24
    const bid = o.buildId || ('街区:' + Date.now())

    const pitchX = w + gap
    const pitchZ = d + gap
    const cmds = []
    let n = 0
    let stopped = null

    // 坐标哈希 → 0..1 的稳定"伪随机"。不用 Math.random，保证可复现。
    const noise = (a, b) => {
      let h = 2166136261
      h = Math.imul(h ^ (a & 0xffff), 16777619)
      h = Math.imul(h ^ (b & 0xffff), 16777619)
      return ((h >>> 0) % 10000) / 10000
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = x0 + c * pitchX
        const pz = z0 + r * pitchZ
        // 屋顶比墙外挑 1 格，所以边界要按 w+2 判，否则边缘那排的檐会被裁掉
        if (px - 1 < 0 || pz - 1 < 0 || px + w + 1 > GRID_X || pz + d + 1 > GRID_Z) {
          stopped = '超出世界边界'; continue
        }
        // 这块地上已经有东西就跳过
        let busy = false
        for (let ix = px; ix < px + w && !busy; ix += 2)
          for (let iz = pz; iz < pz + d; iz += 2)
            if (voxels.has(vkey(ix, 0, iz))) { busy = true; break }
        if (busy) continue

        // 高度参差：坐标哈希决定这栋多高（可复现）
        const hh = hMin + Math.floor(noise(px, pz) * (hMax - hMin + 1))
        // 四面墙（厚 1）
        cmds.push('box ' + px + ' 0 ' + pz + ' ' + w + ' ' + hh + ' 1 ' + wallMat)
        cmds.push('box ' + px + ' 0 ' + (pz + d - 1) + ' ' + w + ' ' + hh + ' 1 ' + wallMat)
        cmds.push('box ' + px + ' 0 ' + pz + ' 1 ' + hh + ' ' + d + ' ' + wallMat)
        cmds.push('box ' + (px + w - 1) + ' 0 ' + pz + ' 1 ' + hh + ' ' + d + ' ' + wallMat)
        // 屋顶：比墙多出一圈做屋檐
        cmds.push('box ' + (px - 1) + ' ' + hh + ' ' + (pz - 1) + ' ' + (w + 2) + ' 1 ' + (d + 2) + ' ' + roofMat)
        // 门：朝南，居中，高 4（人能进的最低高度）
        const dw = Math.min(3, Math.max(2, w - 4))
        const dx = px + Math.floor((w - dw) / 2)
        cmds.push('cut ' + dx + ' 0 ' + (pz + d - 1) + ' ' + dw + ' 4 1')
        n++
      }
    }

    if (!cmds.length) return { ok: false, error: '这块区域放不下任何地块' }
    // 来源传 null：这 96 条指令是引擎自己生成的，不占 AI 预算。
    // 由本函数自己记「调用方传了什么参数」。
    const r = submitAI(cmds.join('\n'), bid, null, null)
    try {
      noteCost('街区生成', JSON.stringify(opts || {}).length + 6, r && r.total ? r.total : 0)
    } catch (e) { /* 记账失败不影响建造 */ }
    const res = {
      ok: r.ok !== false,
      id: bid,
      地块: n,
      指令: cmds.length,
      total: r.total,
      at: r.at,
      size: r.size,
    }
    if (stopped) res.stopped = stopped
    if (r.warning) res.warning = r.warning
    if (r.errors) res.errors = r.errors
    return res
  }

  function snapshotBuilding(buildId, name) {
    const set = buildings.get(buildId)
    if (!set || set.size === 0) return { ok: false, error: 'no such building' }

    // 包围盒 → 锚点 + 相对坐标
    const bb = boundsOf(buildId)
    if (!bb) return { ok: false, error: 'empty' }
    const minX = bb.minX, maxX = bb.maxX
    const minY = bb.minY, maxY = bb.maxY
    const minZ = bb.minZ, maxZ = bb.maxZ
    const cells = []
    for (const k of set) {
      const [x, y, z] = unkey(k)
      const m = voxels.get(k)
      if (m === undefined) continue
      cells.push([x - minX, y - minY, z - minZ, m])
    }
    if (!cells.length) return { ok: false, error: 'empty' }

    const hash = cellHash(cells)

    // ---- 去重 1：内容完全一样，不管叫什么名字 ----
    for (const [existingName, bp] of blueprints) {
      if (bp.hash === hash) {
        return {
          ok: true,
          skipped: true,
          reason: 'identical',
          existing: existingName,
          count: cells.length,
        }
      }
    }

    // ---- 去重 2：同名但内容不同 → 版本化 ----
    // 【版本号取「已有最大值 + 1」，不是「第一个空位」】
    // 版本号取「已有最大值 + 1」，不是「第一个空位」。
    // 清理会删掉老版本、空位会重现；复用空位会让最老的名字混进 v3/v4 里。
    const base = String(name || '').trim().slice(0, 24) || autoName()
    let maxV = 0
    for (const [existingName, bp] of blueprints) {
      const b = bp.baseName || existingName
      if (b !== base) continue
      const m = /^.+ v(\d+)$/.exec(existingName)
      const n = m ? Number(m[1]) : 1
      if (n > maxV) maxV = n
    }
    const finalName = maxV === 0 ? base : (base + ' v' + (maxV + 1))

    blueprints.set(finalName, {
      name: finalName,
      baseName: base,
      anchor: [minX, minY, minZ],
      size: [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1],
      cells,
      hash,
      at: Date.now(),
    })
    saveBlueprintLib()

    return {
      ok: true,
      saved: finalName,
      baseName: base,
      versioned: finalName !== base,
      count: cells.length,
      size: [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1],
    }
  }

  // 没给名字时自动起一个 —— 电脑代劳，不花 AI 的 token
  let autoNameSeq = 0
  function autoName() {
    autoNameSeq += 1
    return '建筑-' + String(autoNameSeq).padStart(3, '0')
  }

  // ---- 清理：同名只留最新 3 个版本 ----
  // AI 不用管。每次存完自动跑一遍。
  const KEEP_VERSIONS = 3
  function pruneBlueprints() {
    ensureBlueprintsLoaded()
    const byBase = new Map()
    for (const [name, bp] of blueprints) {
      const base = bp.baseName || name
      if (!byBase.has(base)) byBase.set(base, [])
      byBase.get(base).push(bp)
    }
    let removed = 0
    for (const [, list] of byBase) {
      if (list.length <= KEEP_VERSIONS) continue
      // 最新的排前面
      list.sort((a, b) => (b.at || 0) - (a.at || 0))
      for (const old of list.slice(KEEP_VERSIONS)) {
        if (blueprints.delete(old.name)) removed++
      }
    }
    saveBlueprintLib()
    return removed
  }

  // ============================================================
  //  拾取：屏幕点 → 命中哪栋建筑
  // ============================================================
  // 拖拽旋转要先知道「你按住的是哪栋楼」。
  //
  // 【为什么不能只打地面】
  // 不能只打 y=0 平面：建筑有高度，鼠标点在屋顶时，从那个屏幕点发出的射线
  // 会打到建筑脚下跌之外的地面，落点偏离几十格。
  //
  // 所以按高度采样：从最高处往下逐层打，取第一个落在某栋建筑包围盒内的。
  // 从高打到低，因为人总是先看到屋顶。
  function pickBuilding(sx, sy, radius) {
    if (!lastVpInv) return null
    const rad = Number.isFinite(radius) ? radius : 16   // 格

    // 先收集每栋建筑的包围盒（XZ 矩形 + 高度上限）
    const boxes = []
    for (const bid of buildings.keys()) {
      const bb = boundsOf(bid)
      if (!bb) continue
      boxes.push({ bid, minX: bb.minX, minZ: bb.minZ, maxX: bb.maxX, maxZ: bb.maxZ, maxY: bb.maxY })
    }
    if (!boxes.length) return { building: null, cell: null }

    const maxTop = Math.max(...boxes.map((b) => b.maxY))

    // 从最高处往下扫。每一层打一次地面格，看落点在哪栋楼的包围盒里。
    // 步长 1 格（0.5 米）已经足够细；建筑最高也就 64 格。
    for (let y = maxTop; y >= 0; y--) {
      const g = pickGroundGrid(sx, sy, lastVpInv, lastW, lastH, y * CELL)
      if (!g) continue
      for (const b of boxes) {
        if (g.x < b.minX - rad || g.x > b.maxX + rad) continue
        if (g.z < b.minZ - rad || g.z > b.maxZ + rad) continue
        // 命中了。用「离包围盒中心最近」的优先，避免两个楼挨着时选错。
        return {
          building: b.bid,
          rotY: getBuildingRot(b.bid),
          cell: { x: g.x, z: g.z },
          atY: y,
          blocks: (buildings.get(b.bid) || new Set()).size,
        }
      }
    }

    // 没命中任何建筑 —— 退回纯地面拾取，给放置逻辑用
    const g0 = pickGroundGrid(sx, sy, lastVpInv, lastW, lastH)
    return { building: null, cell: g0 ? { x: g0.x, z: g0.z } : null }
  }

  function voxelStats() {
    let visible = 0
    for (let i = 0; i < BUCKET_COUNT; i++) visible += bucketInst[i]
    return { total: voxels.size, visible, buildings: buildings.size, blueprints: blueprints.size }
  }

  // ============================================================
  //  收纳：建筑 → 蓝图，原地清空
  // ============================================================
  // 采集：世界坐标 → 以包围盒最小角为锚点的局部坐标；存进蓝图库；从 voxels 删掉。
  // 存相对坐标是为了「素材化」：放到哪儿都行，钉死世界坐标就只能原地用。
  // cells 用四元数组不用对象，1000 块时省一半以上内存。
  //
  // 【必须持久化】图纸是这个世界的核心资产，纯内存的话退出就全没了。
  const blueprints = new Map()
  const BP_KEY = 'dsh-weather-sandbox/blueprints-v1'
  let blueprintsLoaded = false

  function loadBlueprintLib() {
    try {
      const raw = window.localStorage.getItem(BP_KEY)
      if (raw) {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          for (const b of arr) {
            if (!b || typeof b.name !== 'string') continue
            if (!Array.isArray(b.cells) || !b.cells.length) continue
            blueprints.set(b.name, {
              name: b.name,
              anchor: Array.isArray(b.anchor) ? b.anchor : [0, 0, 0],
              cells: b.cells,
              count: Number.isFinite(b.count) ? b.count : b.cells.length,
              size: Array.isArray(b.size) ? b.size : null,
              at: Number.isFinite(b.at) ? b.at : 0,
            })
          }
        }
      }
    } catch (error) {
      // 存储坏了就当空仓库，不要因此起不来
    }
    blueprintsLoaded = true
    return blueprints.size
  }

  function ensureBlueprintsLoaded() {
    if (!blueprintsLoaded) loadBlueprintLib()
  }

  function saveBlueprintLib() {
    try {
      const arr = []
      for (const [, b] of blueprints) {
        arr.push({
          name: b.name,
          anchor: b.anchor,
          cells: b.cells,
          count: b.count,
          size: b.size,
          at: b.at,
        })
      }
      // 太多就只留最近的若干张，避免撑爆 localStorage（一般 5MB 上限）
      const MAX_BP = 60
      const trimmed = arr.length > MAX_BP
        ? arr.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, MAX_BP)
        : arr
      if (trimmed.length !== arr.length) {
        blueprints.clear()
        for (const b of trimmed) blueprints.set(b.name, b)
      }
      window.localStorage.setItem(BP_KEY, JSON.stringify(trimmed))
      return true
    } catch (error) {
      // 存不下（配额满）：不影响本次会话，只是下次打开会丢
      return false
    }
  }

  // ---- 固化：把多个零散建筑合并成一个整体 ----
  // 分几次建的楼有好几个 buildId，但拖动/旋转/存图纸都该按整栋算。
  // 只改 voxelOwner 的指向、不动坐标 —— 零成本零风险。
  // 不给 targetId 就自动起名：整体-001、整体-002……
  function mergeBuildings(ids, targetId, saveName) {
    const src = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && x) : []
    if (!src.length) return { ok: false, error: 'no ids' }

    // 收集所有要合的方块
    const all = new Set()
    const found = []
    for (const id of src) {
      const set = buildings.get(id)
      if (!set || !set.size) continue
      found.push(id)
      for (const k of set) all.add(k)
    }
    if (!found.length) return { ok: false, error: 'nothing to merge' }
    if (!all.size) return { ok: false, error: 'no voxels' }

    // 目标 id：没给就生成一个不重名的
    let target = typeof targetId === 'string' && targetId ? targetId : null
    if (!target) {
      let n = 1
      while (buildings.has('整体-' + String(n).padStart(3, '0'))) n++
      target = '整体-' + String(n).padStart(3, '0')
    }

    // 【清空源建筑，再改写归属】
    // 顺序反了会出事：以前先 voxelOwner.set(k, target)、后 buildings.delete(id)，
    // 但 buildings 里源建筑的 Set 从来没被删过方块 —— 源 id 仍然挂着一份
    // 和 target 完全相同的 key 集合。那之后 demolishBuilding(源id) 会把
    // 已经合进去的方块删掉，用户看到的是「固化过的楼拆了，整体的也缺了一块」。
    //
    // 现在：源建筑的 Set 先清空再删，一套 key 只挂在一个 id 上。
    for (const id of found) {
      if (id !== target) {
        const set = buildings.get(id)
        if (set) set.clear()
        buildings.delete(id)
        buildingRot.delete(id)
        buildingAnchor.delete(id)
        invalidateBounds(id)
      }
    }
    // 改写归属：只动 voxelOwner 的指向
    for (const k of all) voxelOwner.set(k, target)
    buildings.set(target, all)
    invalidateBounds(target)
    // 目标原有的旋转角不再适用（合并后是一个新的整体）
    buildingRot.delete(target)
    buildingAnchor.delete(target)

    // 【固化同时存图纸】
    // 玩家点「固化」和 AI 调 voxel_merge 必须做同一件事 ——
    // 否则会出现「玩家固化后有图纸、AI 固化后没有」这种两套行为。
    // 所以存图纸放在引擎里做，saveName 传了就存。
    let snapshot = null
    if (typeof saveName === 'string' && saveName.trim()) {
      try { snapshot = snapshotBuilding(target, saveName.trim()) } catch (error) { snapshot = null }
    }

    return {
      ok: true,
      id: target,
      merged: found,
      blocks: all.size,
      snapshot,
      // 【没找到的 id 要报出来】
      // 以前只回 merged（合进去的那些），调用方传了 5 个 id 只合了 1 个时，
      // 返回值看着完全正常 —— 剩下 4 栋还站在原地，而 AI 以为都合完了。
      ...(src.length !== found.length
        ? { missing: src.filter((id) => !found.includes(id)) }
        : {}),
      // 告诉调用方：这栋楼现在是一个整体了，可以整体移动/旋转/收纳
    }
  }

  // 读一栋建筑的全部方块（打包值，含材质和发光档）。
  // 返回 { id, count, size:[w,h,d], anchor:[x,y,z], cells:[[lx,ly,lz,packed],...] }
  // 坐标是相对包围盒最小角的局部坐标。
  // 没有这栋建筑时返回 null。
  function readBuilding(buildId) {
    const set = buildings.get(buildId)
    if (!set || set.size === 0) return null
    const bb = boundsOf(buildId)
    if (!bb) return null
    const cells = []
    for (const k of set) {
      const [x, y, z] = unkey(k)
      const packed = voxels.get(k)
      if (packed === undefined) continue
      cells.push([x - bb.minX, y - bb.minY, z - bb.minZ, packed])
    }
    return {
      id: buildId,
      count: cells.length,
      size: spanOf(bb),
      anchor: [bb.minX, bb.minY, bb.minZ],
      cells,
    }
  }

  // ============================================================
  //  建筑自检：几何留在引擎里算，只把结论交出去
  // ============================================================
  // readBuilding 输出全部坐标（2897 块 ≈ 10k token），
  // 但调用方通常只需要判定结论。这里就地算完，输出与建筑规模无关。
  // 只读 voxels / buildings，不写。
  function analyzeBuilding(buildId, opts) {
    const set = buildings.get(buildId)
    if (!set || set.size === 0) return null
    const bb = buildings.get(buildId) && boundsOf(buildId)
    if (!bb) return null
    const o = opts || {}
    const want = (k) => !o.项 || !Array.isArray(o.项) || o.项.includes(k)

    const [W, H, D] = spanOf(bb)

    // ---- 一轮遍历：材质分布 + 悬空 + 露出面 ----
    // 【悬空的正确判据：有没有路径连到地面】
    // 一开始我用的是「正下方没有方块」—— 这个判据是错的，实测：
    //   · hollow 6x5x6 空心壳 → 报 16 块悬空（顶板）  ← 建筑上完全正常
    //   · 柱子 + 挑檐方板     → 报 15 块悬空（挑出的檐）← 中式屋顶的标准做法
    // 挑檐、空壳顶板、拱券都靠「横向连接」支撑，不靠正下方。
    // 所以正确的判据是**连通性**：从 y=0 的方块出发做 BFS，
    // 走不到的方块才是真悬空（游离在空中的孤岛）。
    // 这个 BFS 和下面「可进入」共用同一套邻居定义。
    const matCount = new Map()
    let 露出面 = 0
    // 用公共的 NX/NY/NZ 与 eachCell —— 和面剔除、BFS 共用同一套邻居定义
    eachCell(set, (x, y, z, k, packed) => {
      if (packed === undefined) return
      const m = packed & 63
      matCount.set(m, (matCount.get(m) || 0) + 1)
      露出面 += exposedFaces(x, y, z)
    })

    // ---- 悬空：从世界地面 (y=0) 出发的方块连通性 BFS ----
    let 悬空 = 0
    if (want('悬空') || o.全) {
      const 到地 = new Set()
      const q = []
      eachCell(set, (x, y, z, k) => {
        if (y === 0) { 到地.add(k); q.push(k) }
      })
      let head = 0
      while (head < q.length) {
        const kb = q[head++]
        const [x, y, z] = unkey(kb)
        eachNeighbor(x, y, z, (nx, ny, nz, k2) => {
          if (!voxels.has(k2) || 到地.has(k2)) return
          到地.add(k2)
          q.push(k2)
        })
      }
      悬空 = set.size - 到地.size
    }

    // ---- 对称：以包围盒中心为轴，左右 / 前后比像素 ----
    // 只在体量不太大时算 —— 100 万块的建筑逐块查会卡住主线程，
    // 而那种规模本来也不靠对称性判断好坏。
    let 对称X = null, 对称Z = null
    if (set.size <= 60000 && (want('对称') || o.全)) {
      let okX = true, okZ = true
      for (const k of set) {
        if (!okX && !okZ) break
        const [x, y, z] = unkey(k)
        if (okX && !set.has(vkey(bb.maxX - (x - bb.minX), y, z))) okX = false
        if (okZ && !set.has(vkey(x, y, bb.maxZ - (z - bb.minZ)))) okZ = false
      }
      对称X = okX
      对称Z = okZ
    }

    // ---- 轮廓：每层的宽×深 ----
    // 【这是「看图」的极简替代】
    // 一层一对数字，7 层宝塔就是 7 对数 ≈ 100 token，
    // 但足以看出收分对不对、是不是宝塔形。比一万 token 的坐标有用得多。
    let 轮廓 = null
    if (want('轮廓') || o.全) {
      const rows = new Map()
      eachCell(set, (x, y, z) => {
        let r = rows.get(y)
        if (!r) { r = { x0: x, x1: x, z0: z, z1: z }; rows.set(y, r) }
        else {
          if (x < r.x0) r.x0 = x
          if (x > r.x1) r.x1 = x
          if (z < r.z0) r.z0 = z
          if (z > r.z1) r.z1 = z
        }
      })
      const ys = [...rows.keys()].sort((a, b) => a - b)
      // 层数太多就抽样（最多 32 行），仍然看得出整体形状
      const step = Math.max(1, Math.ceil(ys.length / 32))
      轮廓 = []
      for (let i = 0; i < ys.length; i += step) {
        const r = rows.get(ys[i])
        轮廓.push([ys[i], r.x1 - r.x0 + 1, r.z1 - r.z0 + 1])
      }
      if (ys.length && (轮廓[轮廓.length - 1][0] !== ys[ys.length - 1])) {
        const r = rows.get(ys[ys.length - 1])
        轮廓.push([ys[ys.length - 1], r.x1 - r.x0 + 1, r.z1 - r.z0 + 1])
      }
    }

    // ---- 层净高 ----
    // 【怎么量】把建筑内部掏空后的每一段「连续空气」的高度，就是净高。
    // 一段是 2 格、另一段是 3 格，说明这栋楼被楼板分成了窄腔 —— 人只能蹲着走。
    // 判据只看「最矮的那段」，因为能不能住人由最差的那层决定。
    let 层净高 = null
    if ((want('层净高') || o.全) && set.size <= 60000) {
      // 在包围盒内逐条竖线扫，记录每一段【被上下夹住】的连续空气长度
      const spans = []
      for (let x = bb.minX + 1; x < bb.maxX; x++) {
        for (let z = bb.minZ + 1; z < bb.maxZ; z++) {
          let run = 0
          let 顶上有方块 = false
          for (let y = bb.maxY; y >= bb.minY - 1; y--) {
            if (voxels.has(vkey(x, y, z))) {
              // 【判据：这段空气必须上有天花板、下有地板才算室内层高】
              // 只记「顶上有方块」的那一段；没有上下夹住的（露天的、实心块外侧）
              // 不是层高 —— 实测实心块报「层净高 1 格」就是这么来的。
              if (顶上有方块 && run > 0) spans.push(run)
              run = 0
              顶上有方块 = true
            } else if (顶上有方块) {
              run++
            }
          }
          // 循环走到底还在 run 里的那段，底下没有地板 -> 不算（只记被夹住的）
        }
      }
      if (spans.length) {
        let min = Infinity
        for (const s of spans) if (s < min) min = s
        层净高 = { 最矮: min, 样本: spans.length }
      }
    }

    // ---- 可进入性：从外部做洪水填充，看能不能碰到内部空腔 ----
    // 做法：包围盒外扩一圈当「外部」，BFS 走空气；
    // 如果内部存在被完全封死的空腔，说明这个房间进不去。
    let 可进入 = null
    if ((want('可进入') || o.全) && set.size <= 60000) {
      const PAD = 1
      const x0 = bb.minX - PAD, x1 = bb.maxX + PAD
      const y0 = Math.max(0, bb.minY - PAD), y1 = bb.maxY + PAD
      const z0 = bb.minZ - PAD, z1 = bb.maxZ + PAD
      const seen = new Set()
      const q = []
      // 从外扩盒的四条竖边灌进去
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) {
            const onEdge = x === x0 || x === x1 || z === z0 || z === z1 || y === y1 || y === y0
            if (!onEdge) continue
            const k = vkey(x, y, z)
            if (voxels.has(k) || seen.has(k)) continue
            seen.add(k); q.push([x, y, z])
          }
        }
      }
      let head = 0
      while (head < q.length) {
        const [x, y, z] = q[head++]
        for (let i = 0; i < 6; i++) {
          const nx = x + NX[i], ny = y + NY[i], nz = z + NZ[i]
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1 || nz < z0 || nz > z1) continue
          const k = vkey(nx, ny, nz)
          if (voxels.has(k) || seen.has(k)) continue
          seen.add(k); q.push([nx, ny, nz])
        }
      }
      // 包围盒内部、没被外部灌到的空气格 = 封死的空腔
      let 封闭空腔 = 0
      for (let y = bb.minY; y <= bb.maxY; y++) {
        for (let x = bb.minX; x <= bb.maxX; x++) {
          for (let z = bb.minZ; z <= bb.maxZ; z++) {
            const k = vkey(x, y, z)
            if (!voxels.has(k) && !seen.has(k)) 封闭空腔++
          }
        }
      }
      可进入 = 封闭空腔 === 0
    }

    const res = {
      id: buildId,
      count: set.size,
      size: [W, H, D],
      anchor: [bb.minX, bb.minY, bb.minZ],
    }
    if (want('接地')) res.接地 = bb.minY <= 0
    if (want('悬空')) res.悬空 = 悬空
    if (want('色数')) { res.色数 = matCount.size; res.材质 = [...matCount.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => [m, n]) }
    if (want('高宽比')) res.高宽比 = Number((H / Math.max(1, Math.min(W, D))).toFixed(2))
    if (want('露出面')) res.露出面 = 露出面
    if (对称X !== null) { res.对称X = 对称X; res.对称Z = 对称Z }
    if (轮廓) res.轮廓 = 轮廓
    if (可进入 !== null) res.可进入 = 可进入
    if (层净高 !== null) res.层净高 = 层净高
    return res
  }

  // 等比缩放一栋建筑（XYZ 三个方向按同一比例）。
  //
  // 【为什么用众数而不是平均】
  // 每一组 factor³ 个方块合成 1 个。取平均会混出调色板里没有的颜色，
  // 再被匹配到错误的材质上；取众数则保留组里占多数的那个材质，
  // 颜色不会漂移。
  //
  // 【为什么要先读再删再建】
  // 边读边删会让后续读到空值。所以先把整栋读进内存，
  // 删掉旧的，再按新尺寸重建。
  //
  // factor > 1 放大，factor < 1 缩小。缩放后保持在原来的锚点位置。
  function resizeBuilding(buildId, factor) {
    const src = readBuilding(buildId)
    if (!src) return { ok: false, error: 'no such building' }
    const f = Number(factor)
    if (!Number.isFinite(f) || f <= 0) return { ok: false, error: 'bad factor' }
    if (Math.abs(f - 1) < 1e-6) return { ok: true, unchanged: true, id: buildId, count: src.count }

    const [sw, sh, sd] = src.size
    const nw = Math.max(1, Math.round(sw * f))
    const nh = Math.max(1, Math.round(sh * f))
    const nd = Math.max(1, Math.round(sd * f))

    // 体积上限，和 fillSolid 一个思路，防止缩放出个巨物
    if (nw * nh * nd > 300000) return { ok: false, error: 'too_big', size: [nw, nh, nd] }

    // 【先查边界，再动手】
    // 锚点在最小角，缩小时整栋往锚点那边收，放大时往 +X/+Z 长。
    // 放大到一半被 inBounds 挡住的那些块就此消失 —— 老写法逐块 continue，
    // 结果就是「按了放大，楼却被削掉一角」，而返回里只看到一个变小了的 count。
    // 现在整栋一起查：有一块出界就整栋拒绝，返回 error 和越界量。
    const ax = src.anchor[0], ay = src.anchor[1], az = src.anchor[2]
    if (!inBounds(ax, ay, az)
      || !inBounds(ax + nw - 1, ay + nh - 1, az + nd - 1)) {
      return {
        ok: false,
        error: 'out of bounds',
        from: [sw, sh, sd],
        to: [nw, nh, nd],
        anchor: [ax, ay, az],
        hint: '缩放后最远角超出世界 ' + GRID_X + '×' + GRID_Y + '×' + GRID_Z + '，先用 voxel_move 挪进来',
      }
    }

    // 第一遍：把源方块按「目标格」分组，统计每组的材质众数
    //   目标格 (tx,ty,tz) 对应源格范围
    //   sx ∈ [tx/f, (tx+1)/f)
    // 反向做更快：遍历源格，算它该落进哪个目标格。
    const buckets = new Map()   // targetKey → Map(packed → count)
    for (const [lx, ly, lz, packed] of src.cells) {
      const tx = Math.min(nw - 1, Math.floor(lx * f))
      const ty = Math.min(nh - 1, Math.floor(ly * f))
      const tz = Math.min(nd - 1, Math.floor(lz * f))
      const tk = (tx * nh + ty) * nd + tz
      let m = buckets.get(tk)
      if (!m) { m = new Map(); buckets.set(tk, m) }
      m.set(packed, (m.get(packed) || 0) + 1)
    }

    // 第二遍：每组取众数，写进新网格
    const out = []
    for (const [tk, m] of buckets) {
      let bestPacked = 0
      let bestN = -1
      for (const [p, n] of m) {
        if (n > bestN) { bestN = n; bestPacked = p }
      }
      const tz = tk % nd
      const t2 = (tk - tz) / nd
      const ty = t2 % nh
      const tx = (t2 - ty) / nh
      out.push([tx, ty, tz, bestPacked])
    }

    // 删掉旧建筑（方块直接删，砖不回仓库——这是同一个物体的重建，不是拆解）
    const bid = buildId || 'resized'
    for (const k of Array.from(buildings.get(bid) || [])) {
      voxels.delete(k)
      voxelOwner.delete(k)
    }
    buildings.delete(bid)
    boundsCache.clear()

    // 建新的：锚点保持在原来的最小角
    let set = buildings.get(bid)
    if (!set) { set = new Set(); buildings.set(bid, set) }
    let n = 0
    for (const [tx, ty, tz, packed] of out) {
      const x = ax + tx, y = ay + ty, z = az + tz
      if (!inBounds(x, y, z)) continue
      const k = vkey(x, y, z)
      if (voxels.has(k)) continue
      voxels.set(k, packed)
      voxelOwner.set(k, bid)
      set.add(k)
      n++
    }
    // 整片世界重算一次：缩放前后位置差得远，逐块标脏会漏掉新位置那片。
    // 老写法只标了原地块的邻域，缩小 0.1× 之后新楼落在几百格之外，
    // 那片区域的桶从来没被标脏 —— 数据里有、屏幕上没有。
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
    invalidateBounds(bid)
    anyDirty = true

    // 【lossy 必须说出来】
    // 6.6/6.11 实测的「36 块缩成 8 块，再放大回 8 块」是几何必然 ——
    // 缩小时多块并成一块，原坐标已经没了，靠放大算不回来。
    // 引擎没有别的副本能还回去（真要想改尺寸就 demolish 重跑宏），
    // 所以这里只做一件事：把「丢了多少」写进返回，调用方一看就知道不可逆。

    return {
      ok: true,
      id: bid,
      count: n,
      from: [sw, sh, sd],
      to: [nw, nh, nd],
      factor: f,
      // 放大时块数不变（每块仍是 1 格），缩小会合并丢信息。
      // 真的丢了就说出来，别让调用方以为随时能放回去。
      lossy: n < src.count,
      reversible: false,
      hint: n < src.count
        ? '合并掉了 ' + (src.count - n) + ' 块原信息，放大不会还原。要大改尺寸：demolish + 重跑宏'
        : undefined,
    }
  }

  // 镜像一栋建筑：以自身包围盒的【边】为镜面，把已有形状翻到对面去。
  // axis = "x" | "z"，side = '+'（默认，往 +X/+Z 补）或 '-'。
  //
  // 语义是「建一半，补全」：建好左半，镜面立在右边缘，右边补出右半，宽变 2w。
  // 【必须绕边缘翻，不能绕中心翻】绕中心翻等于把已建部分翻进自己的包围盒里，
  // 实心矩形翻完就是原样，半栋楼翻完还是半栋 —— 永远补不出新东西。
  //
  // 必须走 relocateBuilding：自己删自己建会漏掉桶脏标、旋转锚点、MAX_VOXELS。
  function mirrorBuilding(buildId, axis, side) {
    const src = readBuilding(buildId)
    if (!src) return { ok: false, error: 'no such building' }
    const ax = String(axis || '').toLowerCase()
    if (ax !== 'x' && ax !== 'z') return { ok: false, error: 'axis must be x or z' }
    const bb = boundsOf(buildId)
    if (!bb) return { ok: false, error: 'no such building' }

    // 镜面位置：默认贴在 +X/+Z 边【外侧一格】，这样镜子那一列不会和自己重叠。
    //   side='-' 时贴在 -X/-Z 边外侧（往左/往后补）。
    // 翻转公式：new = 2*mirror - x，对整数 x 永远是整数。
    const toPlus = String(side || '+') !== '-'
    const mirrorX = toPlus ? (bb.maxX + 0.5) : (bb.minX - 0.5)
    const mirrorZ = toPlus ? (bb.maxZ + 0.5) : (bb.minZ - 0.5)

    // 预判：翻转后宽/深翻倍（约 2w），先查体积上限和边界，免得搬到一半被拦。
    const tw = ax === 'x' ? bb.w * 2 : bb.w
    const td = ax === 'z' ? bb.d * 2 : bb.d
    if (tw * bb.h * td > 600000) {
      return { ok: false, error: 'too_big', size: [tw, bb.h, td] }
    }
    // 目标范围必须整体落在世界里，否则整栋拒绝（半栋补出来更糟）
    const nx0 = ax === 'x' ? (toPlus ? bb.minX : bb.minX - bb.w + 1) : bb.minX
    const nx1 = ax === 'x' ? (toPlus ? bb.maxX + bb.w : bb.maxX) : bb.maxX
    const nz0 = ax === 'z' ? (toPlus ? bb.minZ : bb.minZ - bb.d + 1) : bb.minZ
    const nz1 = ax === 'z' ? (toPlus ? bb.maxZ + bb.d : bb.maxZ) : bb.maxZ
    if (nx0 < 0 || nx1 >= GRID_X || nz0 < 0 || nz1 >= GRID_Z) {
      return {
        ok: false,
        error: 'out of bounds',
        hint: '镜像后会占 [' + nx0 + '..' + nx1 + '] × [' + nz0 + '..' + nz1 + ']，'
          + '超出世界 ' + GRID_X + '×' + GRID_Z + '；先用 voxel_move 挪进来，或换 flipped 方向',
      }
    }

    // 【镜像 = 保留原形 + 在镜子对面补一份】
    // relocateBuilding 是「搬运」：把方块从旧坐标挪到新坐标，原来那格就空了。
    // 镜像需要的是「复制」：原形还在，对面多一份。
    //
    // 所以分两步走：
    //   ① 先把原形原样抄到对面（新增方块，不进 relocateBuilding）
    //   ② 不需要第 2 步 —— 原形本来就没动。
    //
    // 直接写 voxels/buildings，不走 relocateBuilding 的搬运语义。
    const set = buildings.get(buildId)
    if (!set) return { ok: false, error: 'no such building' }
    let added = 0
    let blocked = 0
    for (const c of src.cells) {
      const nx = ax === 'x' ? (2 * mirrorX - (bb.minX + c[0])) : (bb.minX + c[0])
      const nz = ax === 'z' ? (2 * mirrorZ - (bb.minZ + c[2])) : (bb.minZ + c[2])
      const y = bb.minY + c[1]
      const rx = Math.round(nx), rz = Math.round(nz)
      if (rx < 0 || rx >= GRID_X || rz < 0 || rz >= GRID_Z) { blocked++; continue }
      const nk = vkey(rx, y, rz)
      // 原形自己占着的格子跳过（重叠部分只算一次）
      if (voxels.has(nk)) continue
      if (voxels.size >= MAX_VOXELS) { blocked++; continue }
      voxels.set(nk, c[3])
      voxelOwner.set(nk, buildId)
      set.add(nk)
      markDirtyAt(rx, rz)
      added++
    }
    for (let i = 0; i < BUCKET_COUNT; i++) bucketDirty[i] = 1
    invalidateBounds(buildId)
    anyDirty = true

    // 翻转后建筑形状变了，旧的旋转锚点不再适用，重设成新的包围盒中心。
    const after = boundsOf(buildId)
    if (after) buildingAnchor.set(buildId, [after.cx, after.cz])

    return {
      ok: true,
      id: buildId,
      axis: ax,
      toward: toPlus ? '+' : '-',
      count: src.count + added,
      added,
      blocked,
      from: src.size,
      to: after ? [after.w, after.h, after.d] : src.size,
    }
  }

  function collectBuilding(buildId, name) {
    const set = buildings.get(buildId)
    if (!set || set.size === 0) return null

    // 包围盒 → 锚点
    const bb = boundsOf(buildId)
    if (!bb) return null
    const minX = bb.minX, maxX = bb.maxX
    const minY = bb.minY, maxY = bb.maxY
    const minZ = bb.minZ, maxZ = bb.maxZ

    // 转局部坐标
    const cells = []
    eachCell(set, (x, y, z, k) => {
      cells.push([x - minX, y - minY, z - minZ, voxels.get(k) | 0])
    })

    // 【去重：内容一样就复用已有图纸的名字，不再存第二份】
    //
    // 要解决的问题：固化时 snapshotBuilding 存了一份（用户起的名字），
    // 拆除时这里又存一份（名字是 整体-001）—— 仓库里同一样东西两份。
    //
    // 但【绝对不能因为撞哈希就连图纸都不存】。
    // 早先的写法是撞了就整个跳过，结果方块被删光、仓库里却没东西档案，
    // 用户看到的就是「保存固化之后图纸没进去」—— 比多一份严重得多。
    //
    // 现在的做法：撞了就不新增条目（避免两份），但方块照样回收，
    // 并明确告诉调用方「复用了哪张已有图纸」。
    const hash = cellHash(cells)
    let existingMatch = null
    for (const [existingName, existing] of blueprints) {
      const h = existing.hash || (existing.cells ? cellHash(existing.cells) : null)
      if (h === hash) { existingMatch = existingName; break }
    }
    if (existingMatch) {
      for (const k of set) {
        const [x, , z] = unkey(k)
        const mat = voxels.get(k)
        if (mat !== undefined) addStock(matOf(mat), 1)   // 打包值先解包
        voxels.delete(k)
        voxelOwner.delete(k)
        markDirtyAt(x, z)
      }
      // 变更流：这条路绕过 removeVoxel 直接删（为了不重复回收入库），所以补记一次
      noteRemove(buildId, cells.length)
      // 【这一句以前漏了】
      // buildings.delete 删的是 Map 条目，不是 Set 里的方块 ——
      // 但 set 是这张建筑名下的活对象，其他路径（如 demolishAll 的 looseOnly 分支、
      // 任何还握着 set 引用的地方）读到的还是「满的」。
      // 清空 + 失效缓存，两件事一起做，和其他删除路径保持一致。
      set.clear()
      buildings.delete(buildId)
      buildingRot.delete(buildId)
      buildingAnchor.delete(buildId)
      invalidateBounds(buildId)
      anyDirty = true
      return {
        name: existingMatch,
        count: cells.length,
        size: [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1],
        reused: true,
      }
    }

    const bp = {
      name: name || buildId,
      size: [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1],
      anchor: [minX, minY, minZ],
      cells,
      hash,
    }
    blueprints.set(bp.name, bp)
    saveBlueprintLib()

    // 原地清空：砖【进仓库】，图纸另外存
    // 【收纳不是销毁】砖要回到仓库，以后还能拿来建别的。
    // 漏掉 addStock 会让「图纸在、砖没了」，直觉上就是砖被吞了。
    for (const k of set) {
      const [x, y, z] = unkey(k)
      const mat = voxels.get(k)
      if (mat !== undefined) addStock(matOf(mat), 1)   // 打包值先解包
      voxels.delete(k)
      voxelOwner.delete(k)
      markDirtyAt(x, z)
    }
    // 变更流：同上，绕过 removeVoxel 的删除路径要手动补记
    noteRemove(buildId, cells.length)
    set.clear()
    buildings.delete(buildId)
    buildingRot.delete(buildId)
    buildingAnchor.delete(buildId)
    invalidateBounds(buildId)
    anyDirty = true

    return { name: bp.name, count: cells.length, size: bp.size }
  }

  // 把蓝图放进世界。不给坐标就放回它原来的锚点。
  // 这块地放不放得下：越界 或 已被占 就返回 false。
  // 抽出来是为了让 placeBlueprint 能"试一个位置"，而不只是"撞了就失败"。
  function canPlace(cells, ax, ay, az) {
    for (const c of cells) {
      const x = ax + c[0], y = ay + c[1], z = az + c[2]
      if (!inBounds(x, y, z)) return false
      if (voxels.has(vkey(x, y, z))) return false
    }
    return true
  }

  // 缩放：把图纸按整数倍放大。1 = 原样，2 = 每块变 2×2×2。
  // 【只放大不缩小】缩小会有损（多块合并成一块，丢失细节），
  // 放大是精确的：一块变八块，形状等比，材质不变。
  // 这样"一张图纸放出一排大小不同的楼"就有了（早期只能原样放）。
  function scaleCells(cells, factor) {
    const f = Math.max(1, Math.trunc(factor || 1))
    if (f === 1) return cells
    const out = []
    for (const c of cells) {
      const bx = c[0] * f, by = c[1] * f, bz = c[2] * f
      for (let a = 0; a < f; a++)
        for (let b = 0; b < f; b++)
          for (let d = 0; d < f; d++) out.push([bx + a, by + b, bz + d, c[3]])
    }
    return out
  }

  function placeBlueprint(name, atX, atY, atZ, buildId, 缩放) {
    ensureBlueprintsLoaded()
    const bp = blueprints.get(name)
    if (!bp) return null
    const f = Math.max(1, Math.min(8, Math.trunc(缩放 || 1)))
    const src = f > 1 ? scaleCells(bp.cells, f) : bp.cells
    let ax = Number.isInteger(atX) ? atX : bp.anchor[0]
    const ay = Number.isInteger(atY) ? atY : bp.anchor[1]
    let az = Number.isInteger(atZ) ? atZ : bp.anchor[2]
    const bid = buildId || ('bp:' + name + ':' + Date.now())

    // 【原位放不下就往后挪】
    // 以前原位被占就直接 return null，等于"放不回"。
    // 现在按图纸厚度一格一格往后挪，Z 到头就放弃。
    // 不往 X 方向找 —— 保持逻辑简单，AI 最后会帮忙排布。
    if (!Number.isInteger(atX) && !Number.isInteger(atZ)) {
      const step = Math.max(1, (bp.size[2] * f) + 1)
      let guard = 0
      while (!canPlace(src, ax, ay, az) && guard++ < GRID_Z) az += step
    }
    if (!canPlace(src, ax, ay, az)) return null
    if (voxels.size + src.length > MAX_VOXELS) return null

    let n = 0
    for (const c of src) {
      if (setVoxel(ax + c[0], ay + c[1], az + c[2], c[3], bid)) n++
    }
    return { name: bp.name, count: n, at: [ax, ay, az], 缩放: f, size: [bp.size[0] * f, bp.size[1] * f, bp.size[2] * f] }
  }

  function listBlueprints() {
    ensureBlueprintsLoaded()
    const out = []
    for (const [name, bp] of blueprints) {
      out.push({ name, count: bp.cells.length, size: bp.size })
    }
    return out
  }

  // ============================================================
  //  放置求解：给一张图纸，CPU 自己找地方放下
  // ============================================================
  // 【为什么要做】以前得先猜坐标 → build → 撞了 → 换个坐标重来，每次失败一次往返。
  // 而「这块地放不放得下」是引擎内部一个 canPlace 循环就能答的。
  //
  // 输入：图纸名 或 尺寸；可选期望位置、间距。
  // 输出：{ ok, at } —— 放得下就直接放下并返回坐标；放不下给原因。
  //
  // 搜索顺序：先试期望位置 → 再按 8 格步长向外找。
  // 不追求"最优"，追求"一个能用的"。AI 要的是不撞，不是最美。
  function solvePlacement(opts) {
    const o = opts || {}
    let cells = null
    let w = 0, h = 0, d = 0
    if (o.名字 || o.name) {
      ensureBlueprintsLoaded()
      const bp = blueprints.get(o.名字 || o.name)
      if (!bp) return { ok: false, error: '没有这张图纸：' + (o.名字 || o.name) }
      cells = bp.cells
      w = bp.size[0]; h = bp.size[1]; d = bp.size[2]
    } else {
      w = Math.max(1, Math.trunc(o.宽 || o.w || 20))
      h = Math.max(1, Math.trunc(o.高 || o.h || 10))
      d = Math.max(1, Math.trunc(o.深 || o.d || w))
    }
    const gap = Math.max(0, Math.trunc(o.间距 === undefined ? 4 : o.间距))

    // 【空间有空 ≠ 放得下】
    // 世界还有大片空地，但 voxels 已经到 MAX_VOXELS 了 —— 这时候再找位置是白找。
    // 实测：铺到 500000 块满员后，solvePlacement 仍返回 ok:true。
    if (cells && voxels.size + cells.length > MAX_VOXELS) {
      return { ok: false, error: '方块数要超上限（' + voxels.size + ' + ' + cells.length + ' > ' + MAX_VOXELS + '）' }
    }
    // 只给尺寸时按包围盒估一个下界（实心上限）；逼近满载就直接拦，别让人白跑一趟
    if (!cells && voxels.size + Math.min(w * h * d, w * d * 4) > MAX_VOXELS * 0.98) {
      return { ok: false, error: '方块逼近上限（' + voxels.size + ' / ' + MAX_VOXELS + '），再放可能建不满' }
    }

    // 判定某个角落能不能放。给尺寸时按包围盒查（宽松），给图纸时逐格查（精确）。
    const fits = (ax, ay, az) => {
      if (cells) return canPlace(cells, ax, ay, az)
      if (ax < 0 || az < 0 || ay < 0) return false
      if (ax + w > GRID_X || az + d > GRID_Z || ay + h > GRID_Y) return false
      for (let x = ax; x < ax + w; x++)
        for (let z = az; z < az + d; z++)
          if (voxels.has(vkey(x, ay, z))) return false
      return true
    }

    // 1) 期望位置，以及它周围 gap 内有没有别人
    const near = (ax, az) => {
      for (let x = Math.max(0, ax - gap); x < Math.min(GRID_X, ax + w + gap); x++)
        for (let z = Math.max(0, az - gap); z < Math.min(GRID_Z, az + d + gap); z++)
          if (voxels.has(vkey(x, 0, z))) return true
      return false
    }

    if (Number.isInteger(o.在X) || Number.isInteger(o.在Z)) {
      const ax = Number.isInteger(o.在X) ? o.在X : 0
      const az = Number.isInteger(o.在Z) ? o.在Z : 0
      if (fits(ax, 0, az) && !near(ax, az)) return { ok: true, at: [ax, 0, az], 命中: '指定位置' }
    }

    // 2) 从世界左前角按 8 格步长扫，跳过密集区
    const STEP = 8
    for (let az = 0; az + d <= GRID_Z; az += STEP) {
      for (let ax = 0; ax + w <= GRID_X; ax += STEP) {
        if (!fits(ax, 0, az)) continue
        if (near(ax, az)) continue
        if (cells) {
          // 图纸：真的放下
          const bid = o.buildId || ('放置:' + Date.now())
          let n = 0
          for (const c of cells) {
            if (setVoxel(ax + c[0], 0 + c[1], az + c[2], c[3], bid)) n++
          }
          return { ok: true, at: [ax, 0, az], 放下: n, id: bid }
        }
        return { ok: true, at: [ax, 0, az] }
      }
    }
    return { ok: false, error: '找不到能放下 ' + w + '×' + d + ' 的空地（间距 ' + gap + '）' }
  }
  function removeBlueprint(name) {
    ensureBlueprintsLoaded()
    const ok = blueprints.delete(name)
    if (ok) saveBlueprintLib()
    return ok
  }

  // 拆掉一整栋建筑。砖【全部回收到仓库】。
  // 必须走 removeVoxel，不能直接 voxels.delete ——
  // 直接删的话砖就凭空没了，而玩家的直觉是「拆下来的砖应该进仓库」。
  // 拆掉一整栋建筑。砖进仓库，【图纸也存下来】。
  //
  // 拆之前先打包图纸。全拆和单栋拆走同一条路，行为一致。
  // 只删方块不存图纸的话，「拆一栋」等于彻底没了，和「全拆」的做法对不上。
  function demolishBuilding(buildId) {
    const set = buildings.get(buildId)
    // 【拆不到东西必须说清楚为什么】
    // 以前返回 { count: 0, saved: null }，调用方分不清是「id 写错」「建筑不存在」
    // 还是「已经拆过了」—— 只能再 query 猜。现在直接带上 ok:false 和原因。
    if (!set || !set.size) {
      const known = [...buildings.keys()]
      return {
        ok: false,
        count: 0,
        saved: null,
        error: '没有这栋建筑：' + String(buildId),
        hints: known.length ? known.slice(0, 12) : [],
      }
    }

    // 1. 先存图纸（此时方块还在，collectBuilding 能读到完整数据）
    let name = buildId
    let k = 2
    while (blueprints.has(name)) { name = buildId + '-' + k; k++ }
    const saved = collectBuilding(buildId, name)

    return {
      count: saved ? saved.count : 0,
      saved: saved ? saved.name : null,
    }
  }

  // ============================================================
  //  十一、对外句柄
  // ============================================================
  window.__voxelPass = {
    init,
    draw,
    bindCanvas,
    setGrid,
    // 流光强度：0~100，0 = 关闭。默认 50。
    setFlow: (v) => {
      const n = Number(v)
      flowStrength = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) / 100 : 0.5
      return Math.round(flowStrength * 100)
    },
    getFlow: () => Math.round(flowStrength * 100),
    eye,
    target,
    setVisible,
    // 两个子开关：底座（大陆）和建筑
    setPart,
    getParts,
    dispose,
    // 方块接口
    setVoxel,
    removeVoxel,
    clearVoxels,
    stats: voxelStats,
    // 材质表（索引 + 名字 + CSS 色，物品栏要用）
    materials: () => MATERIALS.map((m) => ({ id: m.id, name: m.name, css: m.css })),
    // 诊断：查一格的打包值。返回 { packed, mat, glow }，没方块返回 null。
    // 用来分辨「发光没生效」是存储没存进去，还是渲染没画出来。
    voxelAt: (x, y, z) => {
      const k = vkey(x | 0, y | 0, z | 0)
      if (!voxels.has(k)) return null
      const packed = voxels.get(k)
      return { packed, mat: packed & 63, glow: (packed >> 6) & 7 }
    },
    // 拾取：屏幕像素 → 地面格子。没有 viewProj 时返回 null。
    pick: (sx, sy) => pickGroundGrid(sx, sy, lastVpInv, lastW, lastH),
    // 点一下就在那块地砖上放一块（高度取该处已有的最高块 +1，堆起来用）
    // 点一下就在那块地砖上放一块（同位置往上叠）
    //
    // 【放置不消耗仓库】—— 这是设计决定，不是漏了。
    //   · 这是建造沙盒，不是生存游戏。限制「砖不够不能建」只会让人烦。
    //   · 仓库的作用是「拆下来的东西不消失，你能看见它去哪了」，
    //     不是「限制你能建多少」。
    //   · 如果以后要做资源平衡（补丁 13/14 那套梦力铸砖），
    //     在 setVoxel 前面插一句扣库存就行，接口已经留好（stockOf / addStock）。
    // glow：可选发光档 0..7。界面点方块时不传（=0），图片打印会传。
    placeAt: (sx, sy, mat, buildId, glow) => {
      const g = pickGroundGrid(sx, sy, lastVpInv, lastW, lastH)
      if (!g) return null
      // 【施工高度】
      // 放置位置按列的落点判断，不按柱高累加，否则会出现：
      // 只能从地面往上一层层堆，永远做不出架空的东西 ——
      // 想盖个凉亭的屋顶，屋顶下面每一列都得先被柱子填满，等于盖成型心柱。
      // 现在改成：放置发生在【当前施工高度】这一层。buildY = -1 表示自动（旧行为）。
      let ny
      if (buildY >= 0) {
        ny = buildY
      } else {
        let top = -1
        for (let y = 0; y < GRID_Y; y++) {
          if (voxels.has(vkey(g.x, y, g.z))) top = y
        }
        ny = top + 1
      }
      if (ny < 0 || ny >= GRID_Y) return null
      if (!setVoxel(g.x, ny, g.z, mat | 0, buildId || 'user', glow)) return null
      return { x: g.x, y: ny, z: g.z }
    },
    // 施工高度：-1 = 自动（落在这一列顶上）；0..31 = 固定层
    setBuildY: (y) => {
      const v = Number(y)
      buildY = Number.isFinite(v) && v >= 0 ? Math.min(GRID_Y - 1, Math.floor(v)) : -1
      return buildY
    },
    getBuildY: () => buildY,
    // ---- 撤销 ----
    // 一次「操作」= 一次拖动 / 一次框选 / 一次点击。
    // 引擎侧不知道用户什么时候松手，所以由客户端调 beginOp / endOp 包起来。
    undoBegin: beginOp,
    undoEnd: endOp,
    undo,
    canUndo,
    undoDepth,
    clearUndo,
    // 收纳 / 资产
    mergeBuildings,
    // 读一栋建筑的方块 + 等比缩放它（三轴同比例，用众数保留材质）
    readBuilding,
    // 自检：几何在引擎内部算完，只回结论（不含任何坐标）
    analyzeBuilding,
    // 变更流：自上次拉取以来变了什么（没有变化时返回 null）
    takeDelta,
    noteWarn,
    // 找空地：只回几个坐标，不回建筑列表
    findSites,
    // 放置求解：给图纸/尺寸，CPU 自己找地方放下，不用先猜坐标再撞
    solvePlacement,
    // 相似度：造之前先问「库里是不是已经有一个几乎一样的」
    similarTo,
    // 街区生成：一次调用铺一片，高度参差由坐标哈希决定（可复现）
    buildBlock,
    // 街区语汇：街宽/退线/地块/废墟 —— 用规划概念说话
    buildDistrict,
    // 成本账本：哪种做法最划算，按「每 token 出多少块」排序
    costLedger,
    // 撞墙时该往哪升级：不是「你剩多少块」，是「这条路走到头了，换条路」
    advise,
    resizeBuilding,
    mirrorBuilding,
    collectBuilding,
    placeBlueprint,
    listBlueprints,
    removeBlueprint,
    demolishBuilding,
    // 一键拆除：整片世界拆干净，砖进仓库，每栋建筑先存一份图纸
    demolishAll,
    // 立方体填充：一片地面上立起 height 层。
    // 这是「一根柱子」或者「一面墙」的正确做法 —— 平面框选只能铺一层，
    // 而柱子和墙是要有高度的。
    // 起算高度：buildY >= 0 就用它，否则从地面 y=0 起。
    fillSolid: (sx1, sy1, sx2, sy2, height, mat, buildId) => {
      const a = pickGroundGrid(sx1, sy1, lastVpInv, lastW, lastH)
      const b = pickGroundGrid(sx2, sy2, lastVpInv, lastW, lastH)
      if (!a || !b) return null
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x)
      const z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z)
      const w = x1 - x0 + 1, d = z1 - z0 + 1
      const h = Math.max(1, Math.min(GRID_Y, height | 0))
      // 体积上限：和面积同一个思路，防止拖出整个世界
      if (w * d * h > 8192) return { error: 'too_big', w, d, h }
      const y0 = buildY >= 0 ? buildY : 0
      let n = 0
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          for (let k = 0; k < h; k++) {
            const y = y0 + k
            if (y < 0 || y >= GRID_Y) continue
            if (setVoxel(x, y, z, mat | 0, buildId || 'user')) n++
          }
        }
      }
      return { count: n, w, d, h, y0 }
    },
    // 区域填充：屏幕上的两个点框出一片地面，一次填满 ----
    // 这是「搭房子」真正需要的东西：一整片 9x9 屋顶靠点 81 下不现实。
    // 两点都在底板平面上取格坐标，然后取它们的包围矩形。
    fillRect: (sx1, sy1, sx2, sy2, mat, buildId) => {
      const a = pickGroundGrid(sx1, sy1, lastVpInv, lastW, lastH)
      const b = pickGroundGrid(sx2, sy2, lastVpInv, lastW, lastH)
      if (!a || !b) return null
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x)
      const z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z)
      const w = x1 - x0 + 1, d = z1 - z0 + 1
      // 面积上限：防止一次拖出整个世界把帧率打死
      if (w * d > 4096) return { error: 'too_big', w, d }
      let n = 0
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          // 高度：自动模式就落在这列顶上，固定模式就放指定层
          let ny = buildY
          if (ny < 0) {
            let top = -1
            for (let y = 0; y < GRID_Y; y++) if (voxels.has(vkey(x, y, z))) top = y
            ny = top + 1
          }
          if (ny < 0 || ny >= GRID_Y) continue
          if (setVoxel(x, ny, z, mat | 0, buildId || 'user')) n++
        }
      }
      return { count: n, x0, x1, z0, z1, w, d, y: buildY }
    },
    // 区域删除：同一片矩形，把每列最上面那块挖掉
    clearRect: (sx1, sy1, sx2, sy2) => {
      const a = pickGroundGrid(sx1, sy1, lastVpInv, lastW, lastH)
      const b = pickGroundGrid(sx2, sy2, lastVpInv, lastW, lastH)
      if (!a || !b) return null
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x)
      const z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z)
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) return { error: 'too_big' }
      let n = 0
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          for (let y = GRID_Y - 1; y >= 0; y--) {
            if (voxels.has(vkey(x, y, z))) {
              if (removeVoxel(x, y, z)) n++
              break
            }
          }
        }
      }
      return { count: n }
    },
    // 点一下就地删掉那一列最上面的块
    removeAt: (sx, sy) => {
      const g = pickGroundGrid(sx, sy, lastVpInv, lastW, lastH)
      if (!g) return null
      let top = -1
      for (let y = 0; y < GRID_Y; y++) {
        if (voxels.has(vkey(g.x, y, g.z))) top = y
      }
      if (top < 0) return null
      if (!removeVoxel(g.x, top, g.z)) return null
      return { x: g.x, y: top, z: g.z }
    },
    // 基础宏（引擎原语：直接给坐标的底层函数）
    // 叫 primitives 而不是 macros：这类是底层原语，
    // 宏仓库里存的是「用原语写成的指令文本」，两者不能共用一个键名。
    // 对象字面量里同名键会被后者覆盖，而且不报错。
    primitives: {
      box: macroBox,
      hollow: macroHollow,
      line: macroLine,
      stairs: macroStairs,
      sphere: macroSphere,
    },
    // 默认场景与存档
    buildPavilion,
    buildBoat,
    // 场景计划：把内置场景算成坐标列表，进 AI 队列逐帧生长
    // （buildPavilion 是瞬间摆完的；scenePlan 才有生长动画）
    scenePlan,
    // ---- 建筑旋转 ----
    // 只转建筑，不转世界。90° 一档，绕建筑包围盒中心的竖轴。
    setBuildingRot,
    getBuildingRot,
    // ---- 建筑移动 ----
    // 平移一栋建筑，dx/dz 是格数（1 格 = 0.5 米）。
    // 只动这一栋，其他建筑和世界都不受影响。
    setBuildingOffset,
    canMoveBuilding,
    // 所有建筑的旋转状态（UI 用）
    listBuildingRots: () => {
      const out = []
      for (const bid of buildings.keys()) {
        out.push({ id: bid, rotY: getBuildingRot(bid), blocks: (buildings.get(bid) || new Set()).size })
      }
      return out
    },
    // 屏幕点 → 命中哪栋建筑（拖拽旋转要用）
    pickBuilding,
    // 调试用：导出某栋建筑的所有方块坐标。
    // 旋转是不是真的改了坐标，只有把坐标打出来才能确认 ——
    // 光看总块数没变是不够的（丢一块补一块也是不变）。
    dumpBuilding: (buildId) => {
      const set = buildings.get(buildId)
      if (!set) return null
      const out = []
      for (const k of set) {
        const [x, y, z] = unkey(k)
        out.push([x, y, z, voxels.get(k)])
      }
      out.sort((a, b) => (a[1] - b[1]) || (a[0] - b[0]) || (a[2] - b[2]))
      return out
    },
    // AI 模式：文本指令 → 分帧生成
    submitAI,
    // 快照：只存档不拆。去重/版本/命名/清理全在这里，AI 不用管
    snapshotBuilding,
    pruneBlueprints,
    // 最近一次「建完自动存档」的结果，供 UI / 工具回执读取
    lastSnapshots: () => lastSnapshots,
    parseCommands,
    aiStatus,
    resetAI,
    // ---- 三个仓库 ----
    // 1. 砖头仓库：按材质计数
    warehouse: warehouseSnapshot,
    stockOf,
    // 2. 图纸仓库：拆下来的建筑（相对坐标）
    blueprints: () => listBlueprints(),
    // 3. 宏仓库：带参数的封装（不是固定文本）
    macros: {
      save: saveMacro,
      // list() 只给目录（名字+说明+参数名），list(true) 才带模板
      list: listMacros,
      // 单个封装的完整信息 —— 要用哪个再查哪个，省 token
      detail: macroDetail,
      remove: removeMacro,
      run: runMacro,
      load: loadMacroLib,
      // 展开预览：给定参数，看看会生成什么指令文本（不执行）
      expand: (name, overrides) => {
        const m = macros.get(name)
        if (!m) return null
        const params = { ...(m.params || {}), ...(overrides || {}) }
        return { text: expandTemplate(m.template, params), params }
      },
    },
    // 一键查看仓库。
    //
    // 【默认不带砖头库存，也不带宏目录】
    // 两个都是「查世界」时不需要的东西：
    //   · 砖库存：32 种材质，二十多种是 0，而且从不限制建造（实测 725 token）
    //   · 宏目录：398 token，有专门的 voxel_catalog 负责，不该在这里再来一遍
    // 以前一次 voxel_query 要 1335 token，其中 1123 都是这两块。
    // 现在默认只给蓝图；砖和宏各自找专用参数/工具。
    allWarehouses: (opts) => ({
      bricks: opts && opts.withBricks ? warehouseSnapshot() : [],
      blueprints: listBlueprints(),
      macros: opts && opts.withMacros ? listMacros() : [],
    }),
    // 每帧预算（块）。UI 上可以调，用来让生长动画更快/更慢
    setAiRate: (n) => {
      const v = Number(n)
      if (Number.isFinite(v) && v > 0) PER_FRAME = Math.min(2000, Math.floor(v))
      return PER_FRAME
    },
    getAiRate: () => PER_FRAME,
    saveWorld,
    loadWorld,
    clearSave,
    // 重置世界：清空 + 重新搭样板 + 清存档
    resetWorld: () => {
      clearSave()
      // resetWorld 是「我要重新来一遍」的明确意图 —— 清掉「用户拆光」标记，
      // 让样板场景可以再回来。
      emptiedByUser = false
      const n = buildPavilion()
      saveWorld()
      return n
    },
    world: () => ({
      size: SIZE, height: HEIGHT, cell: CELL,
      bricks: (SIZE / CELL) * (SIZE / CELL),
      // eye 是实时算的（随滚轮变），所以要调用，不能直接给常量
      camEye: eye(), camTarget: CAM_TARGET,
      camDist, camDistMin: CAM_DIST_MIN, camDistMax: CAM_DIST_MAX,
      gridX: GRID_X, gridY: GRID_Y, gridZ: GRID_Z,
      bucketCount: BUCKET_COUNT, bucketCap: BUCKET_CAP,
      maxVoxels: MAX_VOXELS,
    }),
    get ready() { return ready },
    get visible() { return visible },
  }
})()
