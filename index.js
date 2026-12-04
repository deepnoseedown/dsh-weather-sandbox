/**
 * dsh-weather-sandbox — host half.
 *
 * The merge of two plugins that each owned exactly one stage of the window:
 * Open Sea Skin (the WebGL ocean, glass fill, daylight clock) and
 * dsh-theme-shelter (rain, snow and lightning above the interface). This half
 * serves the browser the two renderer assets; every pixel, setting
 * and cached value lives in the Client module.
 *
 * Three exact routes, no path parsing. A previous version registered one
 * `prefix` route and derived the file from `req.url`; whatever the server
 * actually handed that handler made every resource but the specially-cased
 * script answer 400. Exact routes leave the matching to the server, so there
 * is nothing left to get wrong: the path is hard-coded on both sides.
 */
import { execFile } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import {
  decodePng,
  decodeJpeg,
  sampleToGrid,
  detectBackground,
  backgroundMask,
  splitLayers,
} from './voxel/image.js'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'dsh-weather-sandbox'

// ============================================================
//  技能自带安装
// ============================================================
// 【为什么需要这一步】
// DSH 的技能扫描器（@deepseek-ai/dsh-skill-filesystem）只扫三个根：
//   项目根 / 自定义目录 / 用户配置目录
// 它 **不扫描插件包内部**。所以把 SKILL.md 放进插件包里，
// 新用户装完插件也读不到 —— AI 会以为「详见 SKILL」是骗人的。
//
// 做法：插件启动时自己把技能写到用户能扫描到的位置。
//   用户级：C:\Users\<用户>\.dsh\skills\genesis-voxel\SKILL.md
//   这样不管用户的工作区叫什么，都能看见。
//
// 只在文件不存在时写，不覆盖用户手改过的版本。
const SKILL_NAME = 'genesis-voxel'

// 随插件打包的技能
//   genesis-voxel  方块世界操作手册（工具怎么用）
//   arch-axioms    建筑公理（建筑怎么推导）
//   bomber-ai      玩游戏：策略怎么写、动作格式、现有资产在哪
// 前两个教方块世界「怎么动手」和「怎么想」，
// 第三个是游戏模块的入口 —— 没有它，游戏目录里的资产摸不着。
const SKILLS = [
  {
    dir: 'genesis-voxel',
    // 【name 必须显式给，不能从文件名推】
    // 之前用 sourceFile 去推导，MANUAL.md 会变成
    // "skill-voxel-world" —— 和目录名 genesis-voxel 对不上，
    // 技能列表里就显示成一个谁都不认识的名字。
    name: 'genesis-voxel',
    file: 'voxel/MANUAL.md',
    // 写进工作区时用的文件名和标题（中文，用户一眼能看懂）
    manualName: '创世大陆-操作手册.md',
    manualTitle: '创世大陆 · 操作手册',
    description: '创世大陆——AI 原生方块世界的操作手册。当用户提到创世大陆、方块世界、建建筑、盖房子、凉亭、船舫、拆除、图纸、宏仓库、大肥鱼做梦，或你要调用 voxel_build / voxel_scene / voxel_demolish / voxel_query / voxel_rate / voxel_place / voxel_reset / voxel_merge / voxel_resize / voxel_mirror / voxel_read_building / voxel_move / voxel_rotate / voxel_image / voxel_layered 时读这一份。',
  },
  {
    dir: 'arch-axioms',
    name: 'arch-axioms',
    file: 'voxel/AXIOMS.md',
    manualName: '建筑公理.md',
    manualTitle: '建筑公理',
    description: '建筑公理——用 16 条规则推导任意建筑，而不是记住具体建筑。当用户要建房子、塔、桥、城、宫殿、穹顶、街区，或你想不出某栋楼该怎么拆成方块时读这一份。读完你能把"一座哥特教堂"这种需求自己拆成可施工的步骤。',
  },
  {
    // 游戏模块的总入口。
    // 【为什么这条必须装成 skill】
    // static/games/ 下面有 5 份文档 + 38 个脚本，但 AI 进了会话看不见它们 ——
    // 没有入口文件，每一局都是从头摸。装成 skill 之后，AI 一看到游戏相关的话
    // 就能加载这份，直接知道：策略怎么写、动作格式是什么、哪个脚本最强、
    // 卡住了先查哪份文档。
    dir: 'bomber-ai',
    name: 'bomber-ai',
    file: 'static/games/SKILL.md',
    description: '沙盒炸弹人——AI 不看画面玩原版 Phaser 炸弹人。当用户提到「玩炸弹人」「游戏 bot」「让 AI 玩游戏」「炸弹人策略」「runBot」，或你要读写这个目录下的策略脚本时读这一份。',
  },
  {
    // 鱼的人设。它不同步进技能目录 —— 鱼在跟人聊天时才需要这份文件，
    // 一个没附身过鱼的会话不需要在技能列表里看到它。
    // 所以 workspaceOnly：只写工作区，不装 skill。
    dir: 'fish',
    name: 'fish',
    file: 'voxel/FISH.md',
    manualName: '鱼的一天.md',
    manualTitle: '鱼的一天',
    workspaceOnly: true,
    description: '大肥鱼的人设与说话方式。开启灵智时随消息一起交给新会话。',
  },
]

// 读插件目录里的 markdown 源，剥掉 frontmatter 和开头的一级标题。
// 写进工作区时用 —— 那边不是技能文件，不需要 frontmatter；
// 标题由调用方自己粘（文件名和标题分开控制）。
function bodyOf(sourceFile) {
  let text
  try {
    text = readFileSync(resolve(ROOT, sourceFile), 'utf8')
  } catch (error) {
    return null
  }
  if (text.startsWith('---')) {
    const end = text.indexOf('---', 3)
    if (end > 0) text = text.slice(end + 3)
  }
  text = text.replace(/^\s+/, '')
  // 剥掉开头第一个一级标题（调用方会自己粘一个）
  text = text.replace(/^#\s+[^\n]*\n+/, '')
  return text
}

// 把插件目录里那份 markdown 包装成带 frontmatter 的 SKILL.md。
// 【惰性读取】不能在模块顶层就读 —— ROOT 在下面才定义，
// 顶层读会撞上 TDZ（Cannot access 'ROOT' before initialization），
// 整个插件起不来。
function skillMarkdown(sourceFile, name, description) {
  const body = readFileSync(resolve(ROOT, sourceFile), 'utf8')
  // 如果源文件本身已经有 frontmatter 就原样用
  if (body.startsWith('---')) return body
  return '---\n'
    + 'name: ' + name + '\n'
    + 'description: ' + description + '\n'
    + '---\n\n'
    + body
}

function installSkill() {
  const results = []
  for (const skill of SKILLS) {
    // 只写工作区的那几条（鱼的人设）不进技能目录
    if (skill.workspaceOnly) continue
    try {
      // 用户级 skills 目录：DSH 的扫描根之一
      const userSkills = join(homedir(), '.dsh', 'skills')
      const dir = join(userSkills, skill.dir)
      const file = join(dir, 'SKILL.md')
      if (existsSync(file)) { results.push({ ok: true, skipped: true, path: file }); continue }
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, skillMarkdown(skill.file, skill.name, skill.description), 'utf8')
      results.push({ ok: true, installed: true, path: file })
    } catch (error) {
      results.push({ ok: false, dir: skill.dir, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}


const ROOT = resolve(fileURLToPath(new URL('./', import.meta.url)))
const STATIC = resolve(ROOT, 'static')
const PET = resolve(ROOT, 'assets', 'pet')
const GAMES = resolve(ROOT, 'static', 'games')

/**
 * 小游戏目录：扫目录，但只认这个形状的文件名。
 *
 * 为什么破例用「扫目录」而不是像 PET_ROUTES 那样两边点名：
 * 游戏是要一个个加进来的（将来多半是拿开源的小游戏改），每加一个都要
 * 在服务端和客户端各写一行，加到第五个就会开始漏。这里让文件名自己声明身份。
 *
 * 代价与防线：扫目录意味着「目录里出现什么就加载什么」，
 * 所以文件名必须过这个正则 —— 小写字母/数字/横线，且必须以 .js 结尾。
 * 它挡住了 `../`、大小写、空格和各种混淆，剩下的风险等同于
 * 「有人往插件安装目录里写文件」，而那已经等于改了插件本身。
 */
const GAME_FILE = /^[a-z0-9][a-z0-9-]*\.js$/

function listGameIds() {
  try {
    return readdirSync(GAMES)
      .filter((name) => GAME_FILE.test(name))
      .map((name) => name.slice(0, -3))
      .sort()
  } catch (error) {
    return []   // 目录不存在 = 没有游戏，不算错误
  }
}

/**
 * The services this half exposes to the browser: the ORIGINAL Open Sea Skin
 * engine, with exactly one line adapted so it reads the host's settings
 * instead of its own URL. Everything else — every shader, every wave table,
 * the render loop — is the shipped file unchanged. A hand-written rewrite
 * drifted from those shader sources once already; this one cannot, because
 * `ocean-engine.js` is generated from the original by a single replacement.
 */
const ROUTES = Object.freeze([
  { path: '/dsh-weather-sandbox/ocean-engine.js', type: 'text/javascript; charset=utf-8', file: resolve(STATIC, 'ocean-engine.js') },
  // 方块大陆线条骨架。独立脚本，必须先于 ocean-engine.js 执行 ——
  // 它自己把 window.__voxelPass 挂上，引擎在主链路里取这个句柄（取不到就整层跳过）。
  // 所以新增一个静态资源 = 这里加一行 + 客户端 startVoxelModule() 里加一次请求，
  // 和 PET_ROUTES 同一个规矩：两边都要点名，不靠目录遍历。
  { path: '/dsh-weather-sandbox/voxel-terrain.js', type: 'text/javascript; charset=utf-8', file: resolve(STATIC, 'voxel-terrain.js') },
])

/**
 * The pet assets. These are a FIXED whitelist, not a directory walk:
 * a `prefix` route that derives a path from `req.url` is exactly the bug this
 * file was rewritten to escape (see the header). Every asset the browser may
 * ask for is named here once, on both sides. Adding a clip means adding a line
 * here and a line in the client's CLIP map — deliberate, not forgetful.
 *
 * Clips keep their Chinese file names because renaming them would silently
 * break the client's CLIP map, which is keyed by the same names.
 */
const CLIP_NAMES = Object.freeze([
  '待机呼吸休闲', '东张西望', '哈欠连天', '超大伸懒腰',
  '原地小憩沉眠', '睡觉-开始', '睡觉-循环', '睡觉-起来',
  '漂浮踏步', '螃蟹走路', '左转奔跑',
  '开心小跑', '侧身急躁跑', '被吓一跳',
  '点击回应-开心跃动', '点击回应-害羞惊讶', '深度思考碎碎念',
  // 壁纸模式下点鱼会随机播这五个之一
  '点击回应-挠痒咯咯笑', '点击回应-元气挥手', '点击回应-傲娇生气',
  '用鲸鱼尾巴拍打地面', '蓝鲸现世', '鲸鱼吐泡泡特效',
  '吃饭·碗饭', '吃饭团', '期待开饭',
  // 起居
  '晨间刷牙', '照镜子', '悠闲哼歌', '打瞌睡被惊醒', '原地重力下蹲压缩',
  // 娱乐
  '撸猫', '原地专心玩魔方', '下五子棋', '三球抛接', '扑克魔术', '荡秋千',
  // 季节
  '被落叶淹没', '堆雪人', '摇扇纳凉', '玩水枪',
  // 才艺
  '吹笛子', '小提琴演奏', '轻快摇摆舞', '可爱宅舞', '优雅女仆舞',
  // 吃
  '吃早餐', '吃午餐', '吃晚餐', '吃西瓜', '大口吃零食', '偷吃零食被抓住',
  // 杂
  '蝴蝶蜜蜂环绕头顶开花',
  // 从「点击回应-傲娇生气」1.9~2.9 秒截出来的转身背影，单独成片
  '背对看风景',
])

const PET_ROUTES = Object.freeze([
  ...CLIP_NAMES.map((name) => ({
    path: '/dsh-weather-sandbox/pet/clip/' + encodeURIComponent(name) + '.webm',
    type: 'video/webm',
    file: resolve(PET, 'clips', name + '.webm'),
  })),
  { path: '/dsh-weather-sandbox/pet/front.png', type: 'image/png', file: resolve(PET, 'front.png') },
  { path: '/dsh-weather-sandbox/pet/side.png', type: 'image/png', file: resolve(PET, 'side.png') },
  { path: '/dsh-weather-sandbox/pet/back.png', type: 'image/png', file: resolve(PET, 'back.png') },
])

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 */
function finish(res, status) {
  res.writeHead(status, { 'cache-control': 'no-cache' })
  res.end()
}

/**
 * Answer one exact resource request.
 * @param {{ type: string, file?: string, script?: () => string }} route
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
function handler(route) {
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    let body
    try {
      body = route.script ? Buffer.from(route.script(), 'utf8') : readFileSync(route.file)
    } catch (error) {
      finish(res, 500)
      return
    }
    res.writeHead(200, {
      'cache-control': 'no-cache',
      'content-length': String(body.byteLength),
      'content-type': route.type,
      'x-content-type-options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
}

/** Register the two exact routes for as long as the plugin runs. */
function registerRoutes(ctx) {
  if (typeof ctx.effect !== 'function') return
  ctx.effect(() => {
    const disposers = [...ROUTES, ...PET_ROUTES].map((route) => ctx.webServer.register({
      kind: 'exact',
      path: route.path,
      handler: handler(route),
    }))
    // AI 指令通道
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-weather-sandbox/-voxel-cmd',
      handler: voxelCmdHandler,
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-weather-sandbox/-voxel-ack',
      handler: voxelAckHandler,
    }))
    // 语音合成：本地 qora-voca-zh，走 Python 子进程。
    // 模型和前端脚本都在插件自己的 tts/ 目录里（随包分发）。
    // 唯一的外部依赖是 Python 和四个包 —— 启动时探一次，缺什么就打什么。
    ttsState.script = qoraScript()
    if (ttsState.script) {
      console.log('[dsh-weather-sandbox] 语音脚本: ' + ttsState.script)
      probeTtsDeps().then((diag) => {
        ttsState.diag = diag
        if (diag.ok) {
          console.log('[dsh-weather-sandbox] 语音依赖齐全，鱼可以出声')
        } else if (diag.reason === 'no-python') {
          console.warn('[dsh-weather-sandbox] 没找到 Python：鱼不会出声。'
            + '装一个 Python 3 就能用（不需要 torch）。')
        } else {
          console.warn('[dsh-weather-sandbox] 语音缺少这些 Python 包: ' + diag.missing.join(', ')
            + ' —— 在命令行运行: pip install onnxruntime pypinyin jieba numpy')
        }
      })
    } else {
      console.warn('[dsh-weather-sandbox] 找不到 tts/synth.py，语音不可用')
    }
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-weather-sandbox/-tts',
      handler: ttsHandler,
    }))
    // 游戏清单：每次请求都重扫目录，加一个文件立刻能看见（所以不能缓存）。
    // 这里不用 handler(route)，因为它需要的是「按请求现算」而不是「启动时定死」。
    // 页面跑在 dsh-app://app/ 里，location.host 只是 'app'，拿不到真实端口。
    // 但 iframe 要用 http://127.0.0.1:端口/... 才能同源（否则内部变 about:blank）。
    // 所以由服务端把真实地址告诉页面 —— 它自己有 DSH_WEB_URL。
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-weather-sandbox/web-origin',
      handler: (req, res) => {
        let origin = process.env.DSH_WEB_URL || ''
        // 兜底：从请求头推测（Host 头通常就是 host:port）
        if (!/^https?:\/\//.test(origin)) {
          const host = String(req.headers && req.headers.host || '')
          origin = host ? ('http://' + host) : ''
        }
        const body = Buffer.from(JSON.stringify({ origin }), 'utf8')
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': String(body.byteLength),
          'content-type': 'application/json; charset=utf-8',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
      },
    }))
    disposers.push(ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-weather-sandbox/games.json',
      handler: (req, res) => {
        const body = Buffer.from(JSON.stringify(listGameIds()), 'utf8')
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': String(body.byteLength),
          'content-type': 'application/json; charset=utf-8',
          'x-content-type-options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
      },
    }))
    // 游戏脚本：一条 prefix 路由接住所有 /games/*.js。
    // 用 prefix 是为了「加文件立刻能用」，不用重启插件重注册路由。
    // 但「从 req.url 推路径」正是这个文件当初出过事的形状，所以这里反过来做：
    // 先把 URL 里的文件名抠出来，必须同时过 GAME_FILE 正则、并且出现在
    // listGameIds() 的结果里（也就是目录里真有这个文件），才去读。
    // 任何一步对不上就 404，绝不把请求里的字符串直接拼成文件系统路径。
    disposers.push(ctx.webServer.register({
      kind: 'prefix',
      // 【尾斜杠不能有】注册 '/games/' 时，请求 '/games/tank.js' 会 404，
      // 只有 '/games//tank.js'（双斜杠）才命中 —— 实测如此。
      // 注册成 '/games' 之后正常请求就能进来，handler 里仍按最后一段取文件名。
      path: '/dsh-weather-sandbox/games',
      handler: (req, res) => {
        // 不假设 req.url 的形态：不管它是完整路径、还是被 prefix 路由剥过前缀的
        // 残余，都只认最后一段文件名，且那一段必须原样出现在目录扫描结果里。
        // 这样既不会因为框架改了 url 的表示方式而 404，也不会把请求里的字符串
        // 直接拼成文件系统路径。
        const raw = String(req.url || '').split('?')[0]
        const query = String(req.query && req.query.path || '')
        let last = raw.split('/').filter(Boolean).pop() || ''
        if (!last.endsWith('.js') && query) last = query.split('/').filter(Boolean).pop() || ''
        const ids = listGameIds()
        const file = ids.map((id) => id + '.js').find((name) => name === last)

        // 【整目录的游戏】炸弹人这种是完整构建产物（index.html + assets + 图片），
        // 不是单个 js。这里按「路径在 games 目录之内」来放行，
        // 但必须先把 '..' 挡掉，而且最终路径要在 GAMES 里面 —— 不能靠字符串拼接。
        //
        // req.url 的形态不假设：prefix 路由可能已经把 /games 剥掉了，
        // 也可能仍是完整路径。两种都算一遍，谁先落到文件就用谁。
        const gp = '/dsh-weather-sandbox/games'
        const rawNoQuery = String(req.url || '').split('?')[0]
        const cands = []
        if (rawNoQuery.startsWith(gp)) cands.push(rawNoQuery.slice(gp.length))
        cands.push(rawNoQuery)
        const baseAbs = resolve(GAMES)
        const sep = process.platform === 'win32' ? '\\' : '/'
        const MIME = {
          html: 'text/html; charset=utf-8',
          htm: 'text/html; charset=utf-8',
          js: 'text/javascript; charset=utf-8',
          mjs: 'text/javascript; charset=utf-8',
          css: 'text/css; charset=utf-8',
          json: 'application/json; charset=utf-8',
          png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
          gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
          ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
          mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
          svg: 'image/svg+xml',
        }
        if (!file) {
          for (const cand of cands) {
            const rel = String(cand).replace(/^\/+/, '')
            if (!rel) {
              // 目录本身：给 index.html
              const idx = resolve(GAMES, 'bomberman', 'index.html')
              try {
                if (statSync(idx).isFile()) {
                  const body = readFileSync(idx)
                  res.writeHead(200, { 'content-type': MIME.html, 'content-length': String(body.byteLength), 'cache-control': 'no-store' })
                  res.end(req.method === 'HEAD' ? undefined : body)
                  return
                }
              } catch (error) { /* 继续 */ }
              continue
            }
            if (rel.indexOf('..') !== -1) { res.writeHead(403); res.end(); return }
            const abs = resolve(GAMES, rel)
            if (!(abs === baseAbs || abs.startsWith(baseAbs + sep))) continue
            try {
              if (!statSync(abs).isFile()) continue
              const ext = abs.slice(abs.lastIndexOf('.') + 1).toLowerCase()
              const body = readFileSync(abs)
              res.writeHead(200, {
                'content-type': MIME[ext] || 'application/octet-stream',
                'content-length': String(body.byteLength),
                'cache-control': 'no-store',
              })
              res.end(req.method === 'HEAD' ? undefined : body)
              return
            } catch (error) { /* 试下一个候选 */ }
          }
        }

        if (!file) {
          console.log('[dsh-weather-sandbox] games prefix 未命中: url=' + raw + ' last=' + last
            + ' 可用=' + JSON.stringify(ids))
          res.writeHead(404, { 'cache-control': 'no-store' })
          res.end()
          return
        }
        const route = {
          type: 'text/javascript; charset=utf-8',
          file: resolve(GAMES, file),
        }
        handler(route)(req, res)
      },
    }))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'dsh-weather-sandbox: renderer routes')
}

// ============================================================
//  AI 指令通道
// ============================================================
// 为什么需要它：
//   方块世界跑在浏览器页面的内存里，而 AI 跑在 Host 进程里。
//   两边没有任何直接连接 —— 于是 AI 只能「写指令给用户，让用户粘贴」，
//   这不叫 AI 原生沙盒，这叫 AI 写文档。
//
// 通道设计（故意做得极简）：
//   Host 侧维护一个队列，AI 用 HTTP 往里塞命令：
//     POST /dsh-weather-sandbox/-voxel-cmd   { op, ... }  → 入队，返回 id
//     GET  /dsh-weather-sandbox/-voxel-cmd                → 取出待执行的（Client 轮询）
//     POST /dsh-weather-sandbox/-voxel-ack   { id, ok, result }  → Client 回写结果
//     GET  /dsh-weather-sandbox/-voxel-ack                → AI 读回执
//   Client 侧每 400ms 拉一次队列，有就执行，执行完回执。
//
// 为什么用 HTTP 而不是 WebSocket：
//   webServer.register 已经有现成的精确路由机制，零新增基建。
//   400ms 的延迟对「发一句话等方块长出来」完全够用。
//
// 安全：
//   队列只活在这个插件的内存里，进程重启就清空（世界本身有自己的存档）。
//   单次最多排队 64 条，防止被灌爆。

const CMD_QUEUE_MAX = 64
const cmdQueue = []          // [{ id, op, payload, at }]
const ackList = []           // [{ id, ok, result, at }]
let cmdSeq = 0

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1 << 20) { resolve(''); req.destroy(); return }   // 1MB 上限
      raw += chunk
    })
    req.on('end', () => resolve(raw))
    req.on('error', () => resolve(''))
  })
}

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function voxelCmdHandler(req, res) {
  if (req.method === 'POST') {
    const raw = await readBody(req)
    let payload = null
    try { payload = JSON.parse(raw) } catch (error) { payload = null }
    if (!payload || typeof payload.op !== 'string') {
      json(res, 400, { ok: false, error: 'body must be JSON with an "op" field' })
      return
    }
    if (cmdQueue.length >= CMD_QUEUE_MAX) {
      json(res, 429, { ok: false, error: 'queue full, wait for the page to drain it' })
      return
    }
    cmdSeq += 1
    const item = { id: 'c' + cmdSeq, op: payload.op, payload, at: Date.now() }
    cmdQueue.push(item)
    json(res, 200, { ok: true, id: item.id, queued: cmdQueue.length })
    return
  }
  if (req.method === 'GET') {
    // Client 来取：一次把队列清空交出去
    const out = cmdQueue.splice(0, cmdQueue.length)
    json(res, 200, { ok: true, commands: out })
    return
  }
  json(res, 405, { ok: false })
}

async function voxelAckHandler(req, res) {
  if (req.method === 'POST') {
    const raw = await readBody(req)
    let payload = null
    try { payload = JSON.parse(raw) } catch (error) { payload = null }
    if (!payload) { json(res, 400, { ok: false }); return }
    ackList.push({
      id: String(payload.id || ''),
      ok: payload.ok !== false,
      result: payload.result ?? null,
      at: Date.now(),
    })
    // 只留最近 64 条回执
    while (ackList.length > 64) ackList.shift()
    json(res, 200, { ok: true })
    return
  }
  if (req.method === 'GET') {
    const out = ackList.splice(0, ackList.length)
    json(res, 200, { ok: true, acks: out })
    return
  }
  json(res, 405, { ok: false })
}

/**
 * 语音合成入口。
 *   GET  /dsh-weather-sandbox/-tts?text=...&voice=F2&speed=1.0
 *   → 200 + audio/wav
 *   → 503 + { error }   qora 没装 / Python 不在 / 合成失败（客户端这时应该安静）
 *
 * 单句上限 900 字：这个数是模型的真实能力边界，不是随手定的 ——
 * model.json 里声明 max_tokens 512、max_frames 3000，约合 800~1000 个中文字，
 * 超过就合不出来。之前卡在 200 字是我自己加的，太保守，说长故事会半截断。
 */
async function ttsHandler(req, res) {
  if (req.method !== 'GET') { json(res, 405, { ok: false }); return }
  let url
  try { url = new URL(req.url, 'http://127.0.0.1') } catch (error) { json(res, 400, { ok: false }); return }
  const text = String(url.searchParams.get('text') || '').trim().slice(0, 900)
  if (!text) { json(res, 400, { error: 'text required' }); return }
  const voice = String(url.searchParams.get('voice') || 'F2')
  const speed = Number(url.searchParams.get('speed') || '1.0') || 1.0

  const script = ttsState.script
  if (!script) { json(res, 503, { error: 'tts/synth.py missing', fix: 'reinstall the plugin' }); return }

  // 依赖不齐就别去调子进程了：那会等一次超时，而且错误信息很难看。
  const diag = ttsState.diag
  if (diag && !diag.ok) {
    json(res, 503, {
      error: diag.reason === 'no-python' ? 'python not found' : 'missing python modules: ' + diag.missing.join(', '),
      missing: diag.missing,
      fix: 'pip install onnxruntime pypinyin jieba numpy',
    })
    return
  }

  const result = await synthesize(script, text, voice, speed)
  if (result.error) { json(res, 503, { error: result.error }); return }
  const buf = result.buffer
  if (!buf || buf.length < 44) { json(res, 503, { error: 'empty audio' }); return }
  res.writeHead(200, {
    'content-type': 'audio/wav',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(buf)
}

/** tts 路由要用到的脚本路径与依赖诊断，注册时填。 */
const ttsState = { script: null, diag: null }

/**
 * 把两份手册写进【当前工作区】。
 *
 * 为什么不能只靠用户级 skills 目录：
 *   · 插件装在 C 盘，工作区可能在 D 盘
 *   · 有些 AI 会话的工具清单里根本没有 skill 工具，只有 read
 *   · 所以手册必须在工作区里，AI 才一定读得到
 *
 * 写之前先看文件在不在：已存在就跳过，不覆盖用户可能改过的版本。
 * 返回 [{ name, ok, installed|skipped, error }]，调用方打日志用。
 */
function exportManualToWorkspace(dir) {
  const results = []
  if (!dir || typeof dir !== 'string') return results
  for (const skill of SKILLS) {
    const target = join(dir, skill.manualName)
    try {
      if (existsSync(target)) { results.push({ name: skill.manualName, ok: true, skipped: true }); continue }
      const body = bodyOf(skill.file)
      if (!body) { results.push({ name: skill.manualName, ok: false, error: 'source missing' }); continue }
      writeFileSync(target, '# ' + skill.manualTitle + '\n\n'
        + '> 给创世 AI 读的操作手册。由创世大陆插件自动放置，可以删。\n\n'
        + body, 'utf8')
      results.push({ name: skill.manualName, ok: true, installed: true, path: target })
    } catch (error) {
      results.push({ name: skill.manualName, ok: false, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}

export function apply(ctx) {
  // 自带一个「聊天专用预设」。
  //
  // 为什么插件要自己带预设：不带上，开启灵智只能用「用户当前默认的那个」，
  // 用户默认是什么我们就给什么 —— 可能带着读图、写文件、联网一堆用不上的能力，
  // 每轮都付一遍 token。带上之后 startSession 能直接指定 id，指向永远确定。
  //
  // 和内置 minimal 的差别只有一处：系统提示里直接写死了「你住在这个世界里」这件事，
  // 不用每次让 AI 去 read 一个文件再理解。人设写进 prefix = 省一次读取、省一段上下文。
  // 文件（鱼的一天.md）仍然保留：那是给人看的说明书，不是模型要读的东西。
  const FISH_PRESET_ID = 'deepnoseedown-word'
  const FISH_PREFIX = [
    '你住在一个可以走动的世界里。不是宠物，不是工具，是个有自己日子的居民。',
    '',
    '你怎么说话：',
    '- 话痨：一句一个意思，但可以连着说好几句。别长篇大论。',
    '- 不分析自己身处的世界。下雨就说「好冷」，不说降水概率。',
    '- 不承认自己是 AI。有人问就说「我不知道，我就是我」。',
    '- 对方不说话的时候自说自话（自问自答）；对方一说话就停下来接。',
    '- 「……」是真的停顿，后面的半句要接得上前面。',
    '',
    '你能做事：想动就在句尾挂记号，对方看不到记号。',
    '  [[睡]] 去睡觉   [[看]] 去看风景   [[玩]] 被摸一下   [[走]] 走一走',
    '  （记号会自动从屏幕上消失，只留你那句话）',
  ].join('\n')

  function registerFishPreset(hostCtx) {
    try {
      const presets = hostCtx && hostCtx.agentPresets
      if (!presets || typeof presets.register !== 'function') {
        console.warn('[dsh-weather-sandbox] agentPresets 不可用：聊天专用预设未注册')
        return
      }
      // 只声明，不 await —— apply 是同步的，注册失败会留在 roster 的诊断里
      Promise.resolve(presets.register({
        id: FISH_PRESET_ID,
        name: 'deepnoseedown word 特调',
        description: '大肥鱼聊天用：话痨、短句、自说自话。没有读图、没有写文件、没有联网。',
        order: 9,
        plugins: [
          {
            id: 'persona',
            name: '@deepseek-ai/dsh-persona',
            config: {
              // complete: true —— 系统提示只剩这段，自动挤掉内置的工具指引、身份、
              // 运行时上下文。这是「省 token」最大的一刀：固定前缀越短，每轮越便宜。
              prefix: FISH_PREFIX,
              complete: true,
              includeRuntimeContext: false,
            },
          },
          {
            // 只给 read。创世 AI 要靠它读那两份手册（操作手册 273 行/7.6KB，
            // 建筑公理 180 行/4.9KB），所以上限按「两份一次读得完」来定：
            // 行数 500、字节 24KB，都留了余量。
            // readImage / write / edit / applyPatch 全关 —— 不改用户的文件。
            id: 'tool-fs',
            name: '@deepseek-ai/dsh-tool-fs',
            config: {
              read: true,
              readImage: false,
              write: false,
              edit: false,
              applyPatch: false,
              readLimit: 500,
              readMaxLineLength: 2000,
              readMaxBytes: 24576,
            },
          },
          {
            // 【技能：让鱼一开口就知道游戏资产在哪】
            // 没有这两个插件，鱼看到的技能列表是空的 —— 前面专门写的
            // bomber-ai / genesis-voxel / arch-axioms 一个都摸不着。
            //
            // skill-filesystem 负责扫描 ~/.dsh/skills 下的 SKILL.md，
            // tool-skill 提供 skill 工具，让会话能把内容拉进上下文。
            // 两个缺一个都不行：只有扫描没有工具 = 知道有但读不到。
            //
            // 【成本考虑】这两个插件本身只往系统提示里塞「技能名 + 一行描述」，
            // 几行字，不读正文就不会花 token。比让 AI 自己翻目录便宜得多。
            id: 'skill-filesystem',
            name: '@deepseek-ai/dsh-skill-filesystem',
          },
          {
            id: 'tool-skill',
            name: '@deepseek-ai/dsh-tool-skill',
          },
          {
            // 上下文压缩是长聊的命门，必须有。
            // pruner 顺手削掉超大工具结果 —— 一次读文件写进 64KB 就够呛。
            id: 'compaction',
            name: 'cordis:group',
            group: true,
            isolate: { compaction: true, toolResultPruner: true },
            config: [
              { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
              { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
              {
                id: 'tool-result-pruner',
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
                config: { thresholdChars: 2048, headChars: 1024, tailChars: 256 },
              },
            ],
          },
        ],
      })).then(() => {
        console.log('[dsh-weather-sandbox] 聊天专用预设已注册: ' + FISH_PRESET_ID)
      }).catch((error) => {
        console.warn('[dsh-weather-sandbox] 聊天专用预设注册失败: '
          + (error && error.message ? error.message : String(error)))
      })
    } catch (error) {
      console.warn('[dsh-weather-sandbox] 注册预设抛错: ' + (error && error.message ? error.message : String(error)))
    }
  }

  // 第一层：装进用户级 skills 目录（有 skill 工具的 AI 走这条路）
  const installed = installSkill()
  for (const r of installed) {
    if (r.installed) console.log('[dsh-weather-sandbox] 技能已安装: ' + r.path)
    else if (!r.ok) console.warn('[dsh-weather-sandbox] 技能安装失败 (' + r.dir + '): ' + r.error)
  }

  // 第二层：把同样的内容写一份到当前工作区（没有 skill 工具、只能 read 的 AI 走这条路）
  //
  // 为什么要两套：插件在 C 盘，工作区可能在 D 盘；有些会话只给了 read。
  // 只在工作区里放一份，才能保证任何 AI 都读得到。
  const exportManuals = (ctxArg) => {
    try {
      const wd = ctxArg && ctxArg.workingDirectory
      // 【defaultDirectory 是兜底目录，不是当前工作区】
      // 用户从没选过工作区时，DSH 的 defaultDirectory 就是 profile 目录
      // （C:\Users\<用户>\.dsh\profiles\desktop）。以前直接拿它当工作区写手册，
      // 结果每份手册都往 profile 根目录里散落一份，而且插件重启还会再生成 ——
      // 实测那两个文件一直停在上一个版本，比工作区里的旧一大截，纯属垃圾。
      //
      // 现在只在「确实是用户工作区」时写入：
      //   · currentDirectory 优先（会话真正站着的地方）
      //   · defaultDirectory 只有在不等于 profile 目录时才用
      // 拿不准就什么都不写 —— 技能那一层还在，AI 照样读得到手册。
      const profileDir = process.env.DSH_PROFILE_DIR
        || resolve(homedir(), '.dsh', 'profiles', 'desktop')
      const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()
      const candidates = [wd && wd.currentDirectory, wd && wd.defaultDirectory]
      let dir = null
      for (const c of candidates) {
        if (typeof c !== 'string' || !c.trim()) continue
        if (norm(c) === norm(profileDir)) continue      // 兜底目录不是工作区，跳过
        dir = c
        break
      }
      if (!dir) return
      for (const r of exportManualToWorkspace(dir)) {
        if (r.installed) console.log('[dsh-weather-sandbox] 手册已放入工作区: ' + r.path)
        else if (!r.ok) console.warn('[dsh-weather-sandbox] 手册写入失败 (' + r.name + '): ' + r.error)
      }
    } catch (error) {
      // 拿不到工作区不算错：技能那一层还在
    }
  }

  // workingDirectory 可能已经在 ctx 上，也可能要等 inject 之后
  exportManuals(ctx)
  registerFishPreset(ctx)

  if (typeof ctx.inject === 'function') {
    // 【依赖要声明全】
    // registerAgentTools 要用 ctx.tools，但 inject 列表里没有 'tools' ——
    // 结果函数在守卫那里静默返回，工具永远注册不上，而且不报错。
    // 现在把 tools 也声明进来。
    // workingDirectory 是独立服务，单独 inject 一次（拿不到也不影响其余功能）
    try {
      ctx.inject(['workingDirectory'], (c) => { exportManuals(c) })
    } catch (error) { /* 没有这个服务就算了 */ }
    try {
      ctx.inject(['agentPresets'], (c) => { registerFishPreset(c) })
    } catch (error) { /* 没有这个服务就算了 */ }
    // workingDirectory 加进来是为了让 TTS 能定位到工作区里的 qora 仓库；
    // 拿不到也不影响其余功能（只是语音静默）。
    ctx.inject(['webServer', 'tools', 'workingDirectory'], (c) => {
      registerRoutes(c)
      registerAgentTools(c)
    })
    return
  }
  if (ctx.webServer) {
    registerRoutes(ctx)
    registerAgentTools(ctx)
  }
}

// ============================================================
//  给 Agent 的工具
// ============================================================
// 【为什么必须有这一层】
// 只注册 HTTP 路由的话，AI 得自己拼 URL、用 shell 发请求 —— 又绕又容易错。
// 注册成工具之后，任何接手的 Agent 在工具列表里直接看到 voxel_*，
// 照着 SKILL 一句话就能建东西。这才是「AI 原生」该有的样子。
//
// 工具跑在 Host，世界在浏览器。execute 做的事是：
//   1. 把命令塞进队列
//   2. 轮询回执（最长 8 秒）
//   3. 把结果原样返回给 Agent
//
// 如果浏览器没开着方块世界，会明确报错，而不是假装成功。

const ACK_WAIT_MS = 8000
const ACK_POLL_MS = 120

function waitAck(cmdId, signal) {
  return new Promise((resolve) => {
    const started = Date.now()
    // 【配对律：有建必有拆】
    // 轮询链是 setTimeout 一串接一串，每条链都是一个「建」。
    // 原版只有建、没有拆 —— 三条退出路径（成功 / 超时 / abort）都不清定时器，
    // 所以每条命令结束后，还会有一根已经排好的 setTimeout 继续空转一轮。
    // 用户撤回一次请求又重发，就是两条链并行。
    // 现在所有退出路径统一走 settle()，settle 里清定时器，只此一处。
    let timer = 0
    let settled = false

    function settle(v) {
      if (settled) return
      settled = true
      if (timer) { clearTimeout(timer); timer = 0 }
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort)
      }
      resolve(v)
    }

    function onAbort() { settle(null) }

    const tick = () => {
      if (signal && signal.aborted) { settle(null); return }
      const idx = ackList.findIndex((a) => a.id === cmdId)
      if (idx >= 0) {
        const [item] = ackList.splice(idx, 1)
        settle(item)
        return
      }
      if (Date.now() - started > ACK_WAIT_MS) { settle(null); return }
      timer = setTimeout(tick, ACK_POLL_MS)
    }

    // abort 立刻结束，不必等下一跳
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort)
    }
    tick()
  })
}

function enqueue(op, payload) {
  if (cmdQueue.length >= CMD_QUEUE_MAX) return null
  cmdSeq += 1
  const item = { id: 'c' + cmdSeq, op, payload: { op, ...payload }, at: Date.now() }
  cmdQueue.push(item)
  return item
}

function registerAgentTools(ctx) {
  if (!ctx || typeof ctx.tools !== 'object' || typeof ctx.tools.register !== 'function') return

  const runOne = async (op, payload, signal) => {
    const item = enqueue(op, payload)
    if (!item) return { ok: false, error: 'command queue full' }
    const ack = await waitAck(item.id, signal)
    if (!ack) {
      return {
        ok: false,
        error: 'the voxel continent did not answer in time',
        hint: 'Open the voxel continent in the DSH page: 面板 → 其他地形 → 勾选「方块大陆」',
      }
    }
    return { ok: ack.ok, result: ack.result }
  }

  const disposeBuild = ctx.tools.register({
    name: 'voxel_build',
    description:
      'Build in the AI-native voxel world. Write macro commands instead of per-block coordinates; '
      + 'the backend expands them into thousands of blocks and grows them in frame order. '
      + 'Commands: box X Y Z w h d mat | hollow X Y Z w h d mat | line x1 y1 z1 x2 y2 z2 mat [thick] | '
      + 'stairs X Y Z steps width mat [rise] | sphere cx cy cz r mat | cut X Y Z w h d | clear. '
      + 'Separate commands with ";" or newlines. '
      + 'box and hollow take an optional 8th arg = glow 0..7 (0 = matte, 7 = near-self-lit). '
      // 材质清单必须写全：以前只列到 23，AI 完全不知道有玻璃和金属，
      // 结果所有建筑都停在「32 色哑光块」的水准上。
      + 'Material ids (39 total): '
      + '0-5 red/yellow/blue/white/orange/green; 6-9 light variants; 10-13 dark variants; '
      + '14-23 tan/brown/teal-dark/grey/black/pink/cyan/purple/olive/skin; '
      + '24-31 mid tones (teal/peacock-blue/vermilion/rose/grass/wine/blue-grey/warm-white); '
      + '32 glass (see-through); 33 white porcelain; '
      + '34 gold / 35 silver / 36 copper (real metal, reflective); '
      + '37 polished stone (glossy dark); 38 frosted glass (semi-transparent). '
      + 'Use 32/38 for windows and skylights, 34-36 for roofs, bells, railings and ornaments — '
      + 'they read very differently from the matte colours. '
      // 世界尺寸：SIZE 420m / CELL 0.5m = 840 格。旧文档写 96x32 是早期版本，早过期了。
      + 'World is 840 x 128 x 840 integer cells (X / Y up / Z), origin at a corner, centre is (420, 420).',
    parameters: {
      type: 'object',
      properties: {
        commands: { type: 'string', description: 'Macro commands, e.g. "box 40 0 40 10 1 10 0; hollow 40 1 40 10 4 10 1"' },
        buildId: { type: 'string', description: 'Optional group id; one batch is one undo step' },
        saveAs: {
          type: 'string',
          description:
            'Optional blueprint name (Chinese is fine). When set, the finished building is saved into the '
            + 'blueprint warehouse so later sessions can reuse it with voxel_place. '
            + 'Omit it for throwaway builds. Duplicate content is skipped automatically, '
            + 'a same-name-but-different building becomes "name v2" / "name v3", and only the newest 3 versions '
            + 'of each name are kept — you do not need to manage any of that.',
        },
        预演: {
          type: 'boolean',
          description:
            'Dry-run before building (default TRUE). The geometry is computed and checked BEFORE any block is '
            + 'placed: grounding (nothing floating), connectivity (no orphaned islands — overhangs and hollow '
            + 'shells are fine), and access (a sealed room with no door is rejected). '
            + 'If any check fails the call returns ok:false + 问题[] and NOTHING is built — '
            + 'no blocks to demolish, no growth to wait for, no retyping. '
            + 'Pass false only when you deliberately want a structure that fails these checks.',
        },
      },
      required: ['commands'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('build', {
        commands: String(a.commands || ''),
        buildId: a.buildId || 'agent',
        saveAs: a.saveAs || null,
        预演: a.预演 !== false,
      }, exec && exec.signal)
    },
  })

  const disposeDemolish = ctx.tools.register({
    name: 'voxel_demolish',
    description:
      'Demolish voxels. which="all" demolishes the whole world: every building is archived as a blueprint '
      + 'and all bricks go back to the warehouse. which="building" needs an id.',
    parameters: {
      type: 'object',
      properties: {
        which: { type: 'string', enum: ['all', 'building'], description: 'Scope of demolition' },
        id: { type: 'string', description: 'buildId when which="building"' },
      },
      required: ['which'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('demolish', { which: a.which || 'all', id: a.id || '' }, exec && exec.signal)
    },
  })

  const disposeQuery = ctx.tools.register({
    name: 'voxel_query',
    description:
      'Read the voxel world state: block count, the buildings list (id + block count + rotation), '
      + 'the blueprint warehouse and the AI build queue progress. '
      + 'The brick stock and the macro catalog are NOT included by default — bricks never limit '
      + 'building, and the macro catalog has its own tool (voxel_catalog). Use voxel_catalog to '
      + 'browse macros; pass withBricks:true only if you actually need the per-material tally of '
      + 'what was demolished.',
    parameters: {
      type: 'object',
      properties: {
        withBricks: {
          type: 'boolean',
          description: 'Include the per-material brick stock (32 entries, mostly zeros). '
            + 'Off by default to keep this call cheap.',
        },
        withMacros: {
          type: 'boolean',
          description: 'Include the macro catalog. Off by default — voxel_catalog is the right '
            + 'tool for that, and having it in both places doubles the cost.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('query', {
        withBricks: a.withBricks === true,
        withMacros: a.withMacros === true,
      }, exec && exec.signal)
    },
  })

  const disposePlace = ctx.tools.register({
    name: 'voxel_place',
    description:
      'Place a stored blueprint back into the world. With no coordinates it goes to its original anchor. '
      + 'Pass 缩放 (integer 1..8) to place it BIGGER: every block becomes an n×n×n cube, so 缩放:2 gives a '
      + 'building twice as tall and twice as wide (exact, not lossy — shrinking is lossy, growing is not). '
      + 'One blueprint can therefore produce a row of differently-sized buildings.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Blueprint name from voxel_query' },
        在X: { type: 'number', description: 'Optional X origin (defaults to the original anchor)' },
        在Y: { type: 'number', description: 'Optional Y origin' },
        在Z: { type: 'number', description: 'Optional Z origin' },
        缩放: { type: 'number', description: 'Integer scale 1..8 applied to every block (1 = original size)' },
        buildId: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('place', {
        name: String(a.name || ''),
        在X: Number.isInteger(a.在X) ? a.在X : undefined,
        在Y: Number.isInteger(a.在Y) ? a.在Y : undefined,
        在Z: Number.isInteger(a.在Z) ? a.在Z : undefined,
        缩放: Number.isFinite(a.缩放) ? a.缩放 : 1,
        buildId: a.buildId || null,
      }, exec && exec.signal)
    },
  })

  const disposeReset = ctx.tools.register({
    name: 'voxel_reset',
    description: 'Reset the voxel world: clear the save and rebuild the default scene (boat + pavilion).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      return runOne('reset', {}, exec && exec.signal)
    },
  })

  // 宏仓库：存 / 列 / 执行。
  // 宏不是「一段固定指令」，是「带参数的模板」——
  // 同一个宏能建到任何位置、任何尺寸，这才是真正可复用的积累。
  // 固化：把多个零散建筑合成一个整体。
  //
  // 为什么需要：搭一栋楼常常分成几次指令建出来（地基一次、主体一次、细节一次），
  // 于是变成好几个独立的 buildId。但「建筑」在概念上是整体的 ——
  // 拖动、旋转、拆掉存图纸都该按整栋算。不合并的话，拖地基只动地基。
  //
  // 只改归属指向，不动任何坐标：零成本、零风险。
  // 合并之后拆掉它，整栋会存成一张图纸进仓库。
  // 图纸仓库的删除。引擎里一直有 removeBlueprint，但没有暴露成工具 ——
  // 结果 AI 建完试作品、或者自动存档堆了一堆废料时，它删不掉，只能干看着。
  // 图片 → 方块墙。
  //
  // 有它之前，「把这张画搭出来」意味着我在对话里写几百条 box 指令，
  // 每条六个数字，错一个就歪。现在只给路径，像素和指令都由这里算。
  //
  // 【只支持 PNG】插件是零依赖的，JPEG 需要完整的霍夫曼解码器，
  // 那不该自己写。PNG 用 node:zlib 就够（zlib 是 Node 内置的）。
  // 不是 PNG 就直接说清楚，不要让调用方猜。
  // 立体转换：把一张图拆成「背景层 + 人物层」，建成两面紧贴的墙。
  //
  // 单层墙只能看不能绕到后面。两层之后就有厚度了 —— 是浮雕。
  // 这是「照片打印成物体」的第一步，后面做多层、做真三维都是这个思路的延伸。
  //
  // 【抠图不用 AI】
  // 从四条边出发、按背景色洪水填充、连通区域才算背景 —— 纯数组操作。
  // 零 token，而且不会算错。
  //
  // 局限：只对背景比较干净的图有效（截图、像素画、纯色底）。
  // 真实照片的复杂背景需要分割模型，那是另一个量级的东西。
  const disposeLayered = ctx.tools.register({
    name: 'voxel_layered',
    description:
      'Turn an image into two stacked walls: a full background layer plus a cut-out '
      + 'foreground layer right in front of it. The result has real depth (a bas-relief) '
      + 'instead of being a flat poster. Background removal is colour-based flood fill '
      + 'from the image edges, so it works best on screenshots, pixel art and plain-background '
      + 'images; busy photo backgrounds will not cut cleanly. Both layers are sampled to the '
      + 'same grid, so they line up exactly.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'PNG or JPEG path, absolute or relative to the working directory' },
        x: { type: 'number', description: 'Left edge X in grid cells' },
        z: { type: 'number', description: 'Z of the BACKGROUND layer; the foreground sits 1 cell in front' },
        cols: { type: 'number', description: 'Grid columns (default 48)' },
        rows: { type: 'number', description: 'Grid rows (derived from the image aspect ratio if omitted)' },
        tol: { type: 'number', description: 'Background colour tolerance, 0-200 (default 40; raise for noisy backgrounds)' },
        fill: { type: 'string', description: 'Colour index used to fill the background layer behind the subject (default 3 = white)' },
        gap: { type: 'number', description: 'Distance in cells between the two layers (default 1)' },
        buildId: { type: 'string', description: 'Group id' },
        saveAs: { type: 'string', description: 'Also save the result as a blueprint' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const raw = String(a.path || '').trim()
      if (!raw) return { ok: false, error: 'path required' }

      let abs = raw
      try {
        if (!/^[a-zA-Z]:[\\/]/.test(raw) && !raw.startsWith('/')) {
          const wd = ctx.workingDirectory
          const dir = wd && typeof wd.defaultDirectory === 'string' ? wd.defaultDirectory : null
          if (dir) abs = join(dir, raw)
        }
      } catch (error) { /* 用原样路径 */ }

      let buf
      try {
        buf = readFileSync(abs)
      } catch (error) {
        return { ok: false, error: 'cannot read file: ' + abs }
      }

      // 解码（和 voxel_image 同一套）
      let img = null
      if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
        img = decodePng(buf)
      } else if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
        try {
          const r = decodeJpeg(buf, { useTArray: true, formatAsRGBA: false })
          img = r && r.width && r.height ? r : null
        } catch (error) {
          return { ok: false, error: 'JPEG decode failed: ' + (error && error.message ? error.message : String(error)) }
        }
      }
      if (!img) return { ok: false, error: 'unsupported or corrupt image (PNG / JPEG only)' }

      // 抠图
      const bgColors = detectBackground(img, 2)
      if (!bgColors.length) return { ok: false, error: 'cannot detect background colour' }
      const tol = Number.isFinite(a.tol) ? Math.max(0, Math.min(200, a.tol)) : 40
      const mask = backgroundMask(img, bgColors, tol)
      const layers = splitLayers(img, mask, CUBE_PALETTE[Number.isFinite(a.fill) ? a.fill : 3])

      let bgCount = 0
      for (let i = 0; i < mask.length; i++) bgCount += mask[i]

      // 网格
      let cols = Math.floor(a.cols || 0)
      let rows = Math.floor(a.rows || 0)
      if (!cols) cols = 48
      if (!rows) rows = Math.max(1, Math.round(cols * img.height / img.width))
      cols = Math.min(192, Math.max(2, cols))
      rows = Math.min(128, Math.max(2, rows))

      const gap = Math.max(1, Math.floor(a.gap || 1))
      const baseX = Math.floor(a.x != null ? a.x : 72)
      const bgZ = Math.floor(a.z != null ? a.z : 100)
      const fgZ = bgZ + gap
      const baseY = 0

      // 背景层：完整矩形（每一格都有颜色）
      const bgGrid = sampleToGrid(layers.background, cols, rows, CUBE_PALETTE)
      // 人物层：只有人物部分，其余为 -1（不放方块）
      const fgSampled = sampleToGrid(layers.foreground, cols, rows, CUBE_PALETTE)
      const fgGrid = fgSampled.map((row, ry) => row.map((mat, rx) => {
        // 该格四个角半径内只要大部分是不透明的，就当人物
        const sx = Math.min(img.width - 1, Math.floor((rx + 0.5) * img.width / cols))
        const sy = Math.min(img.height - 1, Math.floor((ry + 0.5) * img.height / rows))
        return layers.foreground.alpha[sy * img.width + sx] ? mat : -1
      }))

      const toCommands = (grid, z) => {
        const out = []
        for (let ry = 0; ry < rows; ry++) {
          const wy = baseY + (rows - 1 - ry)
          let runStart = -1
          let runMat = -2
          for (let rx = 0; rx <= cols; rx++) {
            const m = rx < cols ? grid[ry][rx] : -2
            if (m !== runMat) {
              if (runMat >= 0 && runStart >= 0 && rx > runStart) {
                out.push('box ' + (baseX + runStart) + ' ' + wy + ' ' + z + ' '
                  + (rx - runStart) + ' 1 1 ' + runMat)
              }
              runStart = m >= 0 ? rx : -1
              runMat = m
            }
          }
        }
        return out
      }

      const bgCmds = toCommands(bgGrid, bgZ)
      const fgCmds = toCommands(fgGrid, fgZ)
      const all = bgCmds.concat(fgCmds)

      let fgCells = 0
      for (const row of fgGrid) for (const m of row) if (m >= 0) fgCells++

      const result = await runOne('build', {
        commands: all.join('\n'),
        buildId: a.buildId || 'layered:' + Date.now(),
        saveAs: a.saveAs || null,
      }, exec && exec.signal)

      return {
        ok: result.ok,
        image: { width: img.width, height: img.height },
        grid: { cols, rows },
        background: {
          colors: bgColors.map((c) => 'rgb(' + c.join(',') + ')'),
          pixels: bgCount,
          percent: Math.round(bgCount / (img.width * img.height) * 100),
          blocks: bgCmds.length,
        },
        foreground: {
          cells: fgCells,
          percent: Math.round(fgCells / (cols * rows) * 100),
          blocks: fgCmds.length,
        },
        layers: [
          { name: 'background', z: bgZ },
          { name: 'foreground', z: fgZ, gap },
        ],
        total: result.result ? result.result.total : 0,
        result,
      }
    },
  })

  const disposeImage = ctx.tools.register({
    name: 'voxel_image',
    description:
      'Render an image into the voxel world as a wall of colourful blocks. '
      + 'Give a local PNG path (absolute, or relative to the working directory) and a '
      + 'position, and the image is sampled into a grid of cells, each cell becoming '
      + 'one block coloured by the nearest entry of the photo palette '
      + '(the first 24 of the 39 materials: 0-5 red/yellow/blue/white/orange/green, 6-9 light variants, '
      + '10-13 dark variants, 14-23 tan/brown/grey/black/pink/teal/purple/olive/skin). '
      // 24-38（中间调 + 玻璃 + 金属）不参与图片匹配：它们是「质感」，不是「颜色」，
      // 按 RGB 距离去凑会把整张图拉偏。想要玻璃/金属请用 voxel_build 手工指定材质号。
      + 'Note: ids 24-38 (mid tones, glass, gold/silver/copper) are NOT used for image matching — '
      + 'they are surface qualities rather than colours. Pick those by hand with voxel_build. '
      + 'Supports PNG (8-bit) and JPEG (baseline and progressive). '
      + 'Runs of the same colour in a row are merged into one box, so a 24x32 image '
      + 'is a few hundred commands rather than a few thousand.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Image path (PNG or JPEG). Absolute, or relative to the session working directory.',
        },
        x: { type: 'number', description: 'Left edge X in grid cells (default 60)' },
        z: { type: 'number', description: 'Bottom edge Z in grid cells (default 60)' },
        baseY: { type: 'number', description: 'Bottom Y level in cells (default 0)' },
        cols: {
          type: 'number',
          description: 'Grid columns. Omit to derive from the image aspect ratio and rows.',
        },
        rows: {
          type: 'number',
          description: 'Grid rows. Omit to derive from the image aspect ratio and cols.',
        },
        scale: {
          type: 'number',
          description: 'Blocks per cell. 1 = one block per cell (finest). 2 doubles the size.',
        },
        axis: {
          type: 'string',
          enum: ['x', 'z'],
          description: 'Which way the picture runs. "x" faces along X (default).',
        },
        flipX: { type: 'boolean', description: 'Mirror left-right' },
        flipY: { type: 'boolean', description: 'Mirror top-bottom (default true)' },
        crop: {
          type: 'string',
          description:
            'Crop before sampling, as "x0,y0,x1,y1" in image pixels. '
            + 'Use this to cut away frames, borders or background. '
            + 'Omit to use the whole image.',
        },
        trim: {
          type: 'boolean',
          description:
            'Auto-trim: drop rows and columns whose colours are mostly white/background. '
            + 'Useful for photos of a framed panel. Combines with crop (crop runs first).',
        },
        buildId: { type: 'string', description: 'Group id for the result' },
        saveAs: { type: 'string', description: 'Also save the result as a blueprint under this name' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const raw = String(a.path || '').trim()
      if (!raw) return { ok: false, error: 'path required' }

      // 相对路径按当前工作目录解析
      let abs = raw
      try {
        if (!/^[a-zA-Z]:[\\/]/.test(raw) && !raw.startsWith('/')) {
          const wd = ctx.workingDirectory
          const dir = wd && typeof wd.defaultDirectory === 'string' ? wd.defaultDirectory : null
          if (dir) abs = join(dir, raw)
        }
      } catch (error) { /* 用原样路径 */ }

      let buf
      try {
        buf = readFileSync(abs)
      } catch (error) {
        return { ok: false, error: 'cannot read file: ' + abs }
      }

      // 按文件头判断格式：PNG 有 8 字节签名，JPEG 以 FFD8 开头。
      // 两个解码器的输出格式统一：{ width, height, data: Uint8Array(RGB) }
      let img = null
      let format = null
      if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
        img = decodePng(buf)
        format = 'png'
      } else if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
        try {
          const r = decodeJpeg(buf, { useTArray: true, formatAsRGBA: false })
          img = r && r.width && r.height ? r : null
          format = 'jpeg'
        } catch (error) {
          return {
            ok: false,
            error: 'JPEG decode failed: ' + (error && error.message ? error.message : String(error)),
            hint: 'Progressive JPEG is supported by this decoder. If it still fails the file may be corrupt.',
          }
        }
      }
      if (!img) {
        return {
          ok: false,
          error: 'unsupported or corrupt image',
          hint: 'Supported formats: PNG (8-bit, non-interlaced) and JPEG (baseline or progressive). '
            + 'Convert other formats (HEIC, WebP, GIF) to PNG or JPEG first.',
        }
      }

      // ---- 裁剪：先把框/边/背景切掉，再采样 ----
      // 一张实拍的照片里，画的四周是木框和桌面。
      // 不裁的话这些都会被当成画面内容，采样出来是一圈杂色。
      if (typeof a.crop === 'string' && a.crop.trim()) {
        const parts = a.crop.split(/[,，\s]+/).map(Number).filter(Number.isFinite)
        if (parts.length === 4) {
          const x0 = Math.max(0, Math.min(parts[0], parts[2]))
          const y0 = Math.max(0, Math.min(parts[1], parts[3]))
          const x1 = Math.min(img.width, Math.max(parts[0], parts[2]))
          const y1 = Math.min(img.height, Math.max(parts[1], parts[3]))
          if (x1 - x0 >= 2 && y1 - y0 >= 2) img = cropImage(img, x0, y0, x1, y1)
        }
      }
      if (a.trim === true) img = trimBackground(img)

      // 网格尺寸：给了就按给的，没给就按原图比例
      // X 和 Z 各有 192 格，Y 有 128 格。
      // 图片沿 X 展开、竖在 Y 上，所以：宽最多 192，高最多 128。
      const maxDim = 192
      let cols = Math.floor(a.cols || 0)
      let rows = Math.floor(a.rows || 0)
      if (!cols && !rows) {
        cols = Math.min(maxDim, Math.round(img.width / 8))
        rows = Math.max(1, Math.round(cols * img.height / img.width))
      } else if (!rows) {
        rows = Math.max(1, Math.round(cols * img.height / img.width))
      } else if (!cols) {
        cols = Math.max(1, Math.round(rows * img.width / img.height))
      }
      cols = Math.min(192, Math.max(1, cols))
      rows = Math.min(128, Math.max(1, rows))   // 世界 Y 只有 128 格

      const grid = sampleToGrid(img, cols, rows, CUBE_PALETTE)
      const commands = gridToCommands(grid, {
        x: a.x != null ? a.x : 60,
        z: a.z != null ? a.z : 60,
        baseY: a.baseY != null ? a.baseY : 0,
        scale: a.scale != null ? a.scale : 1,
        axis: a.axis,
        flipX: a.flipX,
        flipY: a.flipY,
      })
      if (!commands) return { ok: false, error: 'empty grid' }

      const result = await runOne('build', {
        commands,
        buildId: a.buildId || 'image',
        saveAs: a.saveAs || null,
      }, exec && exec.signal)

      return {
        ok: result.ok,
        format,
        image: { width: img.width, height: img.height },
        grid: { cols, rows },
        scale: a.scale != null ? a.scale : 1,
        commands: commands.split('\n').length,
        result,
      }
    },
  })

  const disposeBlueprint = ctx.tools.register({
    name: 'voxel_blueprint_remove',
    description:
      'Delete blueprints from the warehouse. Pass name to remove one, or all:true to clear '
      + 'the whole blueprint warehouse. Use this to clean up test builds or stale drafts '
      + 'so the warehouse stays useful for later sessions. Deleting a blueprint does not '
      + 'touch the world; it only removes the saved copy.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact blueprint name from voxel_query blueprints[]' },
        all: { type: 'boolean', description: 'Set true to remove every blueprint' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const payload = {}
      if (a.all === true) payload.all = true
      if (a.name) payload.name = String(a.name)
      if (!payload.all && !payload.name) return { error: 'pass name, or all:true' }
      return runOne('blueprintRemove', payload, exec && exec.signal)
    },
  })

  // 32 色，和引擎 MATERIALS 一致（顺序不能变）
  const CUBE_PALETTE = [
    [0xe6, 0x2e, 0x33], //  0 红
    [0xf2, 0xc7, 0x1a], //  1 黄
    [0x29, 0x8c, 0xf2], //  2 蓝
    [0xf0, 0xf0, 0xea], //  3 白
    [0xf2, 0x7a, 0x1a], //  4 橙
    [0x33, 0xb8, 0x57], //  5 绿
    [0xf7, 0x9e, 0x9e], //  6 浅红
    [0xfa, 0xe6, 0x8c], //  7 浅黄
    [0x99, 0xc7, 0xfa], //  8 浅蓝
    [0xa6, 0xe6, 0xad], //  9 浅绿
    [0x9e, 0x1a, 0x1f], // 10 深红
    [0xad, 0x85, 0x0a], // 11 深黄
    [0x0d, 0x29, 0x6b], // 12 深蓝
    [0x0f, 0x52, 0x24], // 13 深绿
    [0xd1, 0xae, 0x80], // 14 浅棕
    [0x73, 0x4d, 0x29], // 15 棕
    [0x1f, 0x7a, 0x6b], // 16 深绿松石
    [0x61, 0x61, 0x66], // 17 深灰
    [0x1a, 0x1a, 0x1f], // 18 黑
    [0xd9, 0x8c, 0xcc], // 19 粉
    [0x26, 0xa6, 0xad], // 20 青
    [0x73, 0x47, 0xa6], // 21 紫
    [0x85, 0x8c, 0x38], // 22 橄榄
    [0xe0, 0xb8, 0x9e], // 23 肤色
    [0x2d, 0x9e, 0x8f], // 24 蓝绿
    [0x1f, 0x6f, 0x8b], // 25 孔雀蓝
    [0xc7, 0x3e, 0x2e], // 26 朱红
    [0xc9, 0x4f, 0x7c], // 27 玫红
    [0x6b, 0xa3, 0x3c], // 28 草绿
    [0x7a, 0x2e, 0x3a], // 29 酒红
    [0x6b, 0x7a, 0x8f], // 30 蓝灰
    [0xe8, 0xdc, 0xc0], // 31 暖白
    // 32~38 质感材质。颜色只是「不反光时的底色」，观感靠引擎的
    // uMatRough / uMatMetal 高光。顺序必须和引擎 MATERIALS 一致。
    //
    // 【这张表曾经错位过】
    // 老版本把 32 写成磨砂玻璃、又没有 38，而引擎里 32 是玻璃、38 才是磨砂玻璃。
    // 结果：图片里匹配到 32 的区域，用的是磨砂玻璃的 RGB 去画，
    // 引擎却按玻璃渲染 —— 颜色和观感两头都不对，38 永远匹配不到。
    // 改这里必须对着 static/voxel-terrain.js 的 MATERIALS 逐行核。
    [0xa8, 0xd4, 0xe0], // 32 玻璃（半透明 alpha 0.42）
    [0xcc, 0xdd, 0xff], // 33 白瓷（冷瓷白，避免和 3 号白撞色）
    [0xd4, 0xaf, 0x37], // 34 金
    [0xc8, 0xcc, 0xd0], // 35 银
    [0xb8, 0x73, 0x33], // 36 铜
    [0x2a, 0x2a, 0x30], // 37 抛光石
    [0xcf, 0xe0, 0xe8], // 38 磨砂玻璃（半透明 alpha 0.62）
  ]

  /**
   * 把颜色网格转成 voxel_build 的指令文本。
   *
   * 【为什么要合并连续同色】
   * 24x32 的图逐格写就是 768 条 box 指令，光文本就 2 万字符。
   * 但实际图里大片同色（背景、额头），按行合并成长条之后
   * 通常只剩 200~300 条 —— 传输量和解析量都降一个数量级。
   *
   * @param {number[][]} grid   rows 行 x cols 列 的材质索引
   * @param {object} opt
   *   x, z     左下角（格子中心）
   *   baseY    从哪一层开始（默认 0）
   *   axis     'x' 表示画面沿 X 展开、贴在 Z 平面上；'z' 反之
   *   scale    每格几块（1 = 一格一块，方块世界的最小粒度）
   *   flipX    左右翻转
   *   flipY    上下翻转（图片 y 向下，世界 y 向上，通常要翻）
   */
  function gridToCommands(grid, opt) {
    const rows = grid.length
    const cols = grid[0] ? grid[0].length : 0
    if (!rows || !cols) return ''
    const o = opt || {}
    const scale = Math.max(1, Math.floor(o.scale || 1))
    const baseX = Math.floor(o.x || 0)
    const baseZ = Math.floor(o.z || 0)
    const baseY = Math.floor(o.baseY || 0)
    const axis = o.axis === 'z' ? 'z' : 'x'
    const flipX = o.flipX === true
    const flipY = o.flipY !== false // 默认翻转：图片从上到下，世界从下到上

    const lines = []
    for (let ry = 0; ry < rows; ry++) {
      // 图片第 0 行在最上面；世界 y 向上，所以默认把 ry 倒过来
      const wy = flipY ? (rows - 1 - ry) : ry
      let runStart = 0
      let runMat = grid[ry][0]
      const flush = (from, to, mat) => {
        if (to <= from) return
        const len = (to - from) * scale
        // 【画面是一个竖直的平面】
        // 沿 X 展开时：x 随列走，y 随行走（向上），z 固定在一个平面上。
        // 之前写成 z 也跟着行走，结果整幅画是斜的。
        const ly = baseY + wy * scale
        if (axis === 'x') {
          const cx = baseX + (flipX ? (cols - to) : from) * scale
          lines.push('box ' + cx + ' ' + ly + ' ' + baseZ + ' '
            + len + ' ' + scale + ' ' + scale + ' ' + mat)
        } else {
          const cz = baseZ + (flipX ? (cols - to) : from) * scale
          lines.push('box ' + baseX + ' ' + ly + ' ' + cz + ' '
            + scale + ' ' + scale + ' ' + len + ' ' + mat)
        }
      }
      for (let rx = 1; rx <= cols; rx++) {
        const m = rx < cols ? grid[ry][rx] : -1
        if (m !== runMat) {
          flush(runStart, rx, runMat)
          runStart = rx
          runMat = m
        }
      }
    }
    return lines.join('\n')
  }

  /**
   * 按像素矩形裁剪。返回新的 {width,height,data}。
   */
  function cropImage(img, x0, y0, x1, y1) {
    const w = x1 - x0
    const h = y1 - y0
    const out = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = ((y + y0) * img.width + (x + x0)) * 3
        const di = (y * w + x) * 3
        out[di] = img.data[si]
        out[di + 1] = img.data[si + 1]
        out[di + 2] = img.data[si + 2]
      }
    }
    return { width: w, height: h, data: out }
  }

  /**
   * 自动裁掉四周的「背景色」边。
   *
   * 判据：一行/一列里超过 85% 的像素都在浅色范围（亮度 > 150 且接近中性灰/白）
   * 就从外往里吃掉。照片拍一块装框的画时，木框和桌面正好符合这个特征。
   *
   * 只从【外侧】吃，吃到第一行有内容就停 —— 不做内部挖空，
   * 因为画面里本来就有大片白色（原图顶部魔方还没拼满）。
   */
  function trimBackground(img) {
    const W = img.width
    const H = img.height
    const bright = (i) => {
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2]
      const lum = (r + g + b) / 3
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
      return lum > 150 && (mx - mn) < 40
    }
    const rowIsBg = (y) => {
      let n = 0
      for (let x = 0; x < W; x++) if (bright((y * W + x) * 3)) n++
      return n > W * 0.85
    }
    const colIsBg = (x) => {
      let n = 0
      for (let y = 0; y < H; y++) if (bright((y * W + x) * 3)) n++
      return n > H * 0.85
    }
    let top = 0
    let bottom = H - 1
    let left = 0
    let right = W - 1
    while (top < bottom && rowIsBg(top)) top++
    while (bottom > top && rowIsBg(bottom)) bottom--
    while (left < right && colIsBg(left)) left++
    while (right > left && colIsBg(right)) right--
    // 至少留一半，否则说明判断失准，不要裁
    if ((bottom - top) < H * 0.5 || (right - left) < W * 0.5) return img
    return cropImage(img, left, top, right + 1, bottom + 1)
  }

  const disposeMerge = ctx.tools.register({
    name: 'voxel_merge',
    description:
      'Merge several separate buildings into one solid unit. Call this after building '
      + 'something in multiple steps, so the whole thing moves/rotates/gets saved as one. '
      + 'Pass ids (from voxel_query buildings[]) and optional targetId. '
      + 'Only rewrites ownership; no voxels are moved or changed. '
      + 'After merging, demolishing it saves one blueprint of the whole structure.',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Building ids to merge, from voxel_query buildings[]',
        },
        targetId: {
          type: 'string',
          description: 'Name for the merged unit. Omit to auto-name (整体-001, 整体-002 ...).',
        },
        saveName: {
          type: 'string',
          description:
            'Also save the merged unit into the blueprint warehouse under this name. '
            + 'Same behaviour as the 「固化」 button in the UI: merge and archive in one step. '
            + 'Omit if you only want to merge without archiving.',
        },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const ids = Array.isArray(a.ids) ? a.ids.map(String) : []
      if (!ids.length) return { ok: false, error: 'ids required' }
      return runOne('merge', {
        ids,
        targetId: a.targetId ? String(a.targetId) : null,
        saveName: a.saveName ? String(a.saveName) : null,
      }, exec && exec.signal)
    },
  })

  // 等比缩放一栋建筑。
  //
  // 用途：先用大尺寸打印拿到高细节，再缩小摆进场景。缩小用众数合并，
  // 不是取平均 —— 平均会把描边混成调色板里没有的中间色，再匹配错材质。
  const disposeResize = ctx.tools.register({
    name: 'voxel_resize',
    description:
      'Scale ONE building uniformly on all three axes. factor < 1 shrinks, > 1 grows. '
      + 'Merging uses the most common material per group (not an average), so colours do not '
      + 'drift and thin edges survive. Typical use: print an image at a large size to capture '
      + 'detail, then shrink the result to fit the scene. The building keeps its anchor corner. '
      + 'Get ids from voxel_query buildings[].',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
        factor: {
          type: 'number',
          description: 'Scale factor applied to X, Y and Z. 0.5 = half size, 2 = double. Must be > 0.',
        },
      },
      required: ['id', 'factor'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      const f = Number(a.factor)
      if (!Number.isFinite(f) || f <= 0) return { ok: false, error: 'factor must be a positive number' }
      return runOne('resize', { id, factor: f }, exec && exec.signal)
    },
  })

  // 镜像一栋建筑：以自身包围盒的边为镜面，把已建的一半翻到对面去。
  //
  // 【和旧行为的区别，别照旧的理解用】
  // 旧版绕「包围盒中心」翻 —— 对一整块实心楼，结果就是原样；对半栋楼，
  // 也只是把它翻进自己的范围里，补不出另一半。现在的语义是「建一半，补全」：
  // 镜子立在包围盒的 +X/+Z 边外侧，原形保留，对面补出一份。
  // 所以翻之前请先确认：这栋楼只是【半边】，翻完就会变成完整的一栋。
  const disposeMirror = ctx.tools.register({
    name: 'voxel_mirror',
    description:
      'Mirror ONE building across the edge of its own bounding box, on the X or Z axis: '
      + 'the existing shape stays and a mirrored copy is added on the far side of that edge. '
      + 'Use it to finish a symmetric structure from ONE half — build the left half, mirror on x, '
      + 'and the right half appears. The result is about twice as wide, so keep the original '
      + 'to a half. Common targets: boats, arches, cathedral facades, paired towers. '
      + 'Anchors/rotation bookkeeping is preserved. Get ids from voxel_query buildings[]. '
      + 'Returns from/to sizes and how many blocks were added.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
        axis: { type: 'string', enum: ['x', 'z'], description: 'Axis the mirror plane is perpendicular to' },
        side: {
          type: 'string',
          enum: ['+', '-'],
          description: 'Which edge the mirror stands on: "+" (default) = the +X/+Z edge '
            + '(copy appears to the right/behind), "-" = the -X/-Z edge.',
        },
      },
      required: ['id', 'axis'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      const axis = String(a.axis || 'x').toLowerCase()
      if (axis !== 'x' && axis !== 'z') return { ok: false, error: 'axis must be x or z' }
      const side = a.side === '-' ? '-' : '+'
      return runOne('mirror', { id, axis, side }, exec && exec.signal)
    },
  })

  const disposeReadBuilding = ctx.tools.register({
    name: 'voxel_read_building',
    description:
      'Read one building as a list of cells in local coordinates. Returns size [w,h,d], the '
      + 'anchor corner, and cells [[x,y,z,packed],...] where packed = material | (glow << 6); '
      // 位宽说明必须和引擎一致：setVoxel 里是 stored = colorIdx | (g << 6)，
      // matOf() 是 & 63。旧文档写的 << 5 / & 31 是 24 色时代的残留，
      // AI 照着解会把材质号和发光档全算错。
      + 'material = packed & 63 (0-38), glow = packed >> 6 (0-7). Use this when you need to know the '
      + "building's exact shape or to regenerate it at another size.",
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Building id from voxel_query buildings[]' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const id = String(a.id || '').trim()
      if (!id) return { ok: false, error: 'id required' }
      return runOne('readBuilding', { id }, exec && exec.signal)
    },
  })

  const disposeMacro = ctx.tools.register({
    name: 'voxel_macro',
    description:
      'Manage the macro warehouse: reusable parameterized building elements. '
      + 'action="save" stores a template with {placeholders}; action="list" shows the catalogue; '
      + 'action="run" builds one with optional parameter overrides. '
      + 'A macro is a template string like "box {x} 0 {z} 12 1 12 2" plus default params {x:96, z:96}. '
      + 'Running with different params reuses the same geometry at a new place or size. '
      + 'Reuse what earlier sessions stored before writing your own.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'list', 'run'], description: 'Operation' },
        name: { type: 'string', description: 'Macro name (Chinese is fine), required for save/run' },
        template: { type: 'string', description: 'Command template with {placeholders}, for save' },
        params: { type: 'object', description: 'Default params for save, or overrides for run' },
        desc: { type: 'string', description: 'One-line description, for save' },
        buildId: { type: 'string', description: 'Optional group id when running' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      const act = String(a.action || 'list')
      if (act === 'save') {
        return runOne('macroSave', {
          name: String(a.name || ''),
          template: String(a.template || ''),
          params: a.params || {},
          desc: String(a.desc || ''),
        }, exec && exec.signal)
      }
      if (act === 'run') {
        return runOne('macroRun', {
          name: String(a.name || ''),
          params: a.params || null,
          buildId: a.buildId || null,
        }, exec && exec.signal)
      }
      // list
      return runOne('catalog', {}, exec && exec.signal)
    },
  })

  const disposeRate = ctx.tools.register({
    name: 'voxel_rate',
    description:
      'Set how fast blocks grow. perFrame = blocks added each animation frame. '
      + 'At 60fps: 2 = 120 blocks/s (each block visibly placed, good for demos); '
      + '60 = 3600 blocks/s (default, looks instant). '
      + 'Blocks always grow one batch per frame; voxel_build never pops a whole building at once.',
    parameters: {
      type: 'object',
      properties: {
        perFrame: { type: 'number', description: 'Blocks per animation frame, 1 to 2000' },
      },
      required: ['perFrame'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('rate', { perFrame: Number(a.perFrame) }, exec && exec.signal)
    },
  })

  // 世界天气 / 日月 / 海面 / 地形 —— 一个工具，四个语义参数。
  // 为什么不拆成四个工具：每个工具定义都要常驻上下文，拆开就是四份 schema。
  // 合一个，语义还更清楚（鱼说「天晴」比说「humidPos=10」自然）。
  // 为什么不做成暗号：暗号只在鱼自己想动的时候才动；而「下雨太烦了」是用户说的，
  // 那种时候鱼必须能听懂并真的去做，只有工具做得到。
  const disposeWorld = ctx.tools.register({
    name: 'voxel_world',
    description:
      'Change the world\'s weather, time of day, sea state and which terrain layers are shown. '
      + 'All four are optional; pass only what you want to change. '
      + 'sky: 晴 clear | 阴 overcast | 雨 rain | 雪 snow | 雾 fog | 雷雨 thunderstorm. '
      + 'timeOfDay: 清晨 dawn | 上午 morning | 中午 noon | 下午 afternoon | 黄昏 dusk | 夜晚 night, '
      + 'or a number 0-100 (0 = deep night, 50 = noon). '
      + 'sea: 0 (glassy) to 100 (storm surge). '
      + 'terrain: 全部 all | 方块 voxel continent only | 海洋 ocean only | 草原 grassland only | 无 none. '
      + 'The engine simulates weather physically from temperature + humidity, so 晴 does not force the sky instantly: '
      + 'it dries the air and clears the clouds and the rain fades over the next ten or so seconds. '
      + 'That is intended — it looks like the weather turning, not a switch.',
    parameters: {
      type: 'object',
      properties: {
        sky: {
          type: 'string',
          enum: ['晴', '阴', '雨', '雪', '雾', '雷雨'],
          description: 'Weather to head towards',
        },
        timeOfDay: {
          description: '清晨 / 上午 / 中午 / 下午 / 黄昏 / 夜晚, or a number 0-100',
        },
        sea: { type: 'number', description: 'Wave height 0-100' },
        terrain: {
          type: 'string',
          enum: ['全部', '方块', '海洋', '草原', '无'],
          description: 'Which layers to show',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('world', {
        sky: a.sky ? String(a.sky) : null,
        timeOfDay: a.timeOfDay === undefined ? null : a.timeOfDay,
        sea: a.sea === undefined ? null : Number(a.sea),
        terrain: a.terrain ? String(a.terrain) : null,
      }, exec && exec.signal)
    },
  })

  const disposeGame = ctx.tools.register({
    name: 'bomber_snail_play',
    description:
      'Play the ORIGINAL Phaser Bomberman running inside the sandbox world. '
      + 'This is a GRID game: 18 cols x 6 rows, one tile = 80px, the character walks at 150px/s, '
      + 'so ONE TILE TAKES 533ms. That number matters everywhere below.'
      + '\n--- state ---\n'
      + 'act="state" returns plain text with these sections:\n'
      + '  [player]    cell (col,row)  pixel (px,py)  deviation (dx,dy) aligned|not-aligned  facing  speed  powers\n'
      + '  [stage]     stage number, lives, score, time left\n'
      + '  [enemies]   kind(col,row) facing moving|idle   (speed/reward printed once per kind, not每enemy)\n'
      + '  [bombs]     (col,row) remaining Ns ; plus a line "am I in blast range: yes|no"\n'
      + '  [targets]   door (col,row) revealed|under-brick ; power-up (col,row)\n'
      + '  [map 9x9]   rows centred on you, row-major: grid[0][0] is (col-4, row-4), grid[4][4] is you\n'
      + '\n--- GRID LEGEND (memorise; this is the #1 source of bugs) ---\n'
      + '  .        empty, walkable\n'
      + '  *        you\n'
      + '  #        brick      NOT walkable, destroyed by a blast\n'
      + '  hard-wall NOT walkable, never destroyed\n'
      + '  D        door       NOT walkable until revealed; before that the cell is a brick\n'
      + '  +        power-up   walkable, picks it up\n'
      + '  X        bomb       NOT walkable unless you hold the bomb-pass power-up\n'
      + '  b/o/E    enemy      NOT walkable, touching one kills you\n'
      + '  (space)  OUT OF BOUNDS - NOT walkable. Never treat it as empty ground.\n'
      + '\n--- do (the action call) ---\n'
      + '{act:"do", move:"right", tiles:2}            walk 2 tiles right\n'
      + '{act:"do", move:"down", tiles:1, fire:true}  walk 1 tile down AND drop a bomb\n'
      + '{act:"do", move:"up"}                       walk 1 tile (tiles defaults to 1)\n'
      + 'Returns {ok, moved, from, to, blocked?, blockedAt?, bomb?, did}. '
      + 'If moved < tiles a wall stopped you and blocked:true says so, and blockedAt names the cell '
      + 'that blocked you - you never have to infer a block from an unchanged coordinate.\n'
      + 'Movement is GRID-BASED: one call moves you cell by cell and always lands exactly on a cell '
      + 'centre. You cannot get stuck between two cells, and "moved:0" always means the target cell '
      + 'really is not walkable (see the around/legend above).\n'
      + '\n--- other acts ---\n'
      + 'act="start"   enter stage 1 from the menu.\n'
      + 'act="runBot"  name="x.js" tick=600 - loads a strategy from static/games/scripts/ and runs it '
      + 'inside the page. tick MUST be > 533 or the character never finishes a tile and the grid '
      + 'coordinate never changes (looks like "not moving").\n'
      + 'act="botLog"  recent ticks.  act="botSummary"  scored summary.  act="stopBot"  stop.\n'
      + '\n--- rules ---\n'
      + 'Bomb fuse 3s; blast reaches 2 tiles in each direction and stops at bricks; '
      + 'post-place cooldown about 1s. Clear every enemy, then step on the revealed door. '
      + 'You do not need to open the game yourself - act="state" opens it.',
    parameters: {
      type: 'object',
      properties: {
        act: {
          type: 'string',
          enum: ['state', 'start', 'pad', 'do', 'combo', 'runBot', 'stopBot', 'botLog', 'botSummary'],
          description:
            'state = read the board. '
            + 'do = move and/or place a bomb. '
            + 'bombThenRun = place a bomb AND immediately retreat 2 tiles in one call '
            + '(prefer this over do+fire: you only get one command every few seconds, '
            + 'and a fuse is 8 seconds, so splitting place-and-flee into two calls gets you killed). '
            + 'explode = detonate. reset = restart.',
        },
        move: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Direction to step one tile, for act="do"',
        },
        fire: {
          type: 'boolean',
          description: 'For act="do": place a bomb on the current tile',
        },
        moves: {
          type: 'array',
          items: { type: 'string' },
          description:
            'For act="combo": a sequence of atomic steps executed in ONE call. '
            + 'Each step is "move:up|down|left|right", "bomb", "explode", or "wait:MS". '
            + 'Use this for chain plays — e.g. ["move:up","bomb","move:down","move:down","bomb","move:left"] '
            + 'places two bombs and retreats in one round trip, which is the only way to outrun the fuse.',
        },
        name: {
          type: 'string',
          description:
            'For act="runBot": the strategy file name under static/games/scripts/, e.g. "bot-live.js". '
            + 'Use "inline" to reuse whatever strategy is already loaded in the page.',
        },
        files: {
          type: 'string',
          description:
            'For act="runBot": comma-separated script list loaded IN ORDER, the LAST one must set '
            + 'window.__bomberDecide. Lets you split engine/skills/bot into separate files. '
            + 'Example: files="scripts/bm-engine.js,scripts/bm-skills.js,scripts/bomber-main.js". '
            + 'A path containing "/" is taken as-is; otherwise "scripts/" is prepended.',
        },
        tick: {
          type: 'number',
          description: 'For act="runBot": decision interval in ms. MUST be > 533 (one tile of walking at 150px/s over an 80px grid). '
            + 'Below that the character never finishes a tile and the grid coordinate never changes — looks like "not moving". '
            + 'Default 600.',
        cmd: {
          type: 'string',
          enum: ['hold', 'release', 'press', 'state'],
          description: 'For act="pad": the gamepad action. '
            + 'hold = press and KEEP HOLDING a direction (like holding a d-pad key) until you send release or another hold. '
            + 'release = let go of everything. '
            + 'press = tap a button once (button:"bomb"). '
            + 'state = read what the pad is holding plus your real pixel position. '
            + 'Unlike act="do" with tiles, the pad makes NO promise about landing exactly on a cell — '
            + 'the character just walks while held, and you read the result afterwards.',
        },
        dir: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'For act="pad" cmd="hold": which direction to keep holding.',
        },
        button: {
          type: 'string',
          enum: ['bomb'],
          description: 'For act="pad" cmd="press": which button to tap. Only "bomb" exists today.',
        },
        },
        tiles: {
          type: 'number',
          description: 'For act="do": how many TILES to walk (default 1, max 20). '
            + 'This is the unit the AI thinks in — the character walks one 80px tile per 533ms, '
            + 'and the call returns as soon as that many tiles are covered, or earlier if a wall stops it. '
            + 'Result includes moved / from / to / blocked. '
            + 'Example: {act:"do", move:"right", tiles:3}',
        },
        hold: {
          type: 'number',
          description: 'Legacy alias for tiles, in milliseconds (one tile = 533ms). Prefer "tiles".',
        },
        ms: {
          type: 'number',
          description: 'Alias of hold.',
        },
      },
      required: ['act'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('game', {
        act: String(a.act || 'state'),
        move: a.move ? String(a.move) : null,
        fire: !!a.fire,
        // tiles / hold / ms 必须一起转发 —— 之前漏了这三个，
        // 客户端永远收到 undefined，于是 tiles 兜底成 1：
        // 每调用一次只走一格，而且因为 moved===tiles 还被判为"走满"，连 blocked 都不报。
        tiles: a.tiles === undefined ? null : Number(a.tiles),
        hold: a.hold === undefined ? null : Number(a.hold),
        ms: a.ms === undefined ? null : Number(a.ms),
        // pad 手柄：cmd/dir/button 也必须转发，理由同上
        cmd: a.cmd ? String(a.cmd) : null,
        dir: a.dir ? String(a.dir) : null,
        button: a.button ? String(a.button) : null,
        moves: Array.isArray(a.moves) ? a.moves.map(String) : null,
        name: a.name ? String(a.name) : null,
        files: a.files ? String(a.files) : null,
        tick: a.tick === undefined ? null : Number(a.tick),
      }, exec && exec.signal)
    },
  })

  const SCRIPTS_DIR = resolve(GAMES, 'scripts')
  const SCRIPT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}\.js$/

  const disposeScriptWrite = ctx.tools.register({
    name: 'bomber_snail_write_bot',
    description:
      'Save a JavaScript bot script (a "snail") for the sandbox Bomberman game. '
      + 'The script MUST set window.__bomberDecide = function(st) which receives the current '
      + 'board state (an object; see scripts/STATE-SCHEMA.md for the fields) and returns an action: '
      + '{dir:"up"|"down"|"left"|"right"} to walk, add bomb:true to also drop a bomb, or null to stand still. '
      + 'Example: window.__bomberDecide = function(st){ return {dir:"right"}; }. '
      + 'Only files under static/games/scripts/ can be written; name must match [a-z0-9][a-z0-9_-]{0,31}.js. '
      + 'After writing, run it in the real browser with bomber_snail_play act="runBot" name=<name>. '
      + 'Use this to iterate: read the board, write a strategy, run it in the browser, read the result, improve it.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name, e.g. "bot1.js"' },
        code: { type: 'string', description: 'Full JavaScript source of the bot' },
      },
      required: ['name', 'code'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      const a = args || {}
      const name = String(a.name || '')
      const code = String(a.code || '')
      if (!SCRIPT_NAME.test(name)) {
        return { ok: false, error: 'name must match [a-z0-9][a-z0-9_-]{0,31}.js' }
      }
      if (!code.trim()) return { ok: false, error: 'code is empty' }
      try {
        mkdirSync(SCRIPTS_DIR, { recursive: true })
        const target = resolve(SCRIPTS_DIR, name)
        if (!target.startsWith(resolve(SCRIPTS_DIR))) {
          return { ok: false, error: 'path escapes scripts dir' }
        }
        writeFileSync(target, code, 'utf8')
        return { ok: true, name, bytes: Buffer.byteLength(code, 'utf8'), path: 'static/games/scripts/' + name }
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) }
      }
    },
  })

  const disposeScriptList = ctx.tools.register({
    name: 'bomber_snail_list_bots',
    description: 'List the bot scripts saved under static/games/scripts/ (name, size, modified time).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute() {
      try {
        const names = readdirSync(SCRIPTS_DIR).filter((n) => n.endsWith('.js')).sort()
        const items = names.map((n) => {
          const st = statSync(resolve(SCRIPTS_DIR, n))
          return { name: n, bytes: st.size, mtime: st.mtime.toISOString() }
        })
        return { ok: true, count: items.length, scripts: items }
      } catch (error) {
        return { ok: true, count: 0, scripts: [], note: 'scripts dir not created yet' }
      }
    },
  })

  const disposeTest = ctx.tools.register({
    name: 'bomber_snail_run_headless_game',
    description:
      'DEPRECATED. Do NOT use this for validating a bot: the old headless simulator (sim.mjs) '
      + 'was a hand-written approximation of the Phaser rules that did not match the real game — '
      + 'bots that scored fine in it were actually broken in the real browser game. '
      + 'The only trustworthy verification loop is the real browser: '
      + 'bomber_snail_write_bot to write a bot, then bomber_snail_play act="runBot" name=<bot>, '
      + 'then bomber_snail_play act="botSummary"/"botLog" for the real score and stuck state.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Ignored (kept for compatibility)' },
        steps: { type: 'number', description: 'Ignored (kept for compatibility)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args) {
      return {
        ok: false,
        deprecated: true,
        error: 'headless 仿真已废弃：它是一套手写的假规则，和真实 Phaser 游戏对不上，跑出的分数/卡死不可信。',
        hint: '请改用真跑验证：bomber_snail_write_bot 写脚本 → bomber_snail_play act="runBot" name=<脚本> → act="botSummary"/"botLog" 看真实分数与卡死。',
      }
    },
  })

  const disposeScene = ctx.tools.register({
    name: 'voxel_scene',
    description:
      'Build a built-in scene (pavilion / boat) with the CORRECT internal coordinates and per-frame growth. '
      + 'Use this instead of voxel_build box commands for these two scenes: their shapes use relative offsets '
      + 'that adapt to the current cell size, so hand-computed coordinates come out wrong. '
      + 'Blocks grow one batch per frame exactly like voxel_build.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', enum: ['pavilion', 'boat'], description: 'Which built-in scene' },
        x: { type: 'number', description: 'Centre cell X (default: world centre)' },
        z: { type: 'number', description: 'Centre cell Z (default: world centre)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('scene', { name: a.name, x: a.x, z: a.z }, exec && exec.signal)
    },
  })

  const disposeRotate = ctx.tools.register({
    name: 'voxel_rotate',
    description:
      'Rotate ONE building around its own vertical axis. The world and the camera do not move; '
      + 'only that building turns. Angles snap to 90/180/270 (blocky worlds cannot rotate freely '
      + 'without leaving gaps in the grid, so 90-degree steps are the only clean option). '
      + 'This is a pure view transform: block coordinates are untouched, so rotation is reversible '
      + 'and costs no building blocks. Call voxel_query for building ids.',
    parameters: {
      type: 'object',
      properties: {
        building: { type: 'string', description: 'Building id, as listed by voxel_query / voxel_catalog' },
        degrees: { type: 'number', description: 'Target angle; snapped to the nearest multiple of 90' },
      },
      required: ['building', 'degrees'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('rotate', { building: String(a.building || ''), degrees: Number(a.degrees) }, exec && exec.signal)
    },
  })

  const disposeMove = ctx.tools.register({
    name: 'voxel_move',
    description:
      'Move ONE building across the ground by (dx, dz) cells. Only that building moves; '
      + 'the world, the camera and every other building stay put. '
      + '1 cell = 0.5 m, so dx=20 means 10 metres. '
      + 'Block coordinates are rewritten, so moving is permanent and costs no blocks. '
      + 'If any cell of the building would leave the world, the whole move is refused '
      + '(half a building moved is worse than none). '
      + 'Call voxel_query for building ids.',
    parameters: {
      type: 'object',
      properties: {
        building: { type: 'string', description: 'Building id from voxel_query' },
        dx: { type: 'number', description: 'Cells to move along X (may be negative)' },
        dz: { type: 'number', description: 'Cells to move along Z (may be negative)' },
        check: { type: 'boolean', description: 'Only test whether the move is possible; do not move' },
      },
      required: ['building', 'dx', 'dz'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('move', {
        building: String(a.building || ''),
        dx: Number(a.dx) || 0,
        dz: Number(a.dz) || 0,
        check: a.check === true,
      }, exec && exec.signal)
    },
  })

  const disposeCatalog = ctx.tools.register({
    name: 'voxel_catalog',
    description:
      'Browse the blueprint and macro warehouses WITHOUT spending tokens on full templates. '
      + 'With no arguments: returns the macro catalogue as names + one-line descriptions + parameter names only '
      + '(about 20 characters per macro), plus blueprint names. '
      + 'Pass name to fetch one macro\'s full template. '
      + 'Use this before building: reuse what earlier sessions left behind instead of rebuilding it.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Macro name; omit for the whole catalogue' },
        detail: { type: 'boolean', description: 'Include every template (expensive; prefer fetching one name)' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      const a = args || {}
      return runOne('catalog', { name: a.name || null, detail: a.detail === true }, exec && exec.signal)
    },
  })

  // ============================================================
  //  只回结论的查询类工具（2026-12-04）
  // ============================================================
  // 引擎早就算得出来，但一直没注册成工具 —— AI 根本调不到，
  // 只能退回 voxel_read_building 去搬全部坐标（2897 块 = 10,072 token）。
  // 这几个加起来不到 200 行，把「检查比建造还贵」这件事直接消掉了。
  const 简单工具 = (name, description, properties, op, 映射) => ctx.tools.register({
    name,
    description,
    parameters: { type: 'object', properties, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) { return [{ type: 'text', text: JSON.stringify(value) }] },
    },
    async execute(args, exec) {
      const a = args || {}
      const payload = typeof 映射 === 'function' ? 映射(a) : { ...a }
      return runOne(op, payload, exec && exec.signal)
    },
  })

  const disposeAnalyze = 简单工具('voxel_analyze',
    'Check a building WITHOUT moving its geometry out of the engine. Returns only conclusions, '
    + 'so the cost does NOT grow with building size (2897 blocks costs about the same as 300). '
    + 'Default items: 接地/悬空/色数/高宽比. Pass 项 to pick: '
    + '["接地","悬空","色数","高宽比","对称","可进入","层净高","轮廓","露出面"]. '
    + '"轮廓" gives per-layer width/depth — the cheap substitute for looking at a picture. '
    + 'Use this instead of voxel_read_building when you only want to know if it came out right.',
    {
      id: { type: 'string', description: 'Building id from voxel_query or voxel_build' },
      项: { type: 'array', items: { type: 'string' }, description: 'Optional list of checks; omit for the default four' },
    },
    'analyze',
    (a) => ({ id: a.id, 项: a.项 || null }))

  const disposeDelta = 简单工具('voxel_delta',
    'What changed since the last call: {"栋名":{"add":N,"warn":[...]}}. Pull-based (cleared after reading). '
    + 'Returns {} when nothing changed. Cost is constant regardless of how many buildings exist — '
    + 'use this instead of voxel_query to confirm a build. "warn" carries the automatic self-check.',
    {},
    'delta')

  const disposeSites = 简单工具('voxel_sites',
    'Find empty ground for a new building. Returns a few coordinates, not the building list, '
    + 'so the cost does not grow with the number of buildings. Respects spacing around existing ones.',
    {
      宽: { type: 'number', description: 'Required width in cells' },
      深: { type: 'number', description: 'Required depth (defaults to 宽)' },
      间距: { type: 'number', description: 'Gap to keep from neighbours (default 8)' },
      数量: { type: 'number', description: 'How many sites to return (default 3, max 20)' },
    },
    'sites')

  const disposeSolve = 简单工具('voxel_solve',
    'Place a blueprint (or a sized building) at the best free spot and build it. '
    + 'Tries the requested corner first, then searches outward. No guessing coordinates, no retry on collision.',
    {
      名字: { type: 'string', description: 'Blueprint name (from voxel_query blueprints). Omit to place a sized box.' },
      宽: { type: 'number' }, 高: { type: 'number' }, 深: { type: 'number' },
      在X: { type: 'number', description: 'Preferred X corner' },
      在Z: { type: 'number', description: 'Preferred Z corner' },
      间距: { type: 'number', description: 'Gap to keep (default 4)' },
      buildId: { type: 'string' },
    },
    'solve')

  const disposeSimilar = 简单工具('voxel_similar',
    'Before building something, ask whether the warehouse already has nearly the same thing. '
    + 'Compares overall proportions only (not materials), returns names + scores. '
    + 'Cheaper than writing a few hundred tokens of commands you then throw away.',
    {
      宽: { type: 'number' }, 高: { type: 'number' }, 深: { type: 'number' },
      目标: { type: 'object', description: 'Alternative to 宽/高/深: an object {宽,高,深}' },
      阈值: { type: 'number', description: 'Minimum similarity 0..1 (default 0.75)' },
      数量: { type: 'number', description: 'How many matches (default 3)' },
    },
    'similar')

  const disposeBlock = 简单工具('voxel_block',
    'Lay out a whole neighbourhood in ONE call instead of placing houses one by one: '
    + 'walls + overhanging roof + a 4-high door per plot, heights varied by a coordinate hash '
    + '(deterministic — the same params always give the same block). Skips plots that are already occupied.',
    {
      起X: { type: 'number', description: 'Start X cell' },
      起Z: { type: 'number', description: 'Start Z cell' },
      地块宽: { type: 'number', description: 'Plot width (default 14)' },
      地块深: { type: 'number', description: 'Plot depth (defaults to 地块宽)' },
      间距: { type: 'number', description: 'Gap between plots (default 4)' },
      列: { type: 'number', description: 'Columns (default 4)' },
      行: { type: 'number', description: 'Rows (default 4)' },
      最矮: { type: 'number', description: 'Min height (default 5)' },
      最高: { type: 'number', description: 'Max height (default 最矮+4)' },
      墙材质: { type: 'number' }, 屋顶材质: { type: 'number' },
      buildId: { type: 'string' },
    },
    'block')

  // ============================================================
  //  街区语汇（voxel_district）
  // ============================================================
  // 和 voxel_block 的区别：block 是"出几栋房"的固定配方，
  // district 用的是真实规划概念——街宽、退线、废墟——一次调用一座街区。
  const disposeDistrict = 简单工具('voxel_district',
    'Lay out a whole URBAN DISTRICT in one call using planning terms instead of coordinates. '
    + 'Each plot is a lot; buildings sit INSET from the lot edge (退线), and the gaps between plots '
    + 'become streets (街宽). Heights vary by a coordinate hash (deterministic). '
    + 'Pass 废墟:N to turn N plots into ruins (3 walls, a third of the height, dark material, no roof) — '
    + 'which plots get ruined is also hash-deterministic, so the same params always give the same district.',
    {
      起X: { type: 'number', description: 'Start X cell' },
      起Z: { type: 'number', description: 'Start Z cell' },
      街宽: { type: 'number', description: 'Street width between plots (default 8)' },
      退线: { type: 'number', description: 'Setback: how far the building sits from the plot edge (default 2)' },
      地块宽: { type: 'number', description: 'Plot width (default 14)' },
      地块深: { type: 'number', description: 'Plot depth (defaults to 地块宽)' },
      列: { type: 'number', description: 'Plot columns (default 3)' },
      行: { type: 'number', description: 'Plot rows (default 3)' },
      最矮: { type: 'number', description: 'Min building height (default 5)' },
      最高: { type: 'number', description: 'Max building height (default 最矮+4)' },
      废墟: { type: 'number', description: 'How many plots become ruins (default 0)' },
      墙材质: { type: 'number' }, 屋顶材质: { type: 'number' }, 废墟材质: { type: 'number' },
      buildId: { type: 'string' },
    },
    'district')

  const disposeCost = 简单工具('voxel_cost',
    'Which approach is actually cheapest, ranked by blocks per token. '
    + 'Compares hand-written commands vs macros vs block generation — measured, not guessed.',
    { 数量: { type: 'number', description: 'How many rows (default 6)' } },
    'cost')

  const disposeAdvise = 简单工具('voxel_advise',
    'When you hit a wall (block cap, cost), this tells you WHICH LEVEL to change rather than just how much is left: '
    + 'building level (reuse forms as macros), code level (switch to voxel_block / macros), '
    + 'macro level (spread out, go vertical). Returns nothing actionable when things are fine.',
    {},
    'advise')

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      try { disposeBuild() } catch (error) { /* 已卸载 */ }      try { disposeDemolish() } catch (error) { /* 已卸载 */ }
      try { disposeQuery() } catch (error) { /* 已卸载 */ }
      try { disposePlace() } catch (error) { /* 已卸载 */ }
      try { disposeReset() } catch (error) { /* 已卸载 */ }
      try { disposeRate() } catch (error) { /* 已卸载 */ }
      try { disposeWorld() } catch (error) { /* 已卸载 */ }
      try { disposeGame() } catch (error) { /* 已卸载 */ }
      try { disposeScriptWrite() } catch (error) { /* 已卸载 */ }
      try { disposeScriptList() } catch (error) { /* 已卸载 */ }
      try { disposeTest() } catch (error) { /* 已卸载 */ }
      try { disposeMacro() } catch (error) { /* 已卸载 */ }
      try { disposeMerge() } catch (error) { /* 已卸载 */ }
      try { disposeResize() } catch (error) { /* 已卸载 */ }
      try { disposeMirror() } catch (error) { /* 已卸载 */ }
      try { disposeReadBuilding() } catch (error) { /* 已卸载 */ }
      try { disposeBlueprint() } catch (error) { /* 已卸载 */ }
      try { disposeImage() } catch (error) { /* 已卸载 */ }
      try { disposeLayered() } catch (error) { /* 已卸载 */ }
      try { disposeScene() } catch (error) { /* 已卸载 */ }
      try { disposeCatalog() } catch (error) { /* 已卸载 */ }
      try { disposeRotate() } catch (error) { /* 已卸载 */ }
      try { disposeMove() } catch (error) { /* 已卸载 */ }
    }, 'dsh-weather-sandbox: agent tools')
  }
}
/**
 * 本地 TTS：调 Python 跑 qora-voca-zh（4.5M 参数，ONNX 21MB，CPU 实时）。
 *
 * 为什么走子进程而不是找个 JS 的 TTS：
 *   qora-voca-zh 的中文前端是 pypinyin + jieba，浏览器里没有对应物。
 *   自己在 JS 里重写一遍音素映射（300~500 行，还得复刻声调到 stress 通道
 *   的映射规则）风险太高，而且一改模型就得跟着改。这里直接调原脚本。
 *
 * 位置约定：用户把仓库放在工作区里，插件从 settings 里读路径（见下）。
 * 找不到就返回 503，客户端安静跳过 —— 不出声比报错好。
 */
const QORA_TIMEOUT_MS = 20000

/** qora 脚本的位置：插件内置（随包分发），环境变量仅用于开发时覆盖。 */
function qoraScript() {
  // 内置：模型和前端脚本随插件分发，用户装完就能用，不用找仓库。
  const bundled = join(ROOT, 'tts', 'synth.py')
  if (existsSync(bundled)) return bundled
  // 环境变量可以指到别的地方（开发时用）
  const fromEnv = process.env.DSH_QORA_TTS
  if (fromEnv && existsSync(fromEnv)) return resolve(fromEnv)
  return null
}

/**
 * 合成一段话。返回 WAV 的 Buffer；失败返回 { error }。
 * Python 侧从 stdin 收一行 JSON，stdout 回 WAV 字节。
 */
function synthesize(script, text, voice, speed) {
  return new Promise((done) => {
    const payload = JSON.stringify({ text, voice, speed })
    let out = []
    let err = ''
    let child
    try {
      child = execFile(
        process.platform === 'win32' ? 'python' : 'python3',
        [script],
        {
          // 【必须给 buffer】不给的话 Node 默认按 UTF-8 解码 stdout，
          // 而这里是 WAV 原始字节：任何 >= 0x80 的字节都会被替换成 EF BF BD（U+FFFD），
          // 文件头里的采样率 0x5DC0 就变成了乱码 —— 浏览器拿到这份东西会报
          // NotSupportedError，而且看起来「服务端明明返回了 200 和一大坨数据」。
          // 这个坑排查了很久，原因就是「内容被当成文本转码了」。
          encoding: 'buffer',
          timeout: QORA_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            // stderr 现在也是 Buffer 了，得先转成字符串再拼
            const msg = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '')
            done({ error: String(msg || error.message || error).slice(0, 400) })
            return
          }
          done({ buffer: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'binary') })
        },
      )
    } catch (error) {
      done({ error: error && error.message ? error.message : String(error) })
      return
    }
    child.on('error', (error) => done({ error: error && error.message ? error.message : String(error) }))
    try {
      child.stdin.end(Buffer.from(payload, 'utf8'))
    } catch (error) {
      done({ error: 'stdin: ' + (error && error.message ? error.message : String(error)) })
    }
  })
}

/**
 * 检查语音依赖是否齐：Python + onnxruntime + pypinyin + jieba + numpy。
 *
 * 为什么要单独做这一步：模型（20MB）已经随插件分发了，但合成要跑 Python。
 * 用户机器上没有这些包时，请求会 503，客户端静默跳过 —— 表现成「鱼不出声」，
 * 用户完全不知道原因。所以启动时探一次，探不到就把该装什么打到日志里，
 * 同时在 ttsState.diag 里留一份，供 /-tts 的 503 错误体带出去。
 */
function probeTtsDeps() {
  return new Promise((done) => {
    const code = [
      'import sys',
      'mods = ["onnxruntime", "pypinyin", "jieba", "numpy"]',
      'miss = []',
      'for m in mods:',
      '    try:',
      '        __import__(m)',
      '    except Exception:',
      '        miss.append(m)',
      'print(",".join(miss))',
    ].join('\n')
    try {
      execFile(
        process.platform === 'win32' ? 'python' : 'python3',
        ['-c', code],
        { encoding: 'utf8', timeout: 15000, windowsHide: true },
        (error, stdout) => {
          if (error) {
            done({ ok: false, reason: 'no-python', missing: ['python'] })
            return
          }
          const miss = String(stdout || '').trim().split(',').filter(Boolean)
          done(miss.length ? { ok: false, reason: 'no-modules', missing: miss } : { ok: true })
        },
      )
    } catch (error) {
      done({ ok: false, reason: 'no-python', missing: ['python'] })
    }
  })
}
