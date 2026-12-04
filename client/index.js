window.__ModuleLoader__.load({
  id: "dsh-weather-sandbox",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const PLUGIN = "dsh-weather-sandbox";

    // ══════════════════════════════════════════════════════════════════
    //  快速导航
    //
    //  这个文件有 12000 行，混了很多互不相干的系统。按下面找，别通读。
    //
    //  改游戏
    //    client/index.js 里搜「游戏模块」，
    //    区块一 = AI 接口（applyGame：state/runBot/botSummary…）
    //    区块二 = UI 挂载（makeBomberman）
    //    游戏本体、策略、采样器、文档 → static/games/
    //    入口索引 → static/games/AI-PLAYING-GUIDE.md
    //
    //  改天气/海洋 → static/ocean-engine.js
    //  改方块世界 → static/voxel-terrain.js + voxel/
    //  改服务端工具 → index.js（插件根目录）
    // ══════════════════════════════════════════════════════════════════

    // 版本号同时是引擎脚本的缓存键（ocean-engine.js?v=VERSION）。
    // 每次改 static/ocean-engine.js 都必须把这里加一，否则浏览器会拿旧引擎，
    // 表现为「改了代码但页面没变化」——闪电不闪、隐藏模式不生效都是这个原因。
    const VERSION = "1.332.1";
    const ASSET_BASE = "/dsh-weather-sandbox/";
    const STORE_KEY = "dsh-weather-sandbox/v1";

    // ======================================================================
    //  已知故障与修改约束
    //  下面每一条都是实际发生过的故障。动手改对应代码之前先看这一节，
    //  否则很容易把已经修好的问题改回去。
    //    错误改法              出现的现象                        涉及位置
    //    ─────────────────────────────────────────────────────────────────────
    //    VERSION 没递增        改了引擎但画面不变                本文件 VERSION
    //    太阳本体尺寸乘倍率    太阳放大数倍、光晕消失            pushSun
    //    每拍重复推送云量      引擎缓动被反复重启，云持续抖动    pushCloud 防抖
    //    把 storm 写成 1       clearSky 归零，月亮和星星全消失   pushCloud
    //    给 CLOUD.mask 加低通  云量从初值慢滑，夜空整片被云盖住  ocean-engine cloudStep
    //    雪沿用雨的 WIND_SCALE  雪片横向飞出画面                  windAt / SNOW_WIND_SCALE
    //    在早期流程里读 const  面板 500ms 定时器早于声明，抛 TDZ  vaporRef / pressureRef
    //    温度跟随 2 秒慢拍     面板数值长时间不变                fastMs 快拍
    //    雨速公式里带常数偏移  风向信息被常数盖掉，调风无效      gust
    //    SURFACE 定义在闭包内  setDrive 读不到，报未定义         SURFACE 模块级
    //    ---- 草地/花/天气联动（复盘后补录）----
    //    着色器注释含中文/全角  GLSL 编译失败，草整个消失        所有着色器须纯 ASCII
    //    着色器注释里写反引号    模板字符串提前闭合，JS 语法错     着色器内禁用 ` 符号
    //    花沿用草的顶点拓扑      草变成交叉乱线（两次）          花用独立 pass
    //    花盘只用 6 顶点却画 12 个  花盘读垃圾数据               缓冲区顶点数须与 draw 一致
    //    const L 写在地面赋值之后  TDZ，整个 draw 抛错            L 提到 draw 首段
    //    手动滑块与定时器各自推送  手动效果只闪一下就被覆盖       优先级只实现一次
    //    自演化时手动值仍优先    雪永远不化                     自演化开则手动禁用
    //    雨雪共用一个标志        下雪出水、下雨无水              原料与温度闸门分离
    //    雪沉降不设温度门限      不到 0°C 就积雪                  settleGate 须在 0°C 归零
    //    融化用极小常数           -8°C 的雪十分钟也化光           极值须算总量级
    //    硬阈值判雨雪            状态猛的一下切换                 smoothstep 全程过渡
    //    水写死为不透明+固定色    积水像贴图                     透明水：折射+Beer+菲涅尔
    //  另一条硬约束：驱动层只向引擎推送数值，从不修改用户的滑杆位置。
    //  用户动过的参数记录在 taken{} 里，联动逻辑必须绕开它们（见 pushCloud）。
    // ======================================================================

    // ======================================================================
    //  生态联动总图（改驱动层之前先读这一节）
    // ======================================================================
    //
    //  三个物理场 + 两条反馈回路，全部跑在 16×16 网格上（gridN），每格独立演化。
    //  每拍顺序固定：stepTemperature → stepVapor → stepPressure → publishWindField
    //    · 温度走快拍 500ms（昼夜 60 秒一轮，慢了面板数字看着不动）
    //    · 水汽 / 气压走慢拍 2000ms（都是慢变量）
    //
    //  ┌──────────── 主线：水循环 ────────────┐
    //
    //        [温度场 T]  ──容量由温度给──▶  [水汽场 V]
    //             ▲                            │
    //             │                            ├─(超过容量)▶ 凝结 [云滴 CD]
    //             │                            │                    │
    //             │                            │                    ▼
    //             │                            │              [降水 precip]
    //             │                            │                    │
    //             │                            │         ┌──────────┴──────────┐
    //             │                            │         ▼                     ▼
    //             │                            │    [雨→积水 wetMemory]   [雪→积雪 snowMemory]
    //             │                            │         │                     │
    //             │                            │         │        (融化 melt)    │
    //             │                            │         └────────┬────────────┘
    //             │                            │                  │
    //             │        ┌───────────────────┘                  │
    //             └────────┴── 潜热回授 latentOffset ◀────────────┘
    //                        （降水放热 → 温度升 → 容量大 → 蒸发多 → 更容易降水）
    //
    //  ┌──────────── 气压主轴：风从哪里来 ────────────┐
    //
    //        [温度场 T] ──热力项 (p0 - (T-0.5)*gain)──▶ [气压场 P]
    //                 (+ 低频噪声初差 + 相位漂移 + 风环弱反馈)
    //                                                        │
    //                     ┌──────────────────────────────────┼───────────────────┐
    //                     ▼                                  ▼                   ▼
    //         [梯度 → 主导风向]                    [中心偏离 × 对比度]      [逐格相对偏离]
    //                     │                                  │                   │
    //                     ▼                                  ▼                   ▼
    //         __ossWindDir → 引擎                drop / rise           有效容量 = capRaw×(1-pressMod)
    //         [风 → 云飘 / 草摆 / 海面 / 云影]           │                   │
    //                                              [云量 ±12]        [低压区更容易饱和]
    //                     │                            │                   │
    //                     └────── 风又反过来微弱影响气压（feedback）───────┘
    //
    //  ┌──────────── 形态判定：雨还是雪 ────────────┐
    //
    //        [温度场 T] ──▶ 平滑(τ=6s) ──▶ phaseTempC
    //                                          │
    //                              回滞状态机 snowPhase（±1.5°C 死区）
    //                                          │
    //                              连续曲线 snowToRain = smoothstep(-1.5..+1.5)
    //                                          │
    //                          snowGate = 1-p   rainGate = p   （互补，恒和=1）
    //
    //  ┌──────────── 联动方向速查 ────────────┐
    //
    //    气压 → 风      气压梯度张量主轴 → __ossWindDir → 引擎 stepWind 用它代替正弦曲线
    //    气压 → 云      中心偏离×对比度 → drop/rise → 云量 ±12（用户接管 amount 时失效）
    //    气压 → 降水    逐格(均值-P[i]) → 有效容量系数（低压更易饱和）
    //    温度 → 容量    温度越高空气装的水汽越多
    //    温度 → 形态    snowToRain 连续曲线 + 回滞
    //    温度 → 融雪    meltRateFor(tempC)
    //    降水 → 温度    潜热回授 latentOffset（唯一一条把水循环接回温度的线）
    //    降水 → 积水    rainIntensity × 0.45/s，蒸发 0.06 + 暖天 0.22
    //    积雪 → 积水    融化时 melt × 0.35 补进 wetMemory
    //    风   → 水汽    windX × transport（水汽沿风平移）
    //    风   → 气压    feedback：风强时按气压梯度反向微弱修正（弱耦合）
    //
    //  【为什么用「中心偏离」而不是「全场平均变化」】
    //    meanDelta（全场平均）在周期边界的气压场里必然正负抵消，
    //    实测只有 5e-5，乘任何系数都传不到画面。同理，全场梯度【直接求和】也精确为 0
    //    （流进来必然流出去），所以风向用的是【张量主轴】而不是矢量平均。
    //    凡是「场」的量，一律用偏离/方差/张量这类不会被平均掉的统计量。
    // ======================================================================

    const USER_DEFAULTS_KEY = "dsh-weather-sandbox/defaults";

    // ---- IDS 前缀收成一处
    const P = "__dsh-weather-sandbox";
    const IDS = Object.freeze({
      pane: P,
      weather: P + "-weather",
      fab: P + "-fab",
      panel: P + "-panel",
      glass: P + "-glass",
      ui: P + "-ui",
    });

    const DEFAULTS = Object.freeze({
      enabled: true,
      // 只控制海面那一次绘制。关掉后天空、日月、星星、云、天气全部保留，
      // 这块画面变成完整天空 —— 用来给其他地形/壁纸让位。
      seaVisible: true,
      // 草地：独立地形层，同样只影响自己那一次绘制。
      // 默认【关】：打开「其他地形」时草地默认不勾选，用户自己决定要不要加草。
      //   （之前误改成 true，导致一上来就铺满草，和设计相反。）
      // 密度 0..100：50 = 基础值（上一版翻倍后的量），100 = 基础值再翻一倍。
      // 详细映射见引擎 lodForDensity()。
      groundVisible: false,
      groundDensity: 50,
      // 方块大陆（第三块地形）：线条骨架。默认【关】——不偷改现有观感。
      // 它和海面/草地互斥：勾上之后引擎强制不画海和草（线条要在纯背景上才看得清），
      // 但不动 seaVisible / groundVisible 本身，取消勾选后两者原样回来。
      // 勾上同时解锁相机：从固定的 CAM_POS 切成可 360° 环绕的 Orbit。
      voxelVisible: false,
      // 方块大陆的辅助网格（32 米外框线 + 底座砖缝）。默认开。
      // 关掉只收起辅助线，底座本身还在 —— 那是地面，不是网格。
      // 创世大陆的两个子开关：底座（大陆本身）和建筑。
      // 关底座 → 建筑悬在草地/海面上（降临）；关建筑 → 只剩空工地。
      // 两个都关 → 整层不存在（会连带把 voxelVisible 关掉）。
      voxelPlate: true,
      voxelBuild: true,
      // 花密度：和草密度同一档（0~100），默认 50。
      // 0 = 零星几朵，100 = 铺满（约 6000 朵 / 30m 圆盘 ≈ 2.1 朵/㎡）。
      flowerDensity: 50,
      // 积雪 / 湿润：手动覆盖滑杆（0~100）。
      // 默认 0 = 完全交给天气系统（weatherCover 每 2 秒推进一次）。
      // 拉起来就接管，拉回 0 再交还给天气。
      snowCover: 0,
      wetness: 0,
      // 海浪大小：默认 28（原来 45）。
      // 45 在风速默认 100% 时 seaValue≈1.17，波峰已经偏大、看着有点吓人。
      // 28 对应 seaValue≈0.85，是「有涌动但不吓人」的起步。
      // 滑杆上限保持 100 不动 —— 喜欢大浪的用户自己拉上去就是。
      sea: 15,
      time: 36,
      autoCycle: true,
      // 时间流逝：滑杆 0..100，统一控制所有自走动画的速度（太阳月亮星空、海浪、云、雨雪）。
      // 50 = 1.0x 正常速度。低端慢放、高端快进，用来快速验证调整效果。
      timeScale: 50,
      glass: 72,
      // 场景：不再是用户选的，而是由「湿度是否饱和 + 温度」算出来的结果
      //（rain / snow / none）。存它是为了让 paint() 只在真的变了才重建雨雪层。
      scene: "rain",
      // ---- 天气沙盒的三条规则滑杆 ----
      // 它们控制的不是「画什么」，而是「天气处在什么状态」：
      //   温度 → 决定降水形态（低于 0°C 下雪，高于下雨）
      //   湿度 → 决定下不下（到饱和才有降水）
      //   雾量 → 决定雾浓不浓
      // 效果是这三样算出来的结果，不是直接画出来的。
      //
      // 温度位置 0..100 → 实际温度 -10..40°C（换算在 tempAt()）。
      // 0°C 落在位置 20，面板会把这条线标出来。
      tempPos: 50,
      // 湿度 0..100，直接对应水汽目标值 0..1。
      // 70 表示把水汽推到 0.70 —— 但能不能下雨要看当时的容量（温度越高容量越大）。
      humidPos: 70,
      // 雾量 0..100，直接控制雾强度（不再等天气自动起）。
      fogPos: 60,
      lightning: false,
      // 闪电频率：滑杆 0..100，50 = 默认间隔（约 5~25 秒一次）
      lightningFreq: 50,
      // 闪电数量：单次闪击里并联几道闪电（主干），1 = 一条，最多 3 条
      lightningCount: 1,
      // 云自动：让云自己走「凝聚→稳定→消散→空」的循环。
      // 关掉后云停在当前浓度不再变化（滑块仍可手动调）。
      cloudAuto: true,
      // 云面板六项 + 星星亮度：全部走 SETTING_SCHEMA → v1 存储，重启不丢。
      cloudEnabled: true,
      cloudAmount: 40,
      cloudDensity: 0,
      cloudUnite: 0,
      cloudOpacity: 100,
      cloudWind: 100,
      starBright: 55,
      // 光效区四根滑杆的位置（0..100，不是真实值）。
      // 50 = 1.0 倍。sunBright 是太阳本体，moonBright 是月亮本体。
      sunBright: 50,
      moonBright: 50,
      glow: 6,
      radius: 100,
    });

    // ---- 自演化模式 ----
    // 打开后接管「除时间流速之外的所有滑块」：天气自己循环变化。
    // 时间流速不接——那是「看多快」，属于观察者的视角，不是天气本身。
    //
    // 每个滑块一组正弦漂移参数：周期（互质，避免整体同步呼吸）+ 幅度（占 0..100 的比例）。
    // 幅度按滑块语义定：需要大胆变化的（温度、云量）给大；不该乱跳的（光晕半径）给小。
    // 周期从 90 秒到 420 秒不等，肉眼看到的是「缓慢地变」，不是一起一伏。
    // 【自演化接管「天气本身」的那几个参数】
    // 规则：默认由系统推动；玩家或 AI 一旦拖动某个滑杆，那个参数立刻交还给那一方（记进 heldBy），
    // 之后系统不再改它，直到用户关掉自演化再打开（重新从头接管）。
    //
    // 接管的：温度（决定雨还是雪）、湿度（决定下不下雨）、
    //        闪电频率 / 闪电数量（雷雨的疏密）。
    // 不接管的：云、光、海浪 —— 那些是观感参数，用户往往有自己偏好的值，
    //          系统每拍去改它只会把调好的画面破坏掉。
    // （雾模块已经从插件里移除，所以 fogPos 不再参与。）
    const EVOLVE_TRACKS = Object.freeze({
      tempPos:        { period: 180, amp: 0.26, phase: 0.00 },
      humidPos:       { period: 240, amp: 0.30, phase: 0.62 },  // 约反相于温度
      lightningFreq:  { period: 280, amp: 0.30, phase: 0.20 },
      lightningCount: { period: 340, amp: 0.35, phase: 1.90 },
    });

    // 被「抢回去」的参数集合，按【谁抢的】分开记。
    //   为什么是二维而不是一个 Set：
    //   这一维原来只有「用户」。AI 接管要写同一个面板，但没有自己的那一维，
    //   于是 AI 一调参就被记成用户 —— 自演化当场被自己关掉。
    //   这不是 bug，是签名缺一维：调参的函数只说「调什么」，没说「谁调的」。
    //
    //   语义：某参数一旦被某方抢走，该方就压过自演化，之后自演化不再碰它。
    //   两方都抢过同一参数时，后抢的覆盖先抢的（同一个人反复拖也走这条路）。
    //   目前两方都写进同一份 settings，所以 effectiveSlider 只要「有人抢了」就返回设置值，
    //   不需要区分是谁 —— 区分在 commitLive 那一层做：谁写 heldBy，谁就是抢占方。
    const heldBy = Object.create(null);          // key → "user" | "ai"

    // 运行时状态（不存储）：active 时 base 记录用户打开前的值，t 持续推进。
    const evolveState = { active: false, t: 0, base: Object.create(null) };

    // 温度滑杆位置 0..100 ↔ 实际温度 -10..40°C。
    // 0°C 落在位置 20 —— 面板会把这条线标出来，用户一眼知道「往左就是下雪」。
    const TEMP_MIN_C = -20;
    const TEMP_MAX_C = 40;
    const tempAt = (pos) => TEMP_MIN_C + (TEMP_MAX_C - TEMP_MIN_C) * (clamp(pos, 0, 100, 50) / 100);
    const posAtTemp = (c) => ((c - TEMP_MIN_C) / (TEMP_MAX_C - TEMP_MIN_C)) * 100;
    const FREEZE_POS = posAtTemp(0);   // = 20

    // 下雪线：温度低于它就是雪。用 0°C —— 用户一眼就懂。
    // 这个值必须和 VAP_CFG.snowTemp（凝结走固态的门槛）完全一致，
    // 否则会出现「判定为雪但凝结成水」→ 雪看不见。snowTemp 定义在驱动层，
    // 这里只留一个说明；真正的一致性由下面 shapeFor 的调用方共用 VAP_CFG.snowTemp 保证。
    const SNOW_BELOW_C = 0;

    // 天气形态：由「降水率 + 温度」算出来，不由用户选。
    // 迟滞是关键：降水率会随凝结/回补在小范围内波动，用它逐拍重判会让
    // 雨雪「下一会就停、停一下又下」。所以起止用两个不同的阈值：
    //   没在下时，要超过 START 才起（不容易误触发）
    //   已经在下了，要跌到 STOP 以下才停（不容易被打断）
    // 降水起止阈值（回滞）。
    const PRECIP_START = 0.004;
    const PRECIP_STOP = 0.0012;
    let wasRaining = false;

    // ---- 雨/雪形态的温度去抖（这是「0°C 附近雨雪来回跳」的最终解法）----
    // 温度场每拍都在动，原始 tempC 在冰点附近微抖一下，
    // 「tempC < 0 ? 雪 : 雨」就会立刻翻一次 —— 表现就是「每涨一度变一个天气」。
    // 驱动层虽然也算了一份平滑温度（phaseTempC）给雨雪比例，但 shapeFor
    // 是【另一条独立的判定路径】，它必须自己也去抖，否则两边打架：
    //   雨雪比例在平滑，界面上的场景却按原始温度闪。
    // 这里用同样的手段：低通 + 回滞，且状态存在模块级（跨拍保留）。
    const SHAPE_TAU = 6.0;      // 秒，和驱动层 phaseTempC 一致
    const SHAPE_HYS = 1.2;      // °C，回滞半宽（比驱动层略窄，切换才不会太迟钝）
    let shapeTempC = NaN;       // 平滑后的温度
    let shapeIsSnow = false;    // 当前形态（回滞状态）
    let shapeLastMs = Date.now();
    function shapeTemperature(tempC) {
      if (!Number.isFinite(tempC)) return NaN;
      const now = Date.now();
      const dt = Math.min(2.5, Math.max(0.05, (now - shapeLastMs) / 1000));
      shapeLastMs = now;
      if (!Number.isFinite(shapeTempC)) {
        shapeTempC = tempC;
        shapeIsSnow = tempC < SNOW_BELOW_C;
        return shapeTempC;
      }
      shapeTempC += (tempC - shapeTempC) * (1 - Math.exp(-dt / SHAPE_TAU));
      // 回滞：从不下雪的角度看，必须明确低于 -HYS 才切换到雪；
      // 已经在下雪时，必须明确高于 +HYS 才切换到雨。中间保持原状。
      if (shapeIsSnow) {
        if (shapeTempC > SNOW_BELOW_C + SHAPE_HYS) shapeIsSnow = false;
      } else {
        if (shapeTempC < SNOW_BELOW_C - SHAPE_HYS) shapeIsSnow = true;
      }
      return shapeTempC;
    }

    function shapeFor(tempC, precip) {
      const threshold = wasRaining ? PRECIP_STOP : PRECIP_START;
      wasRaining = precip > threshold;
      if (!wasRaining) return "none";
      // 【不要再用原始 tempC 判形态】
      // 先喂给 shapeTemperature 做低通+回滞；这一步是决定「雨还是雪」的唯一依据。
      // 传 NaN（驱动层还没起来）时退回原始比较。
      const smoothC = shapeTemperature(tempC);
      if (!Number.isFinite(smoothC)) return tempC < SNOW_BELOW_C ? "snow" : "rain";
      return shapeIsSnow ? "snow" : "rain";
    }

    // 三档密度 {轻, 中, 暴}，索引 0 不用（scene 为 none 时不走预算）。
    // [0]=轻 30% 细雨 / [1]=中 175% 原暴雨量 / [2]=暴 340% 拉满。
    // 改这里要同时看 rainBudget / snowBudget 的 clamp 上限，上限低了会把高档削平。
    const DENSITY = [0, 0.30, 1.75, 3.40];

    // 强度滑杆 0..100 → 密度系数（连续量）。
    // 锚点：15 → 0.30（旧「轻」）、85 → 3.40（旧「暴」）。
    // 50 落在两锚点的正中，线性插值必然是 (0.30+3.40)/2 = 1.85，
    // 而旧「中」档是 1.75 —— 差 0.1，对应雨滴数约 3%，肉眼无差别。
    // 也就是说：滑杆让「轻」和「暴」完全保持原样，只有中间的「中」从 1.75
    // 平滑成 1.85，换来的是整段连续可调，这个代价值得。
    // 0..15 从 0 渐入 0.30（滑到最左是无雨，往右慢慢起雨）。
    // 85..100 再从 3.40 缓探到 4.20（暴以上留一点余量，但不至于失控）。
    function densityAt(pos) {
      const p = clamp(pos, 0, 100, 50);
      if (p <= 15) return 0.30 * (p / 15);
      if (p <= 85) return 0.30 + (p - 15) / 70 * (3.40 - 0.30);
      return 3.40 + (p - 85) / 15 * (4.20 - 3.40);
    }

    const LEGACY_JSON = ["dsh-theme-shelter/v2", "dsh-theme-rain/v2", "dsh-theme-shelter/v1", "dsh-theme-rain/v1"];
    const LEGACY_OPEN_SEA = {
      enabled: "ossEnabled", sea: "ossSea", time: "ossTime", glass: "ossGlass", autoCycle: "ossAutoCycle",
    };

    function clamp(value, min, max, fallback) {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
    }

    function lerpNumber(a, b, t) {
      return a + (b - a) * Math.max(0, Math.min(1, t));
    }

    // ---- normalize 收成 schema
    const SETTING_SCHEMA = [
      { key: "enabled",   type: "bool",   boolDefault: true,  fallback: DEFAULTS.enabled },
      { key: "seaVisible", type: "bool",  boolDefault: true,  fallback: DEFAULTS.seaVisible },
      // 草地：独立地形层。默认关，勾上才画。
      { key: "groundVisible", type: "bool",   boolDefault: false, fallback: DEFAULTS.groundVisible },
      // 方块大陆：第三块地形。勾上 = 线条骨架 + 可转相机，同时强制关掉海面和草地。
      { key: "voxelVisible", type: "bool",   boolDefault: false, fallback: DEFAULTS.voxelVisible },
      { key: "voxelPlate", type: "bool", boolDefault: true,  fallback: DEFAULTS.voxelPlate },
      { key: "voxelBuild", type: "bool", boolDefault: true,  fallback: DEFAULTS.voxelBuild },
      { key: "groundDensity", type: "number", min: 0, max: 100,   fallback: DEFAULTS.groundDensity },
      { key: "flowerDensity", type: "number", min: 0, max: 100,   fallback: DEFAULTS.flowerDensity },
      { key: "snowCover",     type: "number", min: 0, max: 100,   fallback: DEFAULTS.snowCover },
      { key: "wetness",       type: "number", min: 0, max: 100,   fallback: DEFAULTS.wetness },
      { key: "sea",       type: "number", min: 0,   max: 100, fallback: DEFAULTS.sea },
      { key: "time",      type: "number", min: 0,   max: 100, fallback: DEFAULTS.time },
      { key: "autoCycle", type: "bool",   boolDefault: true,  fallback: DEFAULTS.autoCycle },
      { key: "timeScale", type: "number", min: 0,  max: 100, fallback: DEFAULTS.timeScale },
      { key: "glass",     type: "number", min: 0,   max: 95,  fallback: DEFAULTS.glass },
      { key: "tempPos",   type: "number", min: 0, max: 100, round: true, fallback: DEFAULTS.tempPos },
      { key: "humidPos",  type: "number", min: 0, max: 100, round: true, fallback: DEFAULTS.humidPos },
      { key: "fogPos",    type: "number", min: 0, max: 100, round: true, fallback: DEFAULTS.fogPos },
      { key: "lightning", type: "bool",   boolDefault: false, fallback: DEFAULTS.lightning },
      { key: "lightningFreq", type: "number", min: 0, max: 100, fallback: DEFAULTS.lightningFreq },
      { key: "lightningCount", type: "number", min: 1, max: 5, round: true, fallback: DEFAULTS.lightningCount },
      { key: "cloudAuto", type: "bool",   boolDefault: true,  fallback: DEFAULTS.cloudAuto },
      // 云面板六项。范围和面板上的滑杆 min/max 保持一致，改一边必须改另一边。
      { key: "cloudEnabled", type: "bool",   boolDefault: true,  fallback: DEFAULTS.cloudEnabled },
      { key: "cloudAmount",  type: "number", min: 0, max: 150,  fallback: DEFAULTS.cloudAmount },
      { key: "cloudDensity", type: "number", min: 0, max: 100,  fallback: DEFAULTS.cloudDensity },
      { key: "cloudUnite",   type: "number", min: 0, max: 100,  fallback: DEFAULTS.cloudUnite },
      { key: "cloudOpacity", type: "number", min: 0, max: 100,  fallback: DEFAULTS.cloudOpacity },
      { key: "cloudWind",    type: "number", min: 0, max: 100,  fallback: DEFAULTS.cloudWind },
      { key: "starBright",   type: "number", min: 0, max: 100,  fallback: DEFAULTS.starBright },
      { key: "sunBright",    type: "number", min: 0, max: 100,  fallback: DEFAULTS.sunBright },
      { key: "moonBright",   type: "number", min: 0, max: 100,  fallback: DEFAULTS.moonBright },
      { key: "glow",         type: "number", min: 0, max: 100,  fallback: DEFAULTS.glow },
      { key: "radius",       type: "number", min: 0, max: 100,  fallback: DEFAULTS.radius },
    ];

    function normalize(raw) {
      const value = raw && typeof raw === "object" ? raw : {};
      // 旧存档迁移（历次版本：intensity 1..3 → intensityPos → rainPos/snowPos → humidPos）。
      // 一脉相承的那个数都表示「降水强度」，现在统一落到 humidPos（湿度目标）。
      if (value.humidPos === undefined) {
        let legacy = null;
        if (Number.isFinite(Number(value.rainPos))) legacy = Number(value.rainPos);
        else if (Number.isFinite(Number(value.intensityPos))) legacy = Number(value.intensityPos);
        else if (Number.isFinite(Number(value.intensity))) {
          const l = Math.round(Number(value.intensity));
          legacy = l >= 3 ? 85 : l <= 1 ? 15 : 50;
        }
        if (legacy !== null) value.humidPos = Math.max(0, Math.min(100, legacy));
      }
      const out = {};
      for (const field of SETTING_SCHEMA) {
        const v = value[field.key];
        switch (field.type) {
          case "bool":
            out[field.key] = field.boolDefault ? v !== false : v === true;
            break;
          case "number":
            out[field.key] = clamp(field.round ? Math.round(Number(v)) : v, field.min, field.max, field.fallback);
            break;
          case "enum":
            out[field.key] = field.values.indexOf(v) >= 0 ? v : field.fallback;
            break;
        }
      }
      return out;
    }

    function readLegacy() {
      const merged = {};
      try {
        for (const key in LEGACY_OPEN_SEA) {
          const text = window.localStorage.getItem(LEGACY_OPEN_SEA[key]);
          if (text === null) continue;
          merged[key] = key === "enabled" || key === "autoCycle" ? text !== "false" : Number(text);
        }
      } catch (error) { /* blocked store: carry-over only */ }
      for (const key of LEGACY_JSON) {
        try {
          const text = window.localStorage.getItem(key);
          if (!text) continue;
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === "object") {
            for (const field of ["scene", "intensity", "lightning"]) {
              if (parsed[field] !== undefined) merged[field] = parsed[field];
            }
          }
          break;
        } catch (error) { /* try the older key */ }
      }
      return merged;
    }

    let settings = null;
    const listeners = new Set();

    // 启动基准 = 用户冻结过的那一份（USER_DEFAULTS_KEY）。
    // 冻结之前每次调整都会写进 STORE_KEY，所以启动时必须让 defaults 压过它，
    // 否则改了代码里任何一个 fallback（比如 timeScale 从 36 改成 50），
    // 用户重启后看到的就是新 fallback 而不是他冻结的基准 —— 这就是
    // 「设为默认存不住」的真身：旧版 readSettings 只认 STORE_KEY，从不看 defaults。
    // 没有冻结过才回落到 STORE_KEY（让从没按过「设为默认」的用户保住当前滑杆），
    // 再没有才从旧插件的 key 迁移。
    function readStore() {
      let stored = null;
      try {
        const text = window.localStorage.getItem(STORE_KEY);
        if (text) stored = JSON.parse(text);
      } catch (error) { stored = null; }
      return stored && typeof stored === "object" ? stored : null;
    }

    function readDefaultsRaw() {
      let stored = null;
      try {
        const text = window.localStorage.getItem(USER_DEFAULTS_KEY);
        if (text) stored = JSON.parse(text);
      } catch (error) { stored = null; }
      return stored && typeof stored === "object" ? stored : null;
    }

    function readSettings() {
      if (settings) return { ...settings };
      const frozen = readDefaultsRaw();
      const live = readStore();
      settings = frozen
        ? normalize(frozen)
        : live
          ? normalize(live)
          : normalize(readLegacy());
      // 【草地开关不持久化】
      // 它是「临时看一眼草地」的开关，不是长期偏好 —— 上次开过、这次一进来
      // 就铺满草，会让人以为插件坏了（实测反馈就是「怎么默认勾选」）。
      // 所以读设置时无条件把它按回关；用户在本次会话里勾上照样有效，
      // 只是下次重新加载时不记它。
      settings.groundVisible = false;
      return { ...settings };
    }

    function writeSettings(patch) {
      const before = readSettings();
      settings = normalize({ ...before, ...patch });
      try {
        window.localStorage.setItem(STORE_KEY, JSON.stringify(settings));
      } catch (error) { /* keep the live value for this page */ }
      for (const listener of listeners) {
        try { listener({ ...settings }); } catch (error) { console.warn("[Open Sea Shelter] panel update failed", error); }
      }
      return { ...settings };
    }

    // 有效滑杆值：自演化时返回漂移出来的值，否则返回用户设置。
    // 面板渲染和驱动层读取全部走这里 —— 「谁在管这个滑块」只有这一个判断点，
    // 所以自演化能接管任意一条滑块而不用改读取方。
    // 湿度专用：脉冲式演化（不是正弦）。
    // 正弦的问题：在峰值只停留一瞬间，水汽刚要饱和就回落，雨永远起不来。
    // 脉冲把一轮分成四段，让「下雨」成为一段能看清的天气，而不是一个闪过的点：
    //   爬升 20s：从干升到饱和（天逐渐阴下来）
    //   保持 45s：停在饱和区（雨下起来，能看见）
    //   回落 10s：快速降下来（雨停）
    //   晴期 25s：停在低位（这一段没有雨，形成对比）
    // 一轮 100 秒，比一轮昼夜（60 秒）长，所以两种节奏不会同步。
    //
    // 旧分配是 35/25/12/45：爬升太慢（前 18 秒全在 93% 以下白抬）、晴期太长
    // （一轮里 45 秒没雨，占四成），体感就是「雨雪难促发」。
    // 现在把时间挪给「保持」，一轮 100 秒里有 45 秒在下，且 20 秒内必然起雨。
    const HUMID_PULSE = Object.freeze({
      ramp: 20, hold: 45, drop: 10, clear: 25,
      low: 0.28, high: 1.0,   // 占 0..100 的比例：低段 28%，峰值 100%
    });

    function humidPulseAt(t) {
      const P = HUMID_PULSE;
      const cycle = P.ramp + P.hold + P.drop + P.clear;
      const u = ((t % cycle) + cycle) % cycle;
      // 脉冲是 0..1 的「强度」，再按用户的基准湿度缩放：
      // 基准 70 → 峰值约 (0.28 + 0.72*1.0)*70 … 这样打开自演化时不会从 70 跳到 100。
      const base = evolveState.base.humidPos;
      const ref = Number.isFinite(base) ? Math.max(35, Math.min(100, base)) / 100 : 0.7;
      let k;
      if (u < P.ramp) {
        // 爬升：平滑曲线，天阴得自然一点
        const a = u / P.ramp;
        k = P.low + (P.high - P.low) * (a * a * (3 - 2 * a));
      } else if (u < P.ramp + P.hold) {
        k = P.high;
      } else if (u < P.ramp + P.hold + P.drop) {
        const a = (u - P.ramp - P.hold) / P.drop;
        k = P.high + (P.low - P.high) * (a * a * (3 - 2 * a));
      } else {
        k = P.low;
      }
      // 回到 0..100 的滑杆刻度。
      // 关键：峰值必须「超过基准」才能到达饱和区 —— 如果只是 base×1.0，
      // 基准 70 时峰值也就 70，永远下不了雨。这里把脉冲映射到
      //   base×0.35（低段）.. max(base×1.45, 80)（峰值，钳到 100）
      // 峰值不再被基准锁死：基准低的时候（比如 40），只乘 1.45 得到 58，
      // 换算成饱和度才 79%，永远冲不过 100%，雨雪就都不出来。
      // 所以峰值给一个 80 的地板 —— 不管基准多少，每个周期都有机会饱和。
      // 基准 70 → 低段 24、峰值 100（必定饱和）；
      // 基准 90 → 低段 31、峰值 100；
      // 基准 40 → 低段 14、峰值 80（饱和区，能下）。
      const lo = ref * 0.35 * 100;
      const hi = Math.min(100, Math.max(ref * 1.45 * 100, 80));
      return lo + (hi - lo) * k;
    }

    // 有效滑杆值：自演化且该参数【没被用户抢回去】时，返回系统算出来的值；
    // 否则返回用户设置。
    function effectiveSlider(key) {
      const s = readSettings();
      const track = EVOLVE_TRACKS[key];
      if (!evolveState.active || !track) return s[key];
      // 被任何一方抢走过这个滑杆 → 交还给那一方，系统不再改它
      if (heldBy[key]) return s[key];
      // 湿度走脉冲，不走正弦 —— 理由见 HUMID_PULSE 上面那段。
      if (key === "humidPos") return humidPulseAt(evolveState.t);
      const base = evolveState.base[key];
      if (!Number.isFinite(base)) return s[key];
      const w = Math.sin((evolveState.t / track.period) * Math.PI * 2 + track.phase);
      return clamp(base + w * track.amp * 100, 0, 100, s[key]);
    }

    // 开关自演化。打开时把每条被接管的滑块「当前值」记成起点 —— 不跳变。
    function setEvolve(on) {
      const s = readSettings();
      evolveState.active = !!on;
      if (evolveState.active) {
        evolveState.t = 0;
        evolveState.base = Object.create(null);
        for (const key of Object.keys(EVOLVE_TRACKS)) evolveState.base[key] = s[key];
        // 重新打开 = 重新接管：清掉「被抢回去」的记录，
        // 否则上次被抢走的参数会在下次开启时仍然归对方，和「重新开始演化」的直觉不符。
        for (const key of Object.keys(heldBy)) delete heldBy[key];
      } else {
        // 关掉时把当前漂移到的值冻结进设置，让用户从「看到的状态」接着调，
        // 而不是突然跳回打开前的旧值。
        // 注意顺序：必须先算出所有值，再清 base、再写入 —— 反过来会读到设置里的旧值。
        const snapshot = {};
        for (const key of Object.keys(EVOLVE_TRACKS)) {
          snapshot[key] = Math.round(effectiveSlider(key));
        }
        evolveState.base = Object.create(null);
        writeSettings(snapshot);
      }
    }

    // 把自演化接管的值合进一份设置快照。
    // paint() 和 render() 都走这里，保证「推进引擎的值」和「面板显示的值」始终一致。
    function withEvolved(settings) {
      if (!evolveState.active) return settings;
      const out = { ...settings };
      for (const key of Object.keys(EVOLVE_TRACKS)) {
        const v = effectiveSlider(key);
        // lightningCount 的合法区间是 1..5，和 0..100 的滑杆不是同一套刻度
        out[key] = key === "lightningCount"
          ? Math.max(1, Math.min(5, Math.round(1 + (v / 100) * 4)))
          : Math.round(v);
      }
      return out;
    }

    // 推进演化时间（由驱动慢拍调用，不依赖 rAF，关掉面板也在走）
    function stepEvolve(dtSeconds) {
      if (!evolveState.active) return;
      evolveState.t += dtSeconds;
    }

    // 「设为默认」：把当前设置整份冻结成基准。
    // 同时写回 STORE_KEY，保证两者一致：不然 STORE_KEY 还停在冻结前的旧值，
    // 下一次一拖滑杆，writeSettings 就会拿那份旧值当底去合并。
    // snapshot 可选：不传就是「把当前设置冻结成基准」；
    // 传了就是「把指定的一份冻结成基准」（出厂设置也能用它设为启动默认）。
    function saveUserDefaults(snapshot) {
      const snap = normalize(snapshot || readSettings());
      try {
        window.localStorage.setItem(USER_DEFAULTS_KEY, JSON.stringify(snap));
        window.localStorage.setItem(STORE_KEY, JSON.stringify(snap));
      } catch (error) { /* 存不进去就只在本次会话生效，下面的返回值仍然可用 */ }
      return snap;
    }

    // 「恢复默认」要回到的那一份：用户冻结过就用冻结的，没冻结过才用出厂 DEFAULTS。
    function readUserDefaults() {
      const stored = readDefaultsRaw();
      return stored ? normalize(stored) : normalize(DEFAULTS);
    }

    // ------------------------------------------------------------ glass sheet

    function alpha(value) {
      return Number(value.toFixed(2));
    }

    // 沉浸模式（纯壁纸）：把 DSH 的界面全部让出来，只留天气本身。
    // 用法：按 Ctrl+Shift+H 切换。保留天气悬浮按钮，否则用户无法退出。
    function immersiveCss(on) {
      if (!on) return "";
      // 沉浸态必须有一个「回到界面」的入口，否则用户被困在壁纸里。
      // 屏幕正中放一个大按钮，毛玻璃底 + 呼吸动画，一眼就能看到。
      return `
body .dshDesktopFrame,
body .dshDesktopSidebarSurface,
body .dshDesktopDetailsSurface,
body .dshDesktopMacCaptionRow,
body .dshDesktopWindowsCaptionRow,
body [data-slot="sidebar"],
body [data-rightbar-col],
body [data-shell-bottom],
body [data-shell-overlay] {
  display: none !important;
}

/* ── 输入区例外 ──────────────────────────────────────────────────────
   留着的是「输入框 + 下面的缓存命中/轮/步」那一整座座位，不另画一个。
   原始输入框带语音按钮，自己仿一个等于把它们全丢掉。

   记录一次实测教训：第一版只放行了 main → main.conversation → 座位这条链，
   结果输入框没出来。原因是 .dshDesktopConversationSurface 仍然藏着 ——
   它是 main 的祖先，祖先 display:none 时后代放行再多也没用。
   所以真正的做法是：祖先层不再隐藏，而是把它钉到屏幕底部、只露底下一条。

   选择器只用宿主稳定的挂载标记（data-slot / data-composer-seat / class 前缀），
   不用 .an3WzG_xxx 那种构建哈希类名 —— 哈希会随宿主版本变，变了就是
   「壁纸模式下输入框凭空消失」，而且不报错。
   ────────────────────────────────────────────────────────────────── */

/* 1. main 与它下面每一层：放行，但只让座位的盒子撑开。
   实测的祖先链只有 data-slot 和会话结构，没有 .dshDesktopConversationSurface，
   所以这里不依赖任何宿主外壳类名。 */
body [data-slot="main"] { display: block !important; height: auto !important; background: transparent !important; }
body [data-slot="main.conversation"] { display: block !important; height: auto !important; background: transparent !important; }
body [data-slot="main.conversation"] > div { display: flex !important; flex-direction: column; height: auto !important; background: transparent !important; }
body [data-composer-seat] { display: flex !important; flex-direction: column; height: auto !important; pointer-events: auto; }

/* 2. 只隐藏消息列表本体和顶栏。
   注意：conversation.hero.frame 与 data-conversation-scroll 是输入区座位的
   祖先层，不能按掉 —— 实测座位就在 scrollBody 里面。 */
body [data-slot="main"] [data-slot="conversation.header"],
body [data-slot="main"] [data-slot="conversation.view"],
body [data-slot="main"] [data-width-handle] {
  display: none !important;
}
body [data-slot="main"] [data-slot="conversation.hero.frame"],
body [data-slot="main"] [data-conversation-scroll],
body [data-slot="main"] .an3WzG_body,
body [data-slot="main"] .an3WzG_root,
body [data-slot="main"] .Zuoq9q_layer {
  display: flex !important;
  height: auto !important;
  min-height: 0 !important;
  overflow: visible !important;
}

/* 3. 整块会话铺满屏幕，输入区座位贴底、水平居中。
   main 全屏是为了有完整宽度可用；贴底由 justify-content:flex-end 决定，
   水平居中由 align-items:center 决定 —— 两个方向分开控制。 */
body [data-slot="root"] { display: contents !important; }
body [data-slot="main"] {
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147480050 !important;
  pointer-events: none;
  display: flex !important;
  flex-direction: column !important;
  justify-content: flex-end !important;
  align-items: center !important;
}
body [data-slot="main.conversation"] {
  display: flex !important;
  flex-direction: column !important;
  justify-content: flex-end !important;
  align-items: center !important;
  width: 100% !important;
  max-height: 46vh;
  pointer-events: none;
}
body [data-slot="main"] [data-slot="conversation.hero.frame"],
body [data-slot="main"] [data-conversation-scroll] {
  justify-content: flex-end !important;
  align-items: center !important;
  width: 100% !important;
}

/* 4. 输入区本体：毛玻璃底，和插件面板一个调子 */
body [data-composer-seat] > [data-slot="conversation.composer"] {
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 88%, transparent) !important;
  border: 1px solid #d9a93c55;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  /* 浮在底部中间，四角都要圆，并留出离底边的距离 */
  border-radius: 16px;
  margin: 0 10px 26px;
  pointer-events: auto;
  box-shadow: 0 10px 34px #00000044;
}
`;
    }

    function glassCss(glass) {
      const light = glass / 100;
      const dark = Math.min(0.95, light);
      // 深浅两套只是底色和 alpha 不同，结构完全一致 —— 收成一个生成器，
      // 改一处两边同时生效（原来各写一遍，改一边忘一边就会「深色玻璃失效」）。
      const themeVars = (base, layer1, layer2, layer3, platform, overlay, sidebar, selector) => `
  --dsw-alias-bg-base: ${base};
  --dsw-alias-bg-layer-1: ${layer1};
  --dsw-alias-bg-layer-2: ${layer2};
  --dsw-alias-bg-layer-3: ${layer3};
  --dsw-alias-bg-module-platform: ${platform};
  --dsw-alias-bg-multi-select: ${platform};
  --dsw-alias-bg-overlay: ${overlay};
  --dsw-specific-sidebar-fill: ${sidebar};
  --dsw-specific-selector: ${selector};`;
      const rgba = (r, g, b, a) => `rgba(${r}, ${g}, ${b}, ${alpha(a)}) !important`;
      const lightVars = themeVars(
        rgba(255, 255, 255, light), rgba(255, 255, 255, light), rgba(255, 255, 255, light), rgba(255, 255, 255, light),
        rgba(245, 246, 247, light + 0.02), "rgba(233, 236, 242, .97) !important",
        rgba(249, 250, 251, Math.max(0, light - 0.04)), rgba(245, 246, 247, light + 0.02));
      const darkVars = themeVars(
        rgba(9, 12, 16, dark), rgba(12, 16, 22, dark), rgba(16, 20, 27, dark), rgba(20, 25, 33, dark),
        rgba(13, 17, 23, dark + 0.02), "rgba(18, 22, 30, .97) !important",
        rgba(11, 15, 21, Math.max(0, dark - 0.05)), rgba(13, 17, 23, dark + 0.02));
      return `
:root, body {${lightVars}
}
:root[data-ds-dark-theme], body[data-ds-dark-theme] {${darkVars}
}
body:is([data-dsh-desktop-mode="advanced"], [data-dsh-desktop-mode="extended"]) .dshDesktopFrame {
  background: var(--dsw-alias-bg-base) !important;
}
body:is([data-dsh-desktop-mode="advanced"], [data-dsh-desktop-mode="extended"]) .dshDesktopSidebarSurface {
  --dsw-specific-sidebar-fill: transparent !important;
}
body:is([data-dsh-desktop-mode="advanced"], [data-dsh-desktop-mode="extended"]) :is(
  .dshDesktopSidebarSurface,
  .dshDesktopConversationSurface,
  .dshDesktopDetailsSurface,
  .dshDesktopMacCaptionRow,
  .dshDesktopWindowsCaptionRow,
  .dshDesktopConversationSurface > *,
  .dshDesktopConversationSurface [data-phase="hero"],
  .dshDesktopConversationSurface [data-phase="active"],
  .dshDesktopConversationSurface [data-phase="settling"],
  .dshDesktopDetailsSurface > *
) {
  background: transparent !important;
}
html:is([data-platform="darwin"], [data-windows-titlebar]) body #root div:has(> [data-shell-overlay]) {
  background: var(--dsw-alias-bg-base) !important;
}
html:is([data-platform="darwin"], [data-windows-titlebar]) body #root div:has(> [data-shell-overlay]) > :first-child [data-slot="sidebar"] {
  --dsw-specific-sidebar-fill: transparent !important;
}
html:is([data-platform="darwin"], [data-windows-titlebar]) body #root div:has(> [data-shell-overlay]) > :is(:first-child, :nth-child(2), [data-rightbar-col], [data-shell-bottom]),
html:is([data-platform="darwin"], [data-windows-titlebar]) body #root div:has(> [data-shell-overlay]) > :nth-child(2) [data-phase],
html:is([data-platform="darwin"], [data-windows-titlebar]) body #root [data-rightbar-col] [data-dockkit-host="dock"] > [data-dockkit-content] {
  background: transparent !important;
}
html[data-windows-titlebar] body #root div:has(> [data-shell-overlay])::before {
  background: transparent !important;
}
body [data-slot="main.conversation"] {
  --dsw-specific-input-major: var(--dsw-alias-bg-layer-1) !important;
  --dsw-specific-bubble: var(--dsw-alias-bg-layer-2) !important;
  --dsw-alias-markdown-code-block: var(--dsw-alias-bg-layer-1) !important;
  --dsw-alias-markdown-code-block-banner: var(--dsw-alias-bg-layer-2) !important;
}
body :is([data-shortcut-modal="settings"], [role="dialog"], [role="alertdialog"]):not(#${IDS.panel}) {
  background: rgba(250, 251, 253, .97) !important;
}
body[data-ds-dark-theme] :is([data-shortcut-modal="settings"], [role="dialog"], [role="alertdialog"]):not(#${IDS.panel}) {
  background: rgba(24, 28, 35, .97) !important;
}
.wSkVaW_root,
.pI_x6G_sidebarCol,
.hHd-Xa_root {
  background: transparent !important;
}`;
    }

    // ---------------------------------------------------------------- styles

    function uiCss() {
      // 面板内所有 .oss-* 规则都要带 #${IDS.panel} 前缀（54 处），
      // 正文统一写成 @@PN@@ 占位，返回前一次性替换成真实 id。
      // 好处：少打一半字、改动 id 不会漏、也不会误伤 #${IDS.fab}。
      const css = `
#${IDS.fab} {
  position: fixed; right: 14px; bottom: 14px; z-index: 2147480100;
  width: 30px; height: 30px; padding: 0; border-radius: 999px;
  display: grid; place-items: center; cursor: pointer;
  /* 金色流光：和「回到界面」按钮同一套金，插件门面统一风格。
     用 stroke 渐变（SVG 描边吃 currentColor），比 background-clip 更适合图标。 */
  color: #c9922a;

  background: color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent);
  border: 1px solid #d9a93c99;
  box-shadow: 0 2px 12px #00000033, 0 0 0 1px #d9a93c22; backdrop-filter: blur(10px);
  opacity: 1; transition: opacity 160ms ease, transform 160ms ease, color 160ms ease, box-shadow 160ms ease;
}
#${IDS.fab}:hover, #${IDS.fab}:focus-visible, #${IDS.fab}[aria-expanded="true"] {
  opacity: 1; color: #e8b64a; transform: translateY(-1px); box-shadow: 0 3px 16px #00000040, 0 0 0 1px #d9a93c66;
}
#${IDS.fab} svg { width: 17px; height: 17px; display: block; }
@@PN@@ {
  position: fixed; right: 14px; bottom: 50px; z-index: 2147480101;
  width: 268px; max-width: calc(100vw - 28px);
  padding: 10px 12px; border-radius: 14px;
  color: var(--dsw-alias-label-primary, #0f1115);
  /* 半透明磨砂底：能透出海面和天空，又保证文字可读。
     不跟随 --dsw-alias-bg-* 变量 —— 那几个被玻璃模块接管了，玻璃拉到 0 会连面板一起消失。 */
  background: rgba(252, 253, 255, 0.42);
  backdrop-filter: blur(18px) saturate(1.35);
  -webkit-backdrop-filter: blur(18px) saturate(1.35);
  border: 1px solid rgba(255, 255, 255, 0.35);
  box-shadow: 0 18px 44px #0000002e, inset 0 1px 0 rgba(255, 255, 255, 0.45);
  font: 12px/1.5 -apple-system, "Segoe UI", "PingFang SC", sans-serif;
  max-height: calc(100vh - 78px); overflow-y: auto; overscroll-behavior: contain;
}
/* 深色主题下的面板底 */
body[data-ds-dark-theme] @@PN@@ {
  color: var(--dsw-alias-label-primary, #e8eef5);
  background: rgba(16, 19, 25, 0.42);
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 18px 44px #0000005e, inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
@@PN@@[hidden] { display: none; }
@@PN@@ .oss-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
@@PN@@ .oss-title { font-size: 12.5px; font-weight: 600; }
@@PN@@ .oss-close {
  border: 0; background: transparent; color: var(--dsw-alias-label-tertiary, #66788b);
  font: inherit; font-size: 15px; line-height: 1; cursor: pointer; padding: 2px 5px; border-radius: 6px;
}
@@PN@@ .oss-close:hover { color: var(--dsw-alias-label-primary, #0f1115); }
@@PN@@ .oss-section {
  margin-top: 5px; padding-top: 4px; border-top: 1px solid var(--dsw-alias-border-l1, #0000000f);
}
@@PN@@ .oss-section-title {
  font-size: 11px; letter-spacing: .08em; text-transform: uppercase;
  /* 金色：与右下角圆纽的 #c9922a 同色系，深色主题下稍微提亮保证可读 */
  color: #c9922a; margin-bottom: 2px;
}
body[data-ds-dark-theme] @@PN@@ .oss-section-title { color: #e8b64a; }
@@PN@@ .oss-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; }
/* 并排滑杆：两个各占一半，中间一条 8px 缝。用 grid 保证等宽，不等内容长度影响 */
@@PN@@ .oss-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 2px; }
/* 三格并排：光效区最底一行（太阳亮度 / 月亮亮度 / 光晕半径）。
   面板太宽，这一行必须把滑块挤短才放得下三根；格距也比两格时小一点，
   否则三个标签只能截断。其它行继续用两格，不受影响。 */
@@PN@@ .oss-pair.oss-trio { grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
@@PN@@ .oss-pair-item { min-width: 0; }
@@PN@@ .oss-pair-item .oss-row { margin-top: 0; gap: 4px; }
@@PN@@ .oss-pair-item .oss-label { overflow: hidden; text-overflow: ellipsis; }
/* 半格里的滑块与上方标签之间压缩到 3px，整块更紧凑 */
@@PN@@ .oss-pair-item input[type="range"] { margin-top: 3px; }
@@PN@@ .oss-label { color: var(--dsw-alias-label-secondary, #4a5a6b); font-size: 11.5px; white-space: nowrap; }
@@PN@@ .oss-value { font-size: 11.5px; font-variant-numeric: tabular-nums; }
@@PN@@ .oss-seg {
  display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, #e8eef5);
}
@@PN@@ .oss-seg button {
  font: inherit; font-size: 11.5px; line-height: 1; padding: 4px 8px; border: 0; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary, #4a5a6b); cursor: pointer;
}
@@PN@@ .oss-seg button.is-on {
  background: var(--dsw-alias-bg-overlay, #fff); color: var(--dsw-alias-label-primary, #0f1115);
  box-shadow: 0 0 0 .5px var(--dsw-alias-border-l2, #0000001a);
}
@@PN@@ .oss-switch { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px; }
/* 开关放进半格时：外边距归零（由 oss-pair 统一控制），标签太长就省略 */
@@PN@@ .oss-pair-item.oss-switch { margin-top: 0; }
@@PN@@ .oss-pair-item.oss-switch label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 开关那一行下面紧跟滑块组，行距压到 2px */
@@PN@@ .oss-pair + .oss-pair { margin-top: 2px; }
/* 三格一行：[开关] [滑块] [滑块]。
   开关列和滑块列都贴底对齐，名字和滑杆标签在同一条水平线上，挤但不乱。
   开关列固定宽度，只放「闪电」两个字；剩下的宽度两个滑块平分。 */
@@PN@@ .oss-line {
  display: grid; grid-template-columns: auto 1fr 1fr; gap: 8px; align-items: end; margin-top: 7px;
}
/* 名字就是开关：关着描边，开了一整块点亮，一眼能看出状态 */
@@PN@@ .oss-flip {
  font: inherit; font-size: 11.5px; line-height: 1; white-space: nowrap;
  padding: 0 9px; height: 19px; border-radius: 6px; cursor: pointer;
  border: .5px solid var(--dsw-alias-border-l2, #0000001a);
  background: transparent; color: var(--dsw-alias-label-secondary, #4a5a6b);
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
@@PN@@ .oss-flip:hover { border-color: var(--dsw-alias-brand-primary, #8fe9e4); }
@@PN@@ .oss-flip.is-on {
  background: var(--dsw-alias-brand-primary, #8fe9e4); color: #0f1115; font-weight: 600;
  border-color: transparent;
}
@@PN@@ .oss-switch label { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #4a5a6b); }
@@PN@@ .oss-switch input[type="checkbox"] {
  width: 15px; height: 15px; margin: 0; cursor: pointer; accent-color: var(--dsw-alias-brand-primary, #8fe9e4);
}
@@PN@@ input[type="range"] {
  appearance: none; -webkit-appearance: none; display: block; width: 100%;
  height: 14px; margin: 6px 0 0; padding: 0; background: transparent; cursor: pointer;
}
@@PN@@ input[type="range"]::-webkit-slider-runnable-track {
  height: 3px; border-radius: 2px; background: var(--dsw-alias-border-l2, #00000026);
}
@@PN@@ input[type="range"]::-webkit-slider-thumb {
  appearance: none; -webkit-appearance: none; width: 13px; height: 13px; margin-top: -5px;
  border: 0; border-radius: 50%; background: var(--dsw-alias-brand-primary, #8fe9e4);
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-overlay, #fff);
}
@@PN@@ input[type="range"]::-moz-range-track {
  height: 3px; border-radius: 2px; background: var(--dsw-alias-border-l2, #00000026);
}
@@PN@@ input[type="range"]::-moz-range-thumb {
  width: 13px; height: 13px; border: 0; border-radius: 50%; background: var(--dsw-alias-brand-primary, #8fe9e4);
}
@@PN@@ input[type="range"]:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #8fe9e4); outline-offset: 3px; }
@@PN@@ .oss-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 11px; }
/* 一行极简提醒（闪电只在雨里出现）：最轻的视觉重量，不抢滑杆 */
@@PN@@ .oss-note {
  margin: 6px 0 0; font-size: 10.5px; line-height: 1.4; color: var(--dsw-alias-label-tertiary, #66788b);
}
@@PN@@ .oss-note.is-warn { color: #c08a2a; }
/* 两个模式按钮的旧样式已废弃：它们现在是 .oss-modes4 里的 .oss-mode-btn，
   尺寸/颜色统一由上面那组 .oss-mode-btn 规则管，这里不再重复定义尺寸。 */
/* 纯金流光：把金色渐变裁进文字，再让它缓慢流动。
   只做「渐变 + 位移」两层，不做粒子闪点——那会让 30px 的按钮过分抢眼。
   成本：8 行 CSS，0 JS，background-clip:text 由浏览器原生完成，几乎不花性能。 */
.oss-gold-shine {
  /* 纯金流光：五段金色渐变裁进文字，再让它缓慢流动。
     这是 CSS 能做到的、最接近真金的反光效果：静态是金，动态在流。
     成本：0 JS，background-clip:text 由浏览器原生合成，几乎不花性能。 */
  background: linear-gradient(100deg, #8f6a17 0%, #e8b64a 22%, #fff3c4 38%, #e8b64a 55%, #8f6a17 100%);
  background-size: 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: oss-gold-flow 5.5s linear infinite;
}

@keyframes oss-gold-flow {
  0% { background-position: 0% 50%; }
  100% { background-position: 250% 50%; }
}
/* 系统开启「减少动态效果」时停掉流动，保留静态金渐变 */
@media (prefers-reduced-motion: reduce) {
  .oss-gold-shine { animation: none; }
}

@@PN@@ .oss-hint { color: var(--dsw-alias-label-tertiary, #66788b); font-size: 10.5px; }
@@PN@@ .oss-reset {
  font: inherit; font-size: 10.5px; line-height: 1; padding: 3px 0; border: 0; background: transparent;
  color: var(--dsw-alias-label-tertiary, #66788b); cursor: pointer; text-decoration: underline;
}
@@PN@@ .oss-reset:hover { color: var(--dsw-alias-label-primary, #0f1115); }
/* 底部两个按钮：左边保存、右边恢复，靠右挤在一起 */
@@PN@@ .oss-foot-actions { display: inline-flex; align-items: center; gap: 12px; }
@@PN@@ .oss-save {
  font: inherit; font-size: 10.5px; line-height: 1; padding: 3px 0; border: 0; background: transparent;
  /* 「设为默认」标成金色、加粗、去掉下划线 —— 两个大面板 + 一个小面板底部都有这一个，
     它是这三个面板里唯一需要用户主动按的动作，用颜色把它从「恢复默认」里区分开。 */
  color: #c9922a; cursor: pointer; text-decoration: none; font-weight: 600;
}
@@PN@@ .oss-save:hover { color: #e8b64a; }
/* 保存成功时按钮短暂变一下，给个「已经存住了」的确认 */
@@PN@@ .oss-save.is-saved { color: var(--dsw-alias-brand-primary, #1aa39b); text-decoration: none; font-weight: 600; }

/* ============ 首层：四格模式小框 ============ */
/* 面板按钮在右下角，所有面板一律往上叠：
   FAB(bottom:14) → 四格框 → (展开的)滑块长条
   用 column-reverse 让 DOM 顺序保持「标题在前」，视觉上却是往上堆。 */
@@PN@@ .oss-modes4 {
      /* 五个按钮：两行是 3+2。用 minmax 让最后一格不满也不拉伸，
     视觉上第二行只占两格宽度，和第一行左对齐。 */
  display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 1mm;
  margin-top: 6px;
}
@@PN@@ .oss-mode-btn {
  display: flex; align-items: center; gap: 5px; justify-content: flex-start;
  font: inherit; font-size: 11px; line-height: 1.2;
  padding: 7px 8px; border-radius: 9px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l1, #00000014);
  background: var(--dsw-alias-bg-layer-2, #f2f4f7);
  color: var(--dsw-alias-label-primary, #0f1115);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  transition: background .15s, color .15s, border-color .15s;
}
@@PN@@ .oss-mode-btn:hover { border-color: var(--dsw-alias-border-l2, #00000024); }
/* 已开启的开关型按钮 */
/* 不用 --dsw-alias-brand-primary —— 那个变量在不同主题下可能是白/透明，
   实测出现过「点了没变化」的观感。这里用固定的金色，和右下角圆纽 #c9922a 同系，
   激活一眼可辨，不依赖任何主题变量。 */
@@PN@@ .oss-mode-btn[aria-pressed="true"] {
  background: linear-gradient(180deg, #f0c14b, #d9a132);
  color: #2a1c00; border-color: #b8860b; font-weight: 600;
  box-shadow: 0 0 0 1px #b8860b55, inset 0 1px 0 #ffe9a8;
}
body[data-ds-dark-theme] @@PN@@ .oss-mode-btn[aria-pressed="true"] {
  background: linear-gradient(180deg, #f0c14b, #d9a132);
  color: #241700; border-color: #b8860b;
}
/* 展开型按钮（其他地形 / 调试模式）激活态 */
@@PN@@ .oss-mode-btn[aria-expanded="true"] { border-color: #c9922a; color: #c9922a; }
@@PN@@ .oss-mode-btn .oss-caret { margin-left: auto; font-size: 9px; opacity: .7; }

/* ============ 统一黄框按钮（浮层用） ============
   创世 / 开始建造 / 图片 / 展示大陆 / 展示建筑 / 固化 / 拆除 / 重置 / 仓库 /
   说明书 / 攻略 —— 全部用这一个 class：透明底 + 黄框 + 黄字。

   为什么不复用 .oss-mode-btn：那套带主题变量（深色模式下是实底），
   而这一批浮在世界画面上，必须自带底色和字色，不能吃宿主主题，
   否则在深色界面上会变成「深底深字」，看不见。

   透明底 = 不挡背后的 3D 画面，这是用户明确要的。

   【为什么这里不带 @@PN@@ 前缀】
   这段 CSS 会被 replace(/@@PN@@/g, "#主面板ID") 处理，带上前缀就变成
   "#主面板ID .oss-hud-btn" —— 只匹配主面板内部的元素。
   但这批按钮全挂在 document.body 上（浮在世界画面上），根本不在主面板里，
   结果就是样式一条都不生效：「按钮没变色」。
   所以这里用无前缀的全局选择器 .oss-hud-btn。 */
.oss-hud-btn {
  height: 30px; padding: 0 14px; border-radius: 999px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  font: inherit; font-size: 12px; font-weight: 700; letter-spacing: .4px;
  white-space: nowrap;
  background: rgba(20, 24, 32, .42);
  border: 1px solid rgba(201, 146, 42, .75);
  color: #e8b64a;
  backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  transition: background .15s, border-color .15s, color .15s;
}
.oss-hud-btn:hover {
  background: rgba(217, 169, 50, .18);
  border-color: #e0b350;
  color: #f2d894;
}
/* 主按钮 / 已开启：实心金，和 .oss-mode-btn[aria-pressed=true] 同一套渐变 */
.oss-hud-btn.oss-primary,
.oss-hud-btn[aria-pressed="true"] {
  background: linear-gradient(180deg, #f0c14b, #d9a132);
  color: #2a1c00; border-color: #b8860b;
  box-shadow: 0 0 0 1px #b8860b55, inset 0 1px 0 #ffe9a8;
}
.oss-hud-btn.oss-primary:hover,
.oss-hud-btn[aria-pressed="true"]:hover {
  background: linear-gradient(180deg, #f7ce66, #e0aa3c);
  color: #2a1c00;
}

/* ============ 左侧子面板：其他地形 ============ */
/* 【为什么它需要单独一份样式】
   主面板的全部样式都写成「#主面板ID .oss-pair」这类后代选择器（@@PN@@ 展开成 #panelId）。
   这个子面板挂的是 body，不是主面板的子元素，所以那些规则一条都命中不了。
   又不能挂进主面板：主面板有 overflow-y:auto + backdrop-filter，
   子面板会被裁剪，或者定位参考系变成主面板。
   折中办法：子面板用【自己的】类名，下面逐条补全它需要的样式。
   改动主面板样式时，如果那几个控件也用在这个子面板里，记得同步这里。 */
/* 注意：本文件是模板字符串，CSS 注释里不能出现反引号，否则会提前闭合。
   上面那行特意写成「#主面板ID」而不是带反引号的形式。 */
.oss-subpanel {
  display: block;
  position: fixed; right: 296px; bottom: 50px; z-index: 2147480102;
  width: 212px; max-width: calc(100vw - 320px);
  padding: 9px 11px; border-radius: 12px;
  background: rgba(250, 251, 253, 0.88);
  backdrop-filter: blur(14px) saturate(1.3);
  -webkit-backdrop-filter: blur(14px) saturate(1.3);
  border: 1px solid rgba(255, 255, 255, 0.45);
  box-shadow: 0 14px 34px #0000002a, inset 0 1px 0 rgba(255, 255, 255, 0.4);
  font: 12px/1.5 -apple-system, "Segoe UI", "PingFang SC", sans-serif;
  color: var(--dsw-alias-label-primary, #0f1115);
  max-height: calc(100vh - 78px); overflow-y: auto; overscroll-behavior: contain;
}
body[data-ds-dark-theme] .oss-subpanel {
  color: var(--dsw-alias-label-primary, #e8eef5);
  background: rgba(16, 19, 25, 0.88);
  border-color: rgba(255, 255, 255, 0.16);
  box-shadow: 0 14px 34px #00000055, inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.oss-subpanel[hidden] { display: none !important; }
/* 子面板内部的控件样式（对应主面板里 @@PN@@ .oss-xxx 那一组，这里只补用到的） */
.oss-subpanel .oss-section { margin-top: 5px; padding-top: 4px; border-top: 1px solid var(--dsw-alias-border-l1, #0000000f); }
.oss-subpanel .oss-section-title {
  font-size: 11px; letter-spacing: .08em; text-transform: uppercase;
  color: #c9922a; margin-bottom: 2px;
}
body[data-ds-dark-theme] .oss-subpanel .oss-section-title { color: #e8b64a; }
.oss-subpanel .oss-switch,
.oss-subpanel .oss-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.oss-subpanel .oss-switch { margin: 3px 0; }
.oss-subpanel .oss-label { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oss-subpanel .oss-value { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #66788b); font-variant-numeric: tabular-nums; }
.oss-subpanel .oss-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 4px; }
.oss-subpanel .oss-pair-item { min-width: 0; }
.oss-subpanel .oss-pair-item .oss-label { overflow: hidden; text-overflow: ellipsis; }
.oss-subpanel input[type="range"] { width: 100%; margin: 2px 0 0; }
.oss-subpanel .oss-foot {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; margin-top: 7px; padding-top: 5px;
  border-top: 1px solid var(--dsw-alias-border-l1, #0000000f);
}
.oss-subpanel .oss-foot-actions { display: inline-flex; align-items: center; gap: 10px; }
.oss-subpanel .oss-hint { color: var(--dsw-alias-label-tertiary, #66788b); font-size: 10.5px; }
.oss-subpanel .oss-save,
.oss-subpanel .oss-reset {
  font: inherit; font-size: 10.5px; line-height: 1; padding: 3px 0; border: 0; background: transparent;
  color: var(--dsw-alias-label-tertiary, #66788b); cursor: pointer; text-decoration: underline;
}
.oss-subpanel .oss-save:hover,
.oss-subpanel .oss-reset:hover { color: var(--dsw-alias-label-primary, #0f1115); }
.oss-subpanel .oss-save.is-saved { color: var(--dsw-alias-brand-primary, #1aa39b); text-decoration: none; font-weight: 600; }

/* ============ 调试滑块长条 ============ */
/* 不是新面板，而是主面板内部往上的第二个「块」，与四格框之间留 1mm 缝。
   放在主面板里，滚动和位置都跟主面板一起走，不会错位。 */
@@PN@@ .oss-debug {
  /* 与四格框之间保持 1mm 缝（这是用户要求的那个分隔），
     但【分组之间】贴紧，靠各自边框区分，不再留空隙。 */
  margin-top: 1mm;
  padding-top: 0;
  border-top: 0;
  display: flex; flex-direction: column; gap: 0;
}
@@PN@@ .oss-debug[hidden] { display: none; }
/* 调试长条里的每个分组收成一个可折叠块 */
@@PN@@ .oss-fold {
  border: 1px solid var(--dsw-alias-border-l1, #00000014);
  /* 相邻分组贴在一起：只保留外侧圆角，中间用一条边线分隔，不再有缝 */
  border-radius: 0;
  background: var(--dsw-alias-bg-layer-2, #f2f4f7);
  overflow: hidden;
}
@@PN@@ .oss-fold:first-child { border-radius: 9px 9px 0 0; }
@@PN@@ .oss-fold:last-child { border-radius: 0 0 9px 9px; }
@@PN@@ .oss-fold:only-child { border-radius: 9px; }
/* 中间的分隔线只留一条，避免两条边框叠成粗线 */
@@PN@@ .oss-fold + .oss-fold { border-top: 0; }
@@PN@@ .oss-fold > summary {
  list-style: none; cursor: pointer;
  padding: 5px 9px; font-size: 11px; font-weight: 600;
  color: #c9922a; letter-spacing: .04em;
  display: flex; align-items: center; gap: 4px;
}
/* 标题里的括号注解（如「闪电只在雨里出现」）：小而淡，不抢标题 */
@@PN@@ .oss-summary-note {
  font-size: 9.5px; font-weight: 400; letter-spacing: 0;
  color: var(--dsw-alias-label-tertiary, #66788b);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  min-width: 0;
}
/* 当前不是雨天时点亮：提示「闪电为什么没反应」 */
@@PN@@ .oss-summary-note.is-warn { color: #c08a2a; }
@@PN@@ .oss-fold > summary::-webkit-details-marker { display: none; }
@@PN@@ .oss-fold > summary::after { content: "▸"; margin-left: auto; flex: 0 0 auto; font-size: 9px; transition: transform .15s; }
@@PN@@ .oss-fold[open] > summary::after { transform: rotate(90deg); }
/* 分组内边距收窄：省掉上下多余的空白 */
@@PN@@ .oss-fold-body { padding: 2px 9px 6px; }
@@PN@@ button:focus-visible, #${IDS.fab}:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #8fe9e4); outline-offset: 2px;
}
#${IDS.weather} canvas.oss-canvas { position: absolute; inset: 0; display: block; pointer-events: none; }
#${IDS.weather} .oss-mist { position: absolute; inset: -12%; pointer-events: none; transition: opacity 600ms ease; }
#${IDS.weather} .oss-flash {
  position: absolute; inset: 0; opacity: 0; pointer-events: none;
  --oss-flash-x: 50%; --oss-peak: .85;
  /* 闪光时长由 JS 每次闪击时按该次寿命设置，不再固定 1100ms */
  --oss-flash-ms: 1100ms;
  /* 天光从云底亮起，不是从屏幕顶边。-12% → 14%（云底在屏幕约 13% 处） */
  background: radial-gradient(120% 85% at var(--oss-flash-x) 14%,
    rgba(230, 243, 255, var(--oss-peak)), rgba(198, 224, 250, calc(var(--oss-peak) * .33)) 46%, rgba(255, 255, 255, 0) 76%);
}
#${IDS.weather} .oss-flash[data-flashing="true"] { animation: oss-flash var(--oss-flash-ms) ease-out 1; }
@keyframes oss-flash {
  0% { opacity: 0; } 4% { opacity: .72; } 9% { opacity: .16; }
  14% { opacity: .5; } 27% { opacity: .08; } 45% { opacity: 0; } 100% { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  #${IDS.fab} { transition: none; }
  #${IDS.weather} .oss-flash[data-flashing="true"] { animation: none; }
}

/* ---- 梦境面板 ----
   鱼睡着时浮在它头顶的一小块控制面板。
   纯透明背景 + 一圈柔光边框：不挡住后面的草地，但边界清楚。
   定位由 JS 按「鱼头顶的世界坐标投影到屏幕」给出，这里只管外观和进出场。 */
.oss-dream {
  position: fixed; z-index: 2147480060;
  width: 148px; padding: 10px 12px 11px;
  border-radius: 14px;
  /* 背景几乎全透明，只留一层极淡的冷白，让文字有落点又不挡景 */
  background: rgba(255, 255, 255, .055);
  border: 1px solid rgba(255, 255, 255, .28);
  /* 双层光圈：内圈细、外圈散。这是「光晕边框」的全部实现 */
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, .12) inset,
    0 0 18px rgba(200, 230, 255, .30),
    0 0 46px rgba(150, 200, 255, .16);
  -webkit-backdrop-filter: blur(3px) saturate(1.1);
  backdrop-filter: blur(3px) saturate(1.1);
  color: rgba(255, 255, 255, .92);
  font-size: 11px; line-height: 1.6;
  pointer-events: none;
  opacity: 0; transform: translate(-50%, -100%) scale(.94);
  transition: opacity 320ms ease, transform 320ms cubic-bezier(.2, .9, .3, 1);
}
.oss-dream.is-on {
  opacity: 1; transform: translate(-50%, -100%) scale(1);
  /* 玩家不能操作这块面板 —— 它是「鱼在做梦」的展示，手指才是唯一在动的手。
     允许 pointer-events 的话，玩家能直接拖滑杆，那就不是梦在操控了。 */
  pointer-events: none;
}
.oss-dream-title {
  margin-bottom: 6px; text-align: center;
  font-size: 10px; letter-spacing: .18em;
  color: rgba(255, 255, 255, .55);
}
.oss-dream-row { display: grid; grid-template-columns: 30px 1fr; align-items: center; gap: 8px; }
.oss-dream-row > span { color: rgba(255, 255, 255, .70); }
/* 滑杆：透明轨道 + 白色圆点，和整体一致，不引入第二种视觉语言 */
.oss-dream input[type="range"] {
  -webkit-appearance: none; appearance: none;
  width: 100%; height: 14px; background: transparent; cursor: default;
  pointer-events: none;
}
.oss-dream input[type="range"]::-webkit-slider-runnable-track {
  height: 2px; border-radius: 2px;
  background: rgba(255, 255, 255, .22);
  box-shadow: 0 0 8px rgba(200, 230, 255, .25);
}
.oss-dream input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 10px; height: 10px; margin-top: -4px; border-radius: 999px;
  background: #fff;
  box-shadow: 0 0 8px rgba(200, 230, 255, .85), 0 0 16px rgba(150, 200, 255, .45);
}
.oss-dream input[type="range"]::-moz-range-track {
  height: 2px; border-radius: 2px; background: rgba(255, 255, 255, .22);
}
.oss-dream input[type="range"]::-moz-range-thumb {
  width: 10px; height: 10px; border: 0; border-radius: 999px; background: #fff;
  box-shadow: 0 0 8px rgba(200, 230, 255, .85);
}
/* 梦游的手指：一个很小的白点，带一圈呼吸光。
   位置由 JS 按滑杆的实际盒子算出来，所以用 transform 而不是 left/top。 */
.oss-dream-hand {
  position: absolute; left: 0; top: 0;
  width: 9px; height: 9px; margin: -4.5px 0 0 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, .95);
  box-shadow: 0 0 10px rgba(210, 235, 255, .95), 0 0 22px rgba(150, 200, 255, .55);
  opacity: 0; pointer-events: none;
  transition: opacity 420ms ease, transform 60ms linear;
}
.oss-dream-hand.is-visible { opacity: .92; }
@media (prefers-reduced-motion: reduce) {
  .oss-dream { transition: none; }
  .oss-dream-hand { transition: opacity 200ms ease; }
}`;
      return css.replace(/@@PN@@/g, "#" + IDS.panel);
    }

    const ICONS = {
      rain: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M7 15.5a4 4 0 0 1-.4-8A5.5 5.5 0 0 1 17.4 8a3.8 3.8 0 0 1 .6 7.5"/><path d="M8 18.5 7 21M12 18.5 11 21M16 18.5 15 21"/></svg>',
      snow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/><path d="M9.4 5.3 12 7.4l2.6-2.1M9.4 18.7 12 16.6l2.6 2.1"/></svg>',
      none: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M7 17 17 7"/></svg>',
      wave: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1.4 8.6c1.2-1.8 2.4-1.8 3.6 0s2.4 1.8 3.6 0 1.9-1.3 3-.6 2.4 1.3 3 .6"/><path d="M1.4 12.4c1.2-1.5 2.4-1.5 3.6 0s2.4 1.5 3.6 0 1.9-1.1 3-.5" opacity=".55"/></svg>',
      // 天气总图标：云 + 太阳（晴转多云）。整个插件的门面，不随场景变化。
      // 太阳在右上，云在左下压住它的一角——一眼是「天气」而不是「下雨」。
      weather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'
        + '<circle cx="16.6" cy="7.2" r="3.1" />'
        + '<path d="M16.6 1.9v1.5M16.6 10.9v1.5M11.3 7.2h1.5M20.2 7.2h1.5" opacity=".75" />'
        + '<path d="M4.4 18.4h8.2a3.2 3.2 0 0 0 .3-6.4 4.6 4.6 0 0 0-8.6 1.3 2.55 2.55 0 0 0 .1 5.1z" />'
        + '</svg>',

    };

    // -------------------------------------------------------- weather engine

    const RAIN_RGB = { dark: [186, 222, 250], light: [46, 78, 110] };
    const SNOW_RGB = { dark: [226, 240, 253], light: [96, 124, 158] };

    function random(min, max) {
      return min + Math.random() * (max - min);
    }

    function rgba(rgb, value) {
      return "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", " + value.toFixed(3) + ")";
    }

    function sprite(size, paint) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      paint(canvas.getContext("2d"), size);
      return canvas;
    }

    // ---- 圆形柔光贴图（雪花用）
    function spritePaint(kind, rgb, hardness) {
      return (g, size) => {
        const c = size / 2;
        const gradient = g.createRadialGradient(c, c, 0, c, c, c);
        gradient.addColorStop(0, rgba(rgb, 1));
        gradient.addColorStop(hardness, rgba(rgb, 0.65));
        gradient.addColorStop(1, rgba(rgb, 0));
        g.fillStyle = gradient;
        g.beginPath();
        g.arc(c, c, c, 0, Math.PI * 2);
        g.fill();
      };
    }

    function glowSprite(rgb, hardness) {
      return sprite(64, spritePaint("glow", rgb, hardness));
    }

    // 雨雪消失线：1.0 = 屏幕底边。改成 <1 会让雨雪在半空断掉，观感像被一刀切。
    // ↓ 下面这几个必须放模块级，不能塞进 createRainScene：
    //   createSnowScene 也要用，塞进去就 ReferenceError（已经踩过两次）。
    const FLOOR_RATIO = 1.0;

    // 全局风：雨雪共用的唯一风源。分两级取，降级先行：
    //   1) 网格风 __ossWindField()（气压梯度给方向，每拍更新）—— 有则用
    //   2) 单值风 __ossWind()（云漂移给方向）—— 没有网格风时兜底
    //   3) 常量 (0.6, 1) —— 引擎还没加载时兜底，保证雨雪照常下
    // windTick 由 tick() 每帧递增，用来让缓存失效；一帧内雨和雪只向引擎问一次。
    let windTick = 0;
    let globalWindCache = null;

    // 网格风缓存：从 __ossWindField() 拿整块，按 uv 双线性采样。
    // 拿不到时返回 null，让调用方回退到单值风。
    let fieldCache = null;
    let fieldCacheTick = -1;

    function windFieldAt(u, v) {
      if (fieldCacheTick !== windTick) {
        fieldCacheTick = windTick;
        fieldCache = null;
        const api = (typeof window !== "undefined") ? window.__ossWindField : null;
        if (typeof api === "function") {
          try {
            const f = api();
            if (f && f.grid > 0 && f.data && f.data.length === f.grid * f.grid * 2) fieldCache = f;
          } catch (error) { fieldCache = null; }
        }
      }
      if (!fieldCache) return null;
      const n = fieldCache.grid, d = fieldCache.data;
      // 周期边界双线性：左右接、上下接
      const fx = Math.min(n - 1e-6, Math.max(0, u) * n), fy = Math.min(n - 1e-6, Math.max(0, v) * n);
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
      const at = (yy, xx) => (yy * n + xx) * 2;
      const a = at(y0, x0), b = at(y0, x1), c = at(y1, x0), e = at(y1, x1);
      const wx = (d[a] * (1 - tx) + d[b] * tx) * (1 - ty) + (d[c] * (1 - tx) + d[e] * tx) * ty;
      const wy = (d[a + 1] * (1 - tx) + d[b + 1] * tx) * (1 - ty) + (d[c + 1] * (1 - tx) + d[e + 1] * tx) * ty;
      return { wx, wy };
    }

    function globalWind() {
      if (!globalWindCache || globalWindCache.tick !== windTick) {
        let w = null;
        const api = (typeof window !== "undefined") ? window.__ossWind : null;
        if (typeof api === "function") {
          try { w = api(); } catch (error) { w = null; }
        }
        globalWindCache = {
          tick: windTick,
          x: w && Number.isFinite(w.x) ? w.x : 0.6,
          speed: w && Number.isFinite(w.speed) ? w.speed : 1,
        };
      }
      return globalWindCache;
    }

    // 雨的落点表现：由地形「表面类型」标签决定 —— 地形只声明标签，这里自己分支。
    //   splash 海面：水花溅起 + 涟漪环，最张扬
    //   seep   沙地：没有水花，只有一圈很快消失的暗痕（水渗下去了）
    //   drip   森林：水珠挂在叶面再滴落，弹起低、次数少
    //   grass  草地：水珠挂在细叶上，不弹跳、只有极小的涟漪 —— 草是软的，雨打上去不会溅
    // 放在 createRainScene 外面：引擎对象的 setDrive 要写 surfaceMode，
    // 塞进场景闭包里 setDrive 读不到（报 SURFACE is not defined）。
    const SURFACE = { splash: 0, seep: 1, drip: 2, grass: 3 };
    let surfaceMode = SURFACE.splash;
    // heatRate 也按地形分档（每档按「每秒松弛速率」）：
    //   grass 0.14 —— 草层比森林(0.10)凉得快、比沙漠(0.22)慢
    const SURFACE_HEAT = { splash: 0.05, seep: 0.22, drip: 0.10, grass: 0.14 };

    // 雾模块已移除（2D 贴屏那套做不出纵深，见 docs/FOG.md 的说明）。
    // 面板上的「雾量」滑杆和 fogPos 设置保留：将来地形做好之后，
    // 雾会以能读地形高度的形式重做，那时直接复用这条滑杆。
    // smoothstep 留在原地 —— computeFog 还在用它算大气信号。

    const smoothstep = (edge0, edge1, x) => {
      const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
      return t * t * (3 - 2 * t);
    };


    function createRainScene(sprites) {
      const drops = [];
      const rings = [];
      const splashes = [];
      const streakCache = new Map();
      let width = 0;
      let height = 0;
      let depthDirty = true;

      // 雨量预算：强度决定基础量，云量再乘一个系数 ——
      // 云散的时候雨自然变小，云满的时候雨最密。这是「天气连着天」的最简单体现。
      // 下限 0.35 保证就算完全无云也还有一点雨，不会突然一滴不剩。
      // 闪电连锁 · 雨这一路：
      //   雷雨昏暗时云量被推到 150 → cloudMask 到 1 → cloudFactor 顶格，雨自然变密，
      //   这一级不需要额外代码，是「云满则雨密」白送的。
      //   雨量在这里是「每次 rebuild 的目标滴数」，改了下一帧就按新目标增减，
      //   不需要重启场景，也不影响闪电自己的排程。
      function rainBudget(state) {
        const cloud = typeof state.cloudMask === "number" ? state.cloudMask : 1;
        const cloudFactor = 0.35 + 0.65 * Math.max(0, Math.min(1, cloud));
        // 驱动层：气压降得越急，雨越密。0 → ×1.0，1 → ×1.4。
        // 不改变强度档位的语义，只是在档位之上叠一层「天气在压下来」的加成。
        const drop = typeof state.pressureDrop === "number" ? Math.max(0, Math.min(1, state.pressureDrop)) : 0;
        const dropFactor = 1 + drop * 0.4;
        // 水汽模块：云滴长大落地给出降水率。雨量在档位之上再乘一层水汽供给系数。
        // 水汽不够时只有一半量（干云），水汽足时给到顶格 —— 「没有水汽，云是空壳」。
        const vap = typeof state.vaporPrecip === "number" ? Math.max(0, Math.min(1, state.vaporPrecip)) : 0;
        const vaporFactor = 0.5 + vap * 0.5;
        // 温度放大：越极端越猛（画感知真实，不按物理真实）。
        // 雨：温度越高越猛（热带暴雨），15°C 是基准，40°C 时 ×1.55。
        // 这里只管雨；雪的对应放大在 snowBudget 里。
        const tempNorm = typeof state.temperature === "number" ? Math.max(0, Math.min(1, state.temperature)) : 0.5;
        const heatFactor = 0.75 + Math.max(0, (tempNorm - 0.5) / 0.5) * 0.8;
        const density = densityAt(state.precipPos) * heatFactor;
        // 上限放到 2000：热带的暴雨加上温度放大，原 1400 会削掉顶部。
        const budget = clamp(Math.round((width * height) / 6200 * density * cloudFactor * dropFactor * vaporFactor), 8, 2000, 24);
        // 雨势 0..1：把「当前滴数相对满档」归一化，给光模块用。
        state.downpour = Math.max(0, Math.min(1, budget / 2000));
        return budget;
      }

      const PIXELS_PER_METRE = 2200;
      const SHUTTER = 0.65;
      const GRAVITY = 9.8;
      const LEN_SIZES = [16, 32, 64, 128, 192];
      // 宽度档位：最大 3.0 对应近处雨丝，不再需要 5/7 那种粗档
      // 宽度档位恢复原版五档。档位越密，中段雨滴越容易被 bucket 向上取整变粗。
      const WIDTH_SIZES = [0.7, 1.0, 1.4, 1.9, 2.6];

      function bucket(sizes, value) {
        for (const size of sizes) if (size >= value) return size;
        return sizes[sizes.length - 1];
      }

      function terminalVelocity(diameter) {
        return 9.65 - 10.3 * Math.exp(-0.6 * diameter);
      }

      // 风场量级换算：气压梯度经中心差分 ×0.5 后，原生量级只有 0.001~0.1。
      // 直接喂给雨雪等于没风，所以乘一个放大系数。
      // WIND_SCALE 让「典型的满梯度」落到 ±1 附近 —— 这样下面可以按
      // 「风速 0..1 × 风向 ±1」来合，而不是拿一个常数偏移去糊。
      const WIND_SCALE = 16;

      function gust(clock, nx, ny) {
        // 风推动雨：返回雨丝的水平速度 vx（归一量）。
        // 旧实现是 0.35 + wx×4.5 —— 那个 0.35 是个固定偏移，
        // 意思是「不下雨也往右斜」。结果风的方向信息只有 0.15 那一小块，
        // 全被常数盖住了，看起来就是「风怎么调都吹不动雨」。
        // 现在改成：方向来自风场（可正可负），大小来自风速。
        // 没有风就是 0（雨直下），风往哪吹雨往哪斜。
        // 风切变（ny 是归一屏幕高度，0=顶 1=底）：
        //   高空风（ny 小）比地面风强。雨滴从高空下来时带着高空风的横向速度，
        //   落到低处才慢慢被地面风拉回 —— 于是同一根雨丝的上段更斜、下段更直。
        //   这是「风切变」在 2D 屏幕上唯一能被看见的形式，也是雷暴的判据之一。
        const field = (nx !== undefined && ny !== undefined) ? windFieldAt(nx, ny) : null;
        let wx, wy, speed;
        if (field) {
          wx = field.wx * WIND_SCALE;
          wy = field.wy * WIND_SCALE;
          speed = globalWind().speed;
        } else {
          const g = globalWind();
          wx = g.x;
          wy = 0;
          speed = g.speed;
        }
        // 切变剖面：ny=0（顶）→ 1.0 满速；ny=1（底）→ 0.45 地面风。
        // 越往上风越强，越往下越接近地面。
        const height = (ny === undefined) ? 0.5 : Math.max(0, Math.min(1, ny));
        const shear = 1.0 - 0.55 * height;
        // 合成：水平驱动 = 方向 × 速度 × 切变
        const drive = wx * (0.35 + 0.65 * speed) * shear;
        const cross = wy * 0.12 * (0.35 + 0.65 * speed) * shear;
        // 本地阵风：让雨有自己的节奏，不跟着风速一刀切
        const local = 0.18 * Math.sin(clock * 0.57 + 1.7);
        return drive + cross + local;
      }

      function responseTime(diameter) {
        return 0.12 + 0.14 * diameter;
      }

      function streakSprite(streakWidth, length, rgb) {
        const key = streakWidth + "|" + length + "|" + rgb[0];
        const hit = streakCache.get(key);
        if (hit) return hit;
        const pad = 3;
        const headWidth = streakWidth * 1.15;
        const tailWidth = streakWidth * 0.32;
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(headWidth + pad * 2);
        canvas.height = length + pad * 2;
        const g = canvas.getContext("2d");
        const cx = canvas.width / 2;
        const top = pad;
        const bottom = pad + length;
        const fill = g.createLinearGradient(0, top, 0, bottom);
        fill.addColorStop(0, rgba(rgb, 0));
        fill.addColorStop(0.45, rgba(rgb, 0.45));
        fill.addColorStop(0.88, rgba(rgb, 0.95));
        fill.addColorStop(1, rgba(rgb, 0.6));
        g.fillStyle = fill;
        g.beginPath();
        g.moveTo(cx - tailWidth / 2, top);
        g.quadraticCurveTo(cx - headWidth / 2, bottom - length * 0.35, cx - headWidth / 2, bottom - headWidth / 2);
        g.arc(cx, bottom - headWidth / 2, headWidth / 2, Math.PI, 0);
        g.quadraticCurveTo(cx + headWidth / 2, bottom - length * 0.35, cx + tailWidth / 2, top);
        g.closePath();
        g.fill();
        const made = { canvas, width: canvas.width, height: canvas.height, length };
        streakCache.set(key, made);
        return made;
      }

      // 纵深驱动：z 远近 → d∈[0,1] 归一 → near=(1-d)^8 只在最近一小段有值。
      // 三个参数都从 near 派生，改纵深只动这里，别碰 width 公式。
      //   near 的 8 次幂很关键：降到 1.6 会让中段雨丝整体变粗，观感立刻不对。
      //   width 保持原版公式，是因为一旦重写，bucket() 会向上取整，整屏雨都粗一档。
      function makeDrop(scheme, fromTop) {
        const boost = scheme === "light" ? 1.25 : 1;
        const z = 1.2 + Math.pow(Math.random(), 1.9) * 32.8;
        const diameter = 0.35 + Math.pow(Math.random(), 2.2) * 2.15;
        const k = PIXELS_PER_METRE / z;
        const d = (z - 1.2) / 32.8;
        const near = Math.pow(1 - d, 8.0);
        return {
          z, k, diameter, d,
          vt: terminalVelocity(diameter),
          vx: 0,
          tau: responseTime(diameter),
          angle: 0,
          x: random(-0.08, 1.08) * width,
          y: fromTop ? -random(20, 160) : random(0, height),
          // 原版公式原样保留（含 clamp 上下限），纵深不加到宽度上
          width: clamp((diameter * 1.15 * k) / 900, 0.5, 2.4, 1),
          // 透明度承担主要纵深：原版 1/z 曲线 + 近处微提
          alpha: Math.min(0.62, (0.16 + 0.45 / z) * boost + 0.07 * near),
          // 近处拖影拉长，远处不拉
          lengthMul: 1 + 0.6 * near,
        };
      }

      function splash(x, z, k, impactSpeed, diameter) {
        if (splashes.length > 160) return;
        const floor = height * FLOOR_RATIO;
        // 渗：水不反弹，地面只留下一个迅速消失的暗点，不建环也不建水珠
        if (surfaceMode === SURFACE.seep) {
          if (rings.length > 40) return;
          rings.push({ x, y: floor + 2, r: 1.2, target: 3, life: 0.16, max: 0.16 });
          return;
        }
        rings.push({
          x, y: floor + 2, r: 1.5,
          target: clamp((0.006 + 0.006 * (impactSpeed / 9)) * k, 2.5, 26, 6),
          life: 0.3, max: 0.3,
        });
        // 滴：水珠挂在叶面，弹得低、数量少
        const dripMode = surfaceMode === SURFACE.drip;
        const eject = impactSpeed * (dripMode ? 0.07 : 0.16);
        const count = dripMode
          ? 2 + Math.floor(Math.random() * 2)
          : 4 + Math.floor(Math.random() * 4 + diameter * 1.4);
        for (let index = 0; index < count; index += 1) {
          const spread = random(-1.35, 1.35);
          const speed = eject * random(0.3, 1.2);
          splashes.push({
            x: x + random(-8, 8) * (k / 900),
            y: floor,
            vx: Math.sin(spread) * speed * k,
            vy: -Math.cos(spread) * speed * random(0.75, 1.25) * k,
            g: GRAVITY * k,
            life: random(0.45, 0.85),
            phase: random(0, Math.PI * 2),
            r: clamp((0.9 + Math.random() * 1.7 * (0.6 + diameter * 0.15)) * (k / 1100), 0.6, 3.2, 1),
          });
        }
      }

      return {
        reset(state) {
          width = state.w;
          height = state.h;
          drops.length = 0;
          depthDirty = true;
          rings.length = 0;
          splashes.length = 0;
          const budget = rainBudget(state);
          for (let index = 0; index < budget; index += 1) drops.push(makeDrop(state.scheme, false));
        },
        retune(state) {
          width = state.w;
          height = state.h;
          const budget = rainBudget(state);
          while (drops.length > budget) { drops.pop(); depthDirty = true; }
          while (drops.length < budget) { drops.push(makeDrop(state.scheme, false)); depthDirty = true; }
        },
        step(state, dt) {
          width = state.w;
          height = state.h;
          // 雨落到屏幕底部才消失（触发水花环）
          const floor = height * FLOOR_RATIO;
          for (let index = 0; index < drops.length; index += 1) {
            const drop = drops[index];
            // 每一滴按自己所在的位置取风：有网格风就各吹各的，没有就全屏同向
            const wind = gust(state.clock, drop.x / (width || 1), drop.y / (height || 1));
            drop.vx += (wind - drop.vx) * (1 - Math.exp(-dt / drop.tau));
            drop.angle = Math.atan2(drop.vx, drop.vt);
            const vyScreen = drop.vt * drop.k;
            const vxScreen = drop.vx * drop.k;
            const prevY = drop.y;
            drop.y += vyScreen * dt;
            drop.x += vxScreen * dt;
            if (prevY <= floor && drop.y > floor) {
              const hit = (floor - prevY) / Math.max(1e-6, drop.y - prevY);
              const hitX = drop.x - vxScreen * dt * (1 - hit);
              if (drop.z < 5.5 && Math.random() < 0.6) splash(hitX, drop.z, drop.k, drop.vt, drop.diameter);
              drops[index] = makeDrop(state.scheme, true);
              depthDirty = true;
            } else if (drop.y - 40 > height || drop.x < -140 || drop.x > width + 140) {
              drops[index] = makeDrop(state.scheme, true);
              depthDirty = true;
            }
          }
          for (let index = rings.length - 1; index >= 0; index -= 1) {
            const ring = rings[index];
            ring.life -= dt;
            if (ring.life <= 0) { rings.splice(index, 1); continue; }
            ring.r += (ring.target - ring.r) * Math.min(1, dt * 6);
          }
          for (let index = splashes.length - 1; index >= 0; index -= 1) {
            const drop = splashes[index];
            drop.life -= dt;
            drop.vy += drop.g * dt;
            drop.x += drop.vx * dt;
            drop.y += drop.vy * dt;
            if (drop.life <= 0 || drop.y > height - 3) splashes.splice(index, 1);
          }
        },
        draw(g, state) {
          const rgb = RAIN_RGB[state.scheme] || RAIN_RGB.light;
          const blurDt = clamp(state.dt || 1 / 60, 1 / 240, 1 / 12, 1 / 60);
          if (depthDirty) {
            drops.sort((a, b) => b.z - a.z);
            depthDirty = false;
          }
          for (const drop of drops) {
            // 长度上限 180：超过这个值贴图会被过度拉伸，看起来像一根细线而不是雨滴
            const length = clamp(Math.hypot(drop.vx * drop.k, drop.vt * drop.k) * blurDt * SHUTTER * (drop.lengthMul || 1), 4, 180, 6);
            const streak = streakSprite(bucket(WIDTH_SIZES, drop.width), bucket(LEN_SIZES, length), rgb);
            const scaleY = length / streak.length;
            g.save();
            g.globalAlpha = drop.alpha;
            g.translate(drop.x, drop.y);
            g.rotate(-drop.angle);
            g.drawImage(streak.canvas, -streak.width / 2, -streak.height * scaleY, streak.width, streak.height * scaleY);
            g.restore();
            if (drop.z < 3.2) {
              g.strokeStyle = rgba(rgb, drop.alpha * 0.16);
              g.lineWidth = drop.width * 2.6;
              g.beginPath();
              g.moveTo(drop.x, drop.y);
              g.lineTo(drop.x - Math.sin(drop.angle) * length * 0.9, drop.y - Math.cos(drop.angle) * length * 0.9);
              g.stroke();
            }
          }
          g.globalAlpha = 1;
          for (const ring of rings) {
            const fade = clamp(ring.life / ring.max, 0, 1, 1);
            g.strokeStyle = rgba(rgb, 0.26 * fade);
            g.lineWidth = 0.9;
            g.beginPath();
            g.ellipse(ring.x, ring.y, ring.r, ring.r * 0.26, 0, 0, Math.PI * 2);
            g.stroke();
          }
          for (const drop of splashes) {
            g.globalAlpha = clamp(drop.life * 2.6, 0, 1, 1);
            const base = clamp(1 - drop.r * 0.11, 0.7, 0.97, 0.9);
            const flatten = clamp(base * (1 + 0.12 * Math.sin(drop.life * 40 + drop.phase)), 0.66, 1, 1);
            const heading = Math.atan2(drop.vy, drop.vx);
            g.fillStyle = rgba(rgb, 0.55);
            g.save();
            g.translate(drop.x, drop.y);
            g.rotate(heading);
            g.beginPath();
            g.ellipse(0, 0, drop.r * flatten, drop.r, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
            g.fillStyle = "rgba(255, 255, 255, 0.6)";
            g.beginPath();
            g.arc(drop.x - drop.r * 0.28, drop.y - drop.r * 0.32, Math.max(0.4, drop.r * 0.45), 0, Math.PI * 2);
            g.fill();
          }
          g.globalAlpha = 1;
        },
      };
    }

    function createSnowScene(sprites) {
      const flakes = [];
      const glints = [];
      let width = 0;
      let height = 0;
      let glintBudget = 0;

      const PIXELS_PER_METRE = 1800;

      function baseWind(clock) {
        // 和云共用同一股风；本地只叠一点缓慢起伏，让雪飘得柔和。
        // 同样不夹正负 —— 风换向时雪片应该跟着换向。
        // 基准偏移 0.28 而雨是 0.35：雪更轻更慢，横漂不该比雨还急。
        const g = globalWind();
        const base = 0.28 + g.x * 0.85 * g.speed;
        return base + 0.3 * Math.sin(clock * 0.047 + 2.1);
      }

      function turbulence(x, y, clock) {
        return 0.28 * Math.sin(x * 0.004 + clock * 0.5)
          + 0.22 * Math.cos(y * 0.005 - clock * 0.37 + x * 0.001)
          + 0.16 * Math.sin((x + y) * 0.002 + clock * 0.83);
      }

      // 雪的风：用「温和放大」而不是雨用的 WIND_SCALE=16。
      // 雪片每帧横移 = vx × k × dt，k 高达 800；vx=0.6 时每帧横移 8px，
      // 几乎和下落一样快 —— 雪会横着飞出屏幕，看起来就是「雪没了」。
      // 所以雪只用一个小系数：风向变了它跟着缓慢漂，但不会被吹飞。
      const SNOW_WIND_SCALE = 3;

      function windAt(x, y, clock) {
        const field = windFieldAt(x / (width || 1), y / (height || 1));
        if (field) {
          const speed = 0.35 + 0.65 * globalWind().speed;
          const drive = field.wx * SNOW_WIND_SCALE * speed;
          const cross = field.wy * SNOW_WIND_SCALE * 0.2 * speed;
          // 网格风是「相对基准的扰动」，所以仍然要叠基准漂移，否则静风区雪会停住
          const g = globalWind();
          const base = 0.28 + g.x * 0.85 * g.speed;
          return base + drive + cross + 0.3 * Math.sin(clock * 0.047 + 2.1) + turbulence(x, y, clock);
        }
        return baseWind(clock) + turbulence(x, y, clock);
      }

      // 雪的纵深参数保持原版，不要「顺手增强」：
      // 雪靠 size(0.7~11px) + 速度差 + 全屏散布天然就有层次（绝对值差 17px），
      // 放大到 20 倍反而变成糊屏的大雪团。用户明确说过这版「挺好」。
      // 同理：r 的 clamp 上下限、alpha 的 0.25~0.95 也都别动。
      function seedFlake(target, scheme, fromTop) {
        const type = Math.random() < 0.68 ? 0 : 1;
        const size = type === 0 ? random(2.5, 7.5) : random(1.2, 3.5);
        const z = 2.2 + Math.pow(Math.random(), 1.4) * 4.3;
        const k = PIXELS_PER_METRE / z;
        target.type = type;
        target.size = size;
        target.z = z;
        target.k = k;
        target.vt = type === 0 ? random(0.55, 1.0) * (1 + size / 30) : random(1.1, 1.7);
        target.vy = target.vt;
        target.vx = 0;
        target.tau = type === 0 ? 0.9 : 0.45;
        target.r = clamp((size * k) / 1000, 0.7, 11, 1);
        target.x = random(0, width);
        target.y = fromTop ? -random(6, 40) : random(-20, height);
        target.phase = random(0, Math.PI * 2);
        target.rot = random(0, Math.PI * 2);
        target.rotSpeed = type === 0 ? random(-1.2, 1.2) : random(-0.4, 0.4);
        target.alpha = clamp((0.35 + 0.5 / z) * (scheme === "light" ? 0.9 : 1), 0.25, 0.95, 0.6);
        target.twinkle = scheme === "dark" && type === 0 && Math.random() < 0.22;
        return target;
      }

      function makeFlake(scheme, fromTop) {
        return seedFlake({}, scheme, fromTop);
      }

      // 雪量预算：和雨一样接云量。雪比雨更依赖云，下限给 0.3 更明显。
      // 驱动层：温度越低雪越容易积 —— 冷天雪量放大，暖天缩水（0 → ×0.6，1 → ×1.3）。
      // 水汽模块：冰晶量 snowDrop 是固态原料，有冰晶才积得起来（0 → ×0.7，1 → ×1.3）。
      function snowBudget(state) {
        const cloud = typeof state.cloudMask === "number" ? state.cloudMask : 1;
        const cloudFactor = 0.3 + 0.7 * Math.max(0, Math.min(1, cloud));
        const temp = typeof state.temperature === "number" ? Math.max(0, Math.min(1, state.temperature)) : 0.5;
        // 冷度放大：越冷雪越大（画感知真实）。
        //   0°C（temp≈0.20）→ ×1.0
        //  -10°C（temp≈0.08）→ ×1.7
        //  -20°C（temp≈0.00）→ ×2.2  ← 超级暴雪
        // 温度归一换算：0 = -10°C，1 = 40°C，所以 -20°C 已经低于 0，钳在底。
        const coldFactor = 0.55 + (1 - temp) * 1.65;
        const ice = typeof state.snowDrop === "number" ? Math.max(0, Math.min(1, state.snowDrop)) : 0;
        const iceFactor = 0.7 + ice * 0.6;
        // 上限放到 2200：超级暴雪要能真的糊满屏幕。
        return clamp(Math.round((width * height) / 11000 * densityAt(state.precipPos) * cloudFactor * coldFactor * iceFactor), 12, 2200, 30);
      }

      return {
        reset(state) {
          width = state.w;
          height = state.h;
          flakes.length = 0;
          glints.length = 0;
          glintBudget = 0;
          const budget = snowBudget(state);
          for (let index = 0; index < budget; index += 1) flakes.push(makeFlake(state.scheme, false));
        },
        retune(state) {
          width = state.w;
          height = state.h;
          const budget = snowBudget(state);
          while (flakes.length > budget) flakes.pop();
          while (flakes.length < budget) flakes.push(makeFlake(state.scheme, false));
        },
        step(state, dt) {
          width = state.w;
          height = state.h;
          const clock = state.clock;
          // 雪落到屏幕底部才消失
          const floor = height * FLOOR_RATIO;
          for (let index = 0; index < flakes.length; index += 1) {
            const flake = flakes[index];
            const target = windAt(flake.x, flake.y, clock);
            flake.vx += (target - flake.vx) * (1 - Math.exp(-dt / flake.tau));
            flake.vy = flake.vt * (1 + 0.12 * Math.sin(clock * 0.6 + flake.phase));
            flake.rot += flake.rotSpeed * dt;
            const prevY = flake.y;
            flake.y += flake.vy * flake.k * dt;
            flake.x += flake.vx * flake.k * dt + Math.sin(clock * 0.9 + flake.phase) * 4 * dt;
            if (prevY <= floor && flake.y > floor) { seedFlake(flake, state.scheme, true); continue; }
            if (flake.y - 30 > height) { seedFlake(flake, state.scheme, true); continue; }
            if (flake.x < -16) flake.x = width + 14;
            else if (flake.x > width + 16) flake.x = -14;
          }
          for (let index = glints.length - 1; index >= 0; index -= 1) {
            glints[index].life -= dt;
            if (glints[index].life <= 0) glints.splice(index, 1);
          }
          glintBudget += dt * 2.2;
          while (glintBudget >= 1) {
            glintBudget -= 1;
            const candidates = flakes.filter((flake) => flake.twinkle);
            if (!candidates.length) break;
            const flake = candidates[Math.floor(Math.random() * candidates.length)];
            glints.push({ flake, r: random(3, 7), life: random(0.4, 1.0), max: 1.0 });
          }
        },
        draw(g, state) {
          const rgb = SNOW_RGB[state.scheme] || SNOW_RGB.light;
          const png = state.scheme === "dark" ? sprites.flakeLight : sprites.flakeDark;
          for (const flake of flakes) {
            const size = flake.r * (flake.type === 0 ? 2.6 : 2.0) + 1.5;
            g.save();
            g.translate(flake.x, flake.y);
            g.globalAlpha = flake.alpha;
            g.drawImage(png, -size / 2, -size / 2, size, size);
            if (flake.type === 0 && flake.r > 1.5) {
              g.rotate(flake.rot);
              g.globalAlpha = flake.alpha * 0.85;
              g.strokeStyle = rgba(rgb, 0.9);
              g.lineWidth = Math.max(0.5, flake.r * 0.16);
              g.beginPath();
              const arm = flake.r * 1.35;
              for (let spoke = 0; spoke < 3; spoke += 1) {
                const angle = (Math.PI / 3) * spoke;
                g.moveTo(-Math.cos(angle) * arm, -Math.sin(angle) * arm);
                g.lineTo(Math.cos(angle) * arm, Math.sin(angle) * arm);
              }
              g.stroke();
            }
            g.restore();
          }
          g.globalAlpha = 1;
          for (const glint of glints) {
            const t = clamp(glint.life / glint.max, 0, 1, 1);
            const fade = Math.sin(Math.PI * t);
            const x = glint.flake.x;
            const y = glint.flake.y;
            const r = glint.r * (1.25 - 0.25 * t);
            g.strokeStyle = rgba(rgb, 0.75 * fade);
            g.lineWidth = 0.8;
            g.beginPath();
            g.moveTo(x - r, y);
            g.lineTo(x + r, y);
            g.moveTo(x, y - r);
            g.lineTo(x, y + r);
            g.stroke();
          }
        },
      };
    }

    function createWeatherEngine(layer) {
      const doc = layer.ownerDocument || document;
      // 闪电需要往 WebGL 层推状态，这里直接取 window。
      // 不能用外层 apply() 里的 win —— 那个变量在这个作用域看不到，引用会抛 ReferenceError。
      const win = (doc.defaultView || window);
      // 雨势变化的通知口：外层（pushSun）注册，天气引擎在雨势重算后喊一声。
      // 这样雨雪不再只是「被云牵」，它自己也成了驱动光的状态源。
      let onDownpour = null;

      const mist = doc.createElement("div");
      mist.className = "oss-mist";
      const canvas = doc.createElement("canvas");
      canvas.className = "oss-canvas";
      canvas.setAttribute("aria-hidden", "true");
      const flash = doc.createElement("div");
      flash.className = "oss-flash";
      layer.append(mist, canvas, flash);

      const g = canvas.getContext("2d", { alpha: true });
      const sprites = {
        flakeLight: glowSprite([236, 246, 255], 0.45),
        flakeDark: glowSprite([120, 150, 184], 0.45),
      };

      const state = {
        scene: "rain",
        // 雨和雪各自的强度滑杆位置 0..100（连续），densityAt() 换成密度系数。
        // 降水强度 0..100（雨和雪共用）。下的是雨还是雪由温度定，
        // 所以不再需要两条滑杆 —— 那两条会同时下雨下雪。
        // 0 表示不下；>0 时雨/雪层的目标密度由 densityAt 换算。
        precipPos: 50,
        scheme: "light",
        w: 1, h: 1, dpr: 1,
        clock: 0,
        dt: 1 / 60,
        lightning: false,
        // 闪电频率：0..100，由 scheduleStrike 换算成间隔
        lightningFreq: 50,
        // 闪电数量：1..5，单次闪击并联几道主干
        lightningCount: 1,
        // 云量 0..1，由引擎的 __ossCloud() 每帧读回来给雨量用。
        // 初始给 1（有云），拿不到引擎时雨量按满算，不会突然变稀。
        cloudMask: 1,
        // 驱动层给的两个效果读入（每拍由 drivePushEffects 写入）：
        //   pressureDrop 0..1 —— 气压降得越急，雨越密
        //   temperature  0..1 —— 温度越低，雪越容易积
        //   vaporPrecip  0..1 —— 水汽模块算出的降水率（云滴长大落地）
        //   snowDrop     0..1 —— 水汽模块算出的冰晶量（固态）
        pressureDrop: 0,
        temperature: 0.5,
        vaporPrecip: 0,
        snowDrop: 0,
        // 上升气流 0..1：气压降的时空变化率（max(0, -dP/dt)）。
        // 给雷定放电密度 —— 有上升气流才叫雷暴，只有雨叫下雨。
        updraft: 0,
        // 雾的几何基准（屏幕 uv，0 = 顶，1 = 底）：
        //   horizonUV  海平线高度，雾层从它往下铺
        //   cloudBase  云底高度，雾的上边界不越过它
        // 由半秒节拍从 __ossState() 同步；拿不到就用默认值退化。
        horizonUV: 0.5,
        // 雾的目标强度（0..1），由 setFog 写入；雾场景自己负责淡入淡出
        fogTarget: 0,
        cloudBase: -1,
      };

      // 雾图层已移除。scenes 里不再有 fog 项，setScene 收到 "fog" 会落到 null 分支。
      const scenes = {
        rain: createRainScene(sprites),
        snow: createSnowScene(sprites),
      };

      let current = null;
      let running = false;
      let frame = 0;
      let lastTime = 0;
      // 云量读取节流计数：每 30 帧读一次引擎云量并重调雨量
      let cloudTick = 0;
      let strikeTimer = 0;
      let bolt = null;

      // 注意：这不是雾模块，别误删。
      // 它是「雨/雪天整个画面压一层淡雾」的降水氛围层，跟随 current 的场景
      // （rain / snow）而不是雾滑杆；雾滑杆控的是独立的雾图层，那套已经移除。
      function paintMist() {
        let top;
        if (state.scene === "snow") {
          top = state.scheme === "dark" ? "rgba(150, 185, 220, 0.14)" : "rgba(226, 238, 250, 0.55)";
        } else if (state.scene === "rain") {
          top = state.scheme === "dark" ? "rgba(104, 152, 196, 0.14)" : "rgba(206, 228, 247, 0.35)";
        } else {
          top = "rgba(0, 0, 0, 0)";
        }
        mist.style.setProperty("--oss-mist-top", top);
        mist.style.background = "radial-gradient(150% 78% at 50% -20%, var(--oss-mist-top), transparent 74%)";
      }

      function resize() {
        const width = Math.max(1, window.innerWidth || doc.documentElement.clientWidth || 1);
        const height = Math.max(1, window.innerHeight || doc.documentElement.clientHeight || 1);
        const dpr = clamp(window.devicePixelRatio || 1, 1, 2, 1);
        state.w = width;
        state.h = height;
        state.dpr = dpr;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        canvas.style.width = width + "px";
        canvas.style.height = height + "px";
        if (g) g.setTransform(dpr, 0, 0, dpr, 0, 0);
        bolt = null;
        if (current) current.reset(state);
      }

      function handleResize() {
        resize();
        if (!running) start();
      }

      function renderOnce() {
        // 这层 Canvas 现在只画雨、雪和闪电。雾图层已移除。
        paintMist();
        if (!g) return;
        g.clearRect(0, 0, state.w, state.h);
        if (current) current.draw(g, state);
        drawStrike(g);
      }

      function tick(now) {
        if (!running) return;
        const elapsed = lastTime === 0 ? 16 : Math.min(64, now - lastTime);
        lastTime = now;
        const dt = elapsed / 1000;
        state.dt = dt;
        state.clock += dt;
        // 每帧让风的缓存失效一次，雨雪的 gust/baseWind 在本帧只向引擎问一次
        windTick += 1;
        // 从引擎读当前云量，雨量跟着云走（云散雨小、云满雨密）。
        // 云量缓动得慢，所以每 30 帧（约半秒）读一次并重新调雨量就够了。
        cloudTick += 1;
        if (cloudTick >= 30) {
          cloudTick = 0;
          if (typeof win.__ossCloud === "function") {
            try {
              const c = win.__ossCloud();
              if (c && typeof c.mask === "number") state.cloudMask = c.mask;
            } catch (error) { /* 引擎还没起来，保持上一次的值 */ }
          }
          // 雾的几何基准：海平线与云底（屏幕 uv）。半秒同步一次就够，
          // 相机是固定的，这两个值几乎不变；换分辨率 / 改 FOV 时会跟着更新。
          if (typeof win.__ossState === "function") {
            try {
              const s = win.__ossState();
              if (s && Number.isFinite(s.horizonUV)) state.horizonUV = s.horizonUV;
              if (s && Number.isFinite(s.cloudBase)) state.cloudBase = s.cloudBase;
            } catch (error) { /* 拿不到就用上一次的 */ }
          }
          if (current && typeof current.retune === "function") current.retune(state);
          // 雨反哺光：云量刚重调过雨量，雨势也变了 —— 把新的雨势推给光模块。
          // 挂在同一个半秒节拍上，既跟得上云的变化，又不会每帧都推 uniform。
          if (onDownpour) onDownpour();
        }
        if (current) current.step(state, dt);
        // 即使没有雨雪层（current 为 null），雾也要画 —— 它是独立图层。
        renderOnce();
        frame = window.requestAnimationFrame(tick);
      }

      function start() {
        // 只有一个 current 判断会让「不下雨时循环整个停掉」，雾就永远画不出来。
        // 条件改成：有雨雪层 或 有雾量，都要跑。
        if (running) return;
        if (!current && !(state.fogTarget > 0.01)) return;
        running = true;
        lastTime = 0;
        frame = window.requestAnimationFrame(tick);
        scheduleStrike();
      }

      function stop() {
        running = false;
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
        // 这里绝对不碰 strikeTimer。
        // stop() 会被 setIntensity 在每次拖强度、每次 paint 里反复调用，
        // 只要在这里清桩，刚排上的闪电就永远等不到触发 —— 这就是「开关能点、从不闪」的病根之一。
        // 闪电的桩只由 clearStrike（切场景/关插件）和 scheduleStrike 自己来管。
        if (g) g.clearRect(0, 0, state.w, state.h);
        // 主循环停了，但闪电还在：交给补帧把它画完并淡出。
        if (bolt) pumpStrike();
      }

      function makeBoltPath(x0, y0, x1, y1) {
        let pts = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
        for (let pass = 0; pass < 6; pass += 1) {
          const next = [pts[0]];
          for (let i = 1; i < pts.length; i += 1) {
            const p0 = pts[i - 1];
            const p1 = pts[i];
            const dx = p1.x - p0.x;
            const dy = p1.y - p0.y;
            const len = Math.hypot(dx, dy) || 1;
            const off = (Math.random() - 0.5) * len * 0.45;
            next.push({ x: (p0.x + p1.x) / 2 - (dy / len) * off, y: (p0.y + p1.y) / 2 + (dx / len) * off }, p1);
          }
          pts = next;
        }
        return pts;
      }

      // 闪电改为在 WebGL 里画（引擎的 boltPass）。
      // 这里不再往 2D canvas 上描线，只把「当前这一刻的闪电状态」推过去：
      //   · 路径点从 canvas 像素换算成屏幕 uv（0..1，y 向上）
      //   · 全屏闪光强度由剩余寿命算出
      // 好处：闪电和太阳光效同一条管线、同一套加法混合，能真正照亮天空和海面。
      function drawStrike(c) {
        const now = state.clock;
        if (!bolt) {
          if (typeof win.__ossBoltSet === "function") win.__ossBoltSet(null);
          return;
        }
        const t = (now - bolt.born) / bolt.life;
        if (t >= 1) {
          bolt = null;
          if (typeof win.__ossBoltSet === "function") win.__ossBoltSet(null);
          return;
        }
        // 亮度：回击（re-strike）。
        // 真实闪电在 0.1~0.2 秒内沿同一路径反复闪 2~4 次，不是一条平滑淡出的线。
        // 原来 a=(1-t)² 是单调衰减，看起来就是"亮一下然后慢慢暗下去"。
        // 现在把一个 life 切成 N 段，每段开头是一个尖峰、段内快速衰减：
        //   · 第一段最强（首次回击），后续递减
        //   · 段与段之间不完全归零（连续电流阶段有残余辉光）
        // 不改任何着色器，纯客户端调亮度曲线。
        const RESTRIKES = 3;
        const seg = t * RESTRIKES;                 // 0..RESTRIKES
        const segIdx = Math.min(RESTRIKES - 1, Math.floor(seg));
        const inSeg = seg - segIdx;                // 段内进度 0..1
        // 衰减放慢：首次 1.0，之后 0.75 / 0.56 —— 后两次回击要看得见，
        // 早先 0.62^n 配上 exp(-7x) 衰减，第二三次只剩不到 0.1，等于没闪。
        const peak = Math.pow(0.75, segIdx);
        const spike = Math.exp(-inSeg * 4.5);      // 段内快速衰减
        const tail = 0.12 * (1 - t);               // 连续电流的残余
        const a = Math.min(1, peak * spike + tail);

        // 路径同时推给 WebGL（引擎的 boltPass）。
        // 注意：下方的 2D 兜底已停用（见本函数末尾的说明），
        // 引擎那边如果没接上或已停用，闪电将不可见，需要先解开那段注释再排查。
        // 配色/线宽/透明度都照 2D 原版（无云版）搬过来，WebGL 层和 2D 兜底看起来是同一道闪电：
        //   主干  196,226,255 @ 2.4px，辉光 120,176,246 @ 5.4px，分支 186,218,255 @ 1.0px
        // 数量：mains 有 N 道主干就推 N 组「主干 + 辉光」，分支统一走一层。
        const toUV = (p) => [p.x / (state.w || 1), 1 - p.y / (state.h || 1)];
        if (typeof win.__ossBoltSet === "function") {
          const segments = [];
          // Distant bolts are thinner on screen. Distance is judged by how far
          // down the frame the strike sits, which `close` already encodes.
          const wScale = bolt.close ? 1.0 : 0.45;
          // 线宽单位是屏幕 uv，实际像素 = width × 屏幕宽（1080p 下 0.001 ≈ 1.9px）。
          // 原来 0.0022/0.005 在 1080p 上分别是 4.2px/9.6px，比真实闪电粗一倍，
          // 看着像一根白管子而不是电弧。收到 0.0012/0.0028（≈2.3px/5.4px）。
          for (const main of bolt.mains) {
            const uv = main.map(toUV);
            segments.push({ pts: uv, width: 0.0012 * wScale, intensity: 0.9 * a, color: [196 / 255, 226 / 255, 1] });
            segments.push({ pts: uv, width: 0.0028 * wScale, intensity: 0.30 * a, color: [120 / 255, 176 / 255, 246 / 255] });
          }
          for (const branch of bolt.branches) {
            segments.push({ pts: branch.map(toUV), width: 0.0006 * wScale, intensity: 0.70 * a, color: [186 / 255, 218 / 255, 1] });
          }
          const anchor = bolt.mains[0];
          win.__ossBoltSet({
            segments,
            flash: 0.55 * a,
            origin: toUV(anchor[Math.floor(anchor.length * 0.2)] || anchor[0]),
          });
        }

        // ------------------------------------------------------------------
        // 【已停用】2D 兜底绘制
        // 原逻辑：WebGL 闪电不可用时（__ossBoltActive 为 false），退回 2D canvas
        // 描线，至少还能看见闪电。闪电改用 WebGL boltPass 渲染后，这条路已经
        // 正常出画面，`__ossBoltActive` 恒为 true，所以下面整块永远走不进去，
        // 属于「活着但不起作用」的分支 —— 留着会让人误以为它仍在参与渲染。
        // 故整体注释掉，但代码原样保留：闪电模块若再次退回 2D（比如排查渲染
        // 问题时临时把引擎的 LIGHTNING_ENABLED 关掉），可以直接解开复用。
        // 彻底删除的时机：闪电模块稳定运行一段时间（建议跨若干次重启验证，
        // 且 WebGL 初始化失败的日志 `[shader_fail]` / `[init] bolt pass failed`
        // 再也没有出现过）之后，再整块删掉。
        // ------------------------------------------------------------------
        // if (!win.__ossBoltActive && c) {
        //   c.save();
        //   c.globalCompositeOperation = "lighter";
        //   c.lineCap = "round";
        //   for (const main of bolt.mains) {
        //     c.strokeStyle = rgba([196, 226, 255], 0.9 * a);
        //     c.lineWidth = 2.4;
        //     c.beginPath();
        //     c.moveTo(main[0].x, main[0].y);
        //     for (let i = 1; i < main.length; i += 1) c.lineTo(main[i].x, main[i].y);
        //     c.stroke();
        //     c.strokeStyle = rgba([120, 176, 246], 0.32 * a);
        //     c.lineWidth = 5.4;
        //     c.stroke();
        //   }
        //   for (const branch of bolt.branches) {
        //     c.strokeStyle = rgba([186, 218, 255], 0.75 * a);
        //     c.lineWidth = 1;
        //     c.beginPath();
        //     c.moveTo(branch[0].x, branch[0].y);
        //     for (let i = 1; i < branch.length; i += 1) c.lineTo(branch[i].x, branch[i].y);
        //     c.stroke();
        //   }
        //   c.restore();
        // }
      }

      function clearStrike() {
        bolt = null;
        if (strikeTimer) window.clearTimeout(strikeTimer);
        strikeTimer = 0;
        // 告诉 WebGL 层当前没有闪电，避免残留
        if (typeof win.__ossBoltSet === "function") win.__ossBoltSet(null);
      }

      // 闪电自己的补帧：只在主循环（running）没跑的时候接管，闪电画完就交还。
      // clock 在这里推进，drawStrike 才能算出淡出进度。
      let strikeFrame = 0;
      let strikeLast = 0;
      function pumpStrike() {
        if (running) return;            // 主循环在跑，不用管
        if (strikeFrame) return;        // 已经在补了
        strikeLast = 0;
        const step = (now) => {
          strikeFrame = 0;
          if (running || !current) return;
          const dt = strikeLast === 0 ? 0.016 : Math.min(0.05, (now - strikeLast) / 1000);
          strikeLast = now;
          state.dt = dt;
          state.clock += dt;
          renderOnce();
          if (bolt) strikeFrame = window.requestAnimationFrame(step);
        };
        strikeFrame = window.requestAnimationFrame(step);
      }

      // 强制重排：先撤掉已有桩，再按当前条件重新排。
      // 只在「条件真的变了」时调（开关翻转、切场景、销毁），
      // 日常的 paint() 走 scheduleStrike（它不会重置已排好的桩）。
      function rescStrike() {
        if (strikeTimer) window.clearTimeout(strikeTimer);
        strikeTimer = 0;
        scheduleStrike();
      }

      function scheduleStrike() {
        // 【关键：已有排期就不要重置】
        // 原来这里无条件 clearTimeout 再重排。而 setIntensity 在每次 paint() 里都会调，
        // paint 每 2 秒左右来一次，闪电间隔却是 5~25 秒 ——
        // 于是定时器永远在「排上 → 被清掉 → 重排」之间循环，一次都等不到触发。
        // 这就是「拉满频率也看不到闪电」的真正原因（不是间隔太长）。
        // 现在：只要已经有一个有效的桩在等，就不动它；只有条件变了才重排。
        if (strikeTimer) return;
        // 闪电只依赖三件事：开关、场景是雨、动画循环活着。
        // 不再依赖 running —— running 会被强度为 0 / 减少动效偏好关掉，
        // 那样闪电会永久静默。这里改成看 current 是否已经建好。
        if (!state.lightning || state.scene !== "rain" || !current) return;
        // 间隔：最短 5 秒，最长约 25 秒（强度满时）。
        // 用 Math.pow(rand,2) 把分布往短的一侧压，形成「隔几秒一闪、偶尔停久一点」的雷雨节奏。
        // 强度越高整体越快（大雨天雷更密），但不会低于 5 秒。
        // 间隔 = 频率系数 × 强度系数。
        //   freq 0   → 最慢，约 60 秒一次
        //   freq 50  → 默认，约 5~25 秒
        //   freq 100 → 最密，约 1.5~8 秒
        // 强度越高整体越快（大雨天雷更密）。
        const freq = Math.max(0, Math.min(100, state.lightningFreq || 50)) / 100;
        const freqFactor = freq < 0.5
          ? lerpNumber(12, 1, freq * 2)      // 0..0.5 → 12x..1x
          : lerpNumber(1, 0.3, (freq - 0.5) * 2); // 0.5..1 → 1x..0.3x
        // 强度越高整体越快（大雨天雷更密）。用当前场景自己那条强度：
        // 下雪时的闪电频率跟着雪量走，下雪时的雷本来也少。
        const ownPos = state.precipPos;
        const densityFactor = 0.55 + 0.35 * (densityAt(ownPos) / 1.75);
        // 驱动层：上升气流越强，雷打得越密（up 0..1 → 间隔 ×1.6..×0.45）。
        // 上升气流是「空气被抬起来」的强度，雷暴的本质就是它 —— 只有雨没有上升气流，
        // 按感知叫「下雨」；有上升气流才叫「打雷」。这条把两者接上了。
        const up = typeof state.updraft === "number" ? Math.max(0, Math.min(1, state.updraft)) : 0;
        const upFactor = 1.6 - up * 1.15;
        const gap = (5000 + Math.pow(Math.random(), 2) * 20000 / densityFactor) * freqFactor * upFactor;
        strikeTimer = window.setTimeout(() => {
          strikeTimer = 0;
          if (!state.lightning || state.scene !== "rain" || !current) return;
          // 数量：单次闪击并联几道主干（1..5）。
          const count = Math.max(1, Math.min(5, Math.round(state.lightningCount || 1)));
          const close = Math.random() < 0.45;
          const anchorX = state.w * random(0.12, 0.88);
          // 生命期要覆盖 3 次回击：每次约 0.09~0.13 秒，总计 0.30~0.42 秒。
          // 原来 0.2~0.32 秒塞 3 次回击太挤，看起来会像"抖了一下"而不是多次闪击。
          const lifeSec = random(0.30, 0.42);
          // 分布模式：每次闪击随机决定「聚在一起」还是「散开」。
          //   聚 → 几道挤在一小片天里，像一次雷劈下几股
          //   散 → 按三个节点铺开，一会儿一束一束地劈，不扎堆
          const spread = count > 1 && Math.random() < 0.62;
          // 散开用的落点槽位：左、中、右三个主节点（0.20 / 0.50 / 0.80），
          // 第 4、5 道落在相邻两点之间（0.35 / 0.65），五点均匀铺开，
          // 而不是像取模那样挤回左边。
          const SPREAD_SLOTS = [0.20, 0.50, 0.80, 0.35, 0.65];
          // `close` is remembered so the draw pass can scale line width: a
          // distant bolt must be thinner on screen, not just lower in frame.
          bolt = { mains: [], branches: [], born: state.clock, life: lifeSec, close };
          for (let m = 0; m < count; m += 1) {
            let bx;
            if (spread) {
              // 散开：按均匀槽位落点，再叠一点抖动，避免看起来像复制粘贴。
              const slot = SPREAD_SLOTS[m % SPREAD_SLOTS.length];
              bx = state.w * (slot + random(-0.05, 0.05));
            } else {
              // 聚合：围绕同一个锚点挤在一起
              bx = count === 1 ? anchorX : anchorX + (m - (count - 1) / 2) * state.w * 0.06;
            }
            // 兜底：别让闪电飞出屏幕边缘
            bx = Math.max(state.w * 0.08, Math.min(state.w * 0.92, bx));
            // Vertical placement decides whether the bolt reads as far away or
            // close. The horizon sits around 30-35% down the frame (camera at
            // y=5.5 looking at y=1.5), so anything whose top starts at 13%
            // looks like it is happening right overhead.
            //
            // 【远处闪电必须从「云」里出来，不能悬在空天里】
            // 云层由 shader 的 band 决定：band = smoothstep(0.015, 0.10, d.y) * ...
            // d.y 是仰角正弦。按相机（eye 5.5 / target 1.5 / FOV 55°）换算到屏幕：
            //   band=0.01 (d.y=0.020) -> 距顶 29.4%   云刚出现，几乎不可见
            //   band=0.54 (d.y=0.060) -> 距顶 33.4%   云明显可见
            //   band=1.00 (d.y=0.100) -> 距顶 37.4%   云最浓
            // 原来远处起点写 0.28~0.36，最低的那一截在 29% 附近，
            // 比云真正可见处还高，所以看起来像"从屏幕中间的空气里打出来"。
            // 现在按 band 反算落点：起点取 33%~38%，落点仍贴着海平线下方。
            //   far  : 云底（33~38%）打到海平线（40~46%）
            //   close: 云顶（8~14%）打到画面下方（55~78%）
            // 【落点绝不能进到海面上】
            // 按相机（eye 5.5 / target 1.5 / FOV 55°）算，海平线固定在屏幕距顶 27.4%，
            // 低于这条线的全部是海面。闪电是天空里的放电，终点必须在海平线之上，
            // 或者最多贴着它（远处雷击落在海平线附近，看起来像"远处海面上方"）。
            // 原来近处落点写 55%~78%、远处写 40%~46% —— 全都在海面里，
            // 等于闪电直接扎进水里，这就是"在海面上闪"的来源。
            //
            // 新的落点规则（全部 ≤ 27%）：
            //   远雷：起点 15~18%（云底），终点 24~27%（贴着海平线）
            //   近雷：起点 6~10%（云顶近处），终点 18~24%（海平线上方，更靠下更近）
            const HORIZON = 0.274;
            const startY = state.h * (close
              ? random(0.06, 0.10)
              : random(0.15, 0.18));
            const iy = state.h * (close
              ? random(0.18, HORIZON - 0.005)
              : random(0.24, HORIZON - 0.003));
            // Far bolts are also narrower on screen. Scaling the x offset
            // towards the anchor compresses them without touching the shader.
            const ix = close
              ? state.w * random(0.24, 0.76)
              : bx + random(-40, 40);
            const main = makeBoltPath(bx, startY, ix, iy);
            bolt.mains.push(main);
            // 分支：真实的枝状闪电是【多级树】，主干上每隔一段岔一根，分支还能再分。
            // 原来只有 1~2 根、且只岔一次，看起来就是"一根线加两根小刺"。
            // 现在按主干长度撒 3~6 根一级分支（每根长度随机 0.10~0.34 主干长），
            // 再让其中约一半各自再生一根短小的二级分支（长度再乘 0.45）。
            // 全部复用 makeBoltPath，形状风格一致。
            const growBranch = (base, at, len, level) => {
              const dir = Math.random() < 0.5 ? -1 : 1;
              // 分支方向偏"向下斜"，符合电荷从云底向地面扩散的感觉
              const tipX = at.x + dir * len * random(0.35, 0.75);
              const tipY = at.y + len * random(0.55, 1.0);
              const path = makeBoltPath(at.x, at.y, tipX, tipY);
              bolt.branches.push(path);
              if (level <= 1) return;
              // 二级分叉：从这根分支的中段再岔一小根
              const sub = path[Math.floor(path.length * random(0.35, 0.65))];
              growBranch(sub, sub, len * 0.45, level - 1);
            };
            const mainLen = Math.hypot(ix - bx, iy - startY);
            const branchCount = 3 + Math.floor(Math.random() * 4);   // 3~6 根
            for (let i = 0; i < branchCount; i += 1) {
              // 沿主干不均匀撒点：越靠上（云底）越密，越靠下越疏
              const pos = Math.pow(Math.random(), 1.6) * 0.75 + 0.05;
              const at = main[Math.floor(main.length * pos)];
              growBranch(main, at, mainLen * random(0.10, 0.34), 2);
            }
          }
          // 全屏闪光的中心跟着第一道走（散开时取三道的中点，光更均匀）
          const flashX = spread && bolt.mains.length > 1
            ? bolt.mains.reduce((sum, m) => sum + m[0].x, 0) / bolt.mains.length
            : anchorX;
          flash.style.setProperty("--oss-flash-x", ((flashX / state.w) * 100).toFixed(1) + "%");
          flash.style.setProperty("--oss-peak", close ? "0.95" : "0.6");
          // CSS 白闪时长 = 本次寿命 × 2.2，最短 300ms，最长 900ms。
          // 之前写死 1100ms，不管闪电多短都白一整秒，看起来就像「停留时间固定」。
          const flashMs = Math.round(Math.min(900, Math.max(300, lifeSec * 2200)));
          flash.style.setProperty("--oss-flash-ms", flashMs + "ms");
          // 重启动画：先摘标记，强制一次回流，再挂回去
          delete flash.dataset.flashing;
          void flash.offsetWidth;
          flash.dataset.flashing = "true";
          window.setTimeout(() => { if (flash.dataset) delete flash.dataset.flashing; }, flashMs + 60);
          // 闪电的寿命靠 state.clock 推进，而 clock 只在 tick（running）里走。
          // 强度被关掉或系统开了减少动效时 running 为假，这里必须自己补帧，
          // 否则闪电生成了也没有人画它、更不会淡出。
          pumpStrike();
          scheduleStrike();
        }, gap);
      }

      const onResize = () => { handleResize(); };
      window.addEventListener("resize", onResize);
      resize();
      paintMist();

      return {
        setScene(scene) {
          const next = scene === "none" ? "none" : scene;
          const target = next === "none" ? null : scenes[next];
          if (next === state.scene && target === current) return;
          clearStrike();
          state.scene = next;
          current = target;
          paintMist();
          if (!current) {
            stop();
            return;
          }
          current.reset(state);
          // 只有雨雪两种场景，强度滑杆为 0 时没必要跑 rAF。
          if (state.intensity > 0) start();
        },
        // 降水强度 0..100（雨雪共用一条）。下的是雨还是雪由温度决定，
        // 所以这里只有一个参数。0 表示不下。
        setIntensity(precipPosArg) {
          const nextPos = clamp(Number(precipPosArg) || 0, 0, 100, 50);
          // 旧代码的 0 表示「停」，这里沿用：强度 0 = 不画降水层
          const next = nextPos <= 0 ? 0 : nextPos <= 30 ? 1 : nextPos <= 70 ? 2 : 3;
          const changed = next !== state.intensity || nextPos !== state.precipPos;
          state.intensity = next;
          state.precipPos = nextPos;
          if (!current) return;
          if (!changed && running) {
            // 强度没变、引擎又在跑 —— 以前这里直接 return，导致下面那句
            // scheduleStrike() 永远走不到。而 paint() 每次都走这条路，
            // 于是闪电的桩从来没被重新排上过。先排桩再退出。
            scheduleStrike();
            return;
          }
          if (typeof current.retune === "function") current.retune(state);
          else current.reset(state);
          stop();
          // 强度为 0 就没有降水层，画一帧静态的即可，不必跑 rAF。
          if (next > 0) start();
          else renderOnce();
          // paint() 里本函数的调用排在 setLightning 之后，stop()/start() 可能把
          // 闪电的桩冲掉，这里必须再排一次，否则开着闪电的常规流程也永远不闪。
          scheduleStrike();
        },
        setScheme(scheme) {
          state.scheme = scheme === "dark" ? "dark" : "light";
          paintMist();
          if (!running) renderOnce();
        },
        setLightning(on) {
          const next = !!on;
          // 同样：值没变就不能重排，否则 paint() 每次调用都会把桩清掉重来
          if (next === state.lightning) return;
          state.lightning = next;
          if (state.lightning && current && !running && state.intensity > 0) start();
          // 开关变了必须重排：关掉要立刻撤桩，打开要立刻排新桩
          rescStrike();
        },
        // 闪电频率 0..100。改了立刻重排，不用等当前那一发走完。
        // 闪电频率 0..100。只在值真的变了时才重排 ——
        // 这个函数会被 paint() 每次调用（主题变化/任何设置改动/初始化），
        // 无条件调 scheduleStrike 会把已排好的桩反复清掉，
        // 一旦 paint 频率高于闪电间隔，闪电就永远等不到触发。
        setLightningFreq(freq) {
          const next = clamp(Number(freq) || 0, 0, 100, 50);
          if (next === state.lightningFreq) return;
          state.lightningFreq = next;
          scheduleStrike();
        },
        // 闪电数量 1..5。只影响下一次闪击，不用重排、不打断当前这一发。
        setLightningCount(count) {
          const next = Math.round(clamp(Number(count) || 1, 1, 5, 1));
          if (next === state.lightningCount) return;
          state.lightningCount = next;
        },
        // 驱动层每拍推一次：雨读气压降+水汽降水率，雪读温度+冰晶量，雷读上升气流。
        // 只写 state 字段，不触发任何重排 —— 下一帧 rainBudget/snowBudget 自会读到。
        setDrive(drop, temperature, vaporPrecip, snowDrop, updraft, surface) {
          if (Number.isFinite(drop)) state.pressureDrop = Math.max(0, Math.min(1, drop));
          if (Number.isFinite(temperature)) state.temperature = Math.max(0, Math.min(1, temperature));
          if (Number.isFinite(vaporPrecip)) state.vaporPrecip = Math.max(0, Math.min(1, vaporPrecip));
          if (Number.isFinite(snowDrop)) state.snowDrop = Math.max(0, Math.min(1, snowDrop));
          if (Number.isFinite(updraft)) state.updraft = Math.max(0, Math.min(1, updraft));
          // 地形表面类型：海面溅射 / 沙地渗 / 森林滴
          if (typeof surface === "string" && surface in SURFACE) surfaceMode = SURFACE[surface];
        },
        // 雾强度目标（0..1）。雾图层已移除，这里只记录目标值，
        // 保留接口是为了让驱动层不必改调用 —— 将来接回雾时直接在这里恢复绘制。
        setFog(value) {
          const v = Number(value);
          if (!Number.isFinite(v)) return;
          state.fogTarget = Math.max(0, Math.min(1, v));
        },
        // 侦契：雾的当前状态（只读）。无雾图层，恒为 null。
        getFogDebug() {
          return null;
        },
        // 当前雨势 0..1，由 rainBudget 每帧归一化写入。
        // 光模块（pushSun）读它做「雨幕柔化」——雨雪至此也成了状态源，不再只被云牵。
        getDownpour() {
          return state.downpour || 0;
        },
        // 注册「雨势变了」的回调。天气引擎每次重算雨量后调用一次。
        onDownpour(cb) {
          onDownpour = typeof cb === "function" ? cb : null;
        },
        renderOnce() { renderOnce(); },
        dispose() {
          // 先把闪电的补帧和桩彻底停掉，再拆 DOM，避免关插件后 rAF 还在跑。
          if (strikeFrame) window.cancelAnimationFrame(strikeFrame);
          strikeFrame = 0;
          clearStrike();
          stop();
          window.removeEventListener("resize", onResize);
          mist.remove();
          canvas.remove();
          flash.remove();
        },
      };
    }

    // ------------------------------------------------------------- copy/text

    // ---- COPY 收成一份
    const COPY_KEYS = [
      "title", "close", "ocean", "weather",
      "enable", "sea", "time", "autoCycle", "timeScale",
      "seaVisible",
      "glass", "temp", "humid", "fogLevel",
      "wallpaperMode", "evolveMode", "freezeHint", "stateDry", "stateNeed", "stateRain", "stateSnow", "stateSaturated",
      "lightning", "lightningFreq", "lightningCount",
      "lightningRainOnly",
      "hint", "reset", "saveDefault",
      "cloud", "cloudEnable", "cloudAmount", "cloudDensity", "cloudUnite", "cloudOpacity", "cloudWind", "cloudAuto",
      "sun", "sunEnable", "sunGlow", "moonBright", "sunGlowRadius", "starBright",
      "ground", "groundVisible", "groundDensity", "flowerDensity", "snowCover", "wetness",
      "debug", "otherTerrain",
    ];

    const COPY_TEXT = {
      zh: [
        "天气演化沙盒", "关闭", "海洋", "天气",
        "启用海洋与玻璃", "波浪大小", "天体位置", "自动昼夜", "时间流逝",
        "显示海面",
        "玻璃不透明度", "温度", "湿度", "雾量",
        "交互模式", "纯自演化", "< 0°C 下雪 · > 0°C 下雨", "未饱和", "还差", "雨", "雪", "已饱和",
        "闪电", "闪电频率", "闪电数量",
        "闪电只在雨里出现",
        "v", "恢复默认", "设为默认",
        "云", "显示云", "云量", "凝聚度", "团结度", "透明度", "风速", "云自动",
        "光", "太阳光效", "太阳亮度", "月亮亮度", "光晕半径", "星星亮度",
        "草地", "显示草地", "草地密度", "花密度", "积雪", "积水",
        "调试模式", "其他地形",
      ],
      en: [
        "Weather Evolution Sandbox", "Close", "Ocean", "Weather",
        "Ocean and glass", "Sea state", "Celestial position", "Automatic day cycle", "Time flow",
        "Show sea",
        "Glass opacity", "Temperature", "Humidity", "Fog",
        "Interaction mode", "Auto evolve", "< 0°C snow · > 0°C rain", "Not saturated", "need", "Rain", "Snow", "Saturated",
        "Lightning", "Strike rate", "Bolts per strike",
        "Lightning only appears in rain",
        "v", "Reset to saved", "Set as default",
        "Cloud", "Show cloud", "Amount", "Condense", "Unite", "Opacity", "Wind", "Auto cloud",
        "Light", "Sun glow", "Sun brightness", "Moon brightness", "Glow radius", "Star brightness",
        "Grass", "Show grass", "Grass density", "Flower density", "Snow cover", "Puddles",
        "Tuning", "Terrain",
      ],
    };

    function copyObject(lang) {
      const out = {};
      for (let i = 0; i < COPY_KEYS.length; i++) out[COPY_KEYS[i]] = COPY_TEXT[lang][i];
      return out;
    }

    const COPY = { zh: copyObject("zh"), en: copyObject("en") };

    function pickCopy() {
      const lang = String((document.documentElement.getAttribute("lang") || navigator.language || "en")).toLowerCase();
      return lang.indexOf("zh") === 0 ? COPY.zh : COPY.en;
    }









    // ======================================================================
    //  大肥鱼 —— 只做一件事：把当前画面抠成一张带 alpha 的 canvas，交给引擎
    //
    //  引擎那半边（createPetPass）负责画进 3D 场景。这里不管画，只管「给素材」。
    //
    //  三层资源，全都不上屏：
    //    img   —— 立绘来源，本身有 alpha，直接缩进 canvas
    //    video —— 只当解码器（yuv420p 没有透明通道，得逐帧抠黑）
    //    cv    —— 抠好的那一帧，唯一交给 __ossPetTexture 的东西
    //
    //  抠图阈值来自 PET-INTEGRATION.md，别改：背景纯黑占 82%，角色最暗也亮于 25；
    //  取 max(r,g,b) 而不是平均 —— 深蓝头发平均下来会被误判成背景。
    // ======================================================================
    function createPetEntity() {
      const BASE = "/dsh-weather-sandbox/pet/";
      const CUT_LO = 18, CUT_HI = 60;

      const img = document.createElement("img");
      img.src = BASE + "side.png";
      img.alt = "";
      img.style.display = "none";

      const video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "auto";
      video.style.cssText = "position:absolute;width:0;height:0;opacity:0;pointer-events:none";

      // 尺寸必须等于素材原尺寸，写死。动态尺寸会和视频对不上、拉伸变形。
      const cv = document.createElement("canvas");
      cv.width = 256;
      cv.height = 144;
      const ctx = cv.getContext("2d", { willReadFrequently: true });

      let clip = null;       // 当前动作名；null = 立绘
      let active = true;     // 主体模块开关
      let raf = 0;
      let dead = false;
      // 把时间流速同步到当前这段视频的播放速度。每帧调用。
      // 【以浏览器里的真实值为准，不自己记缓存】
      // 原来记一个 appliedRate，设过一次就不再重试 —— 但 video.play()、换源、
      // 解码器就绪这些时机都可能把 playbackRate 重置回 1，一旦被重置，
      // 因为缓存里记的还是新值，就再也不会写回去，表现为「有时生效有时不生效」。
      // 现在每次读 video.playbackRate 比较：写失败了下帧自动重试，代价是一次属性读取。
      function syncRate() {
        const ts = typeof window.__ossTimeScale === "function" ? window.__ossTimeScale() : 1;
        const want = Math.max(0.25, Math.min(8, Number.isFinite(ts) && ts > 0 ? ts : 1));
        if (Math.abs(video.playbackRate - want) < 0.01) return;
        try { video.playbackRate = want; } catch (error) { /* 浏览器不接受就下帧再试 */ }
      }

      // ---- 出一帧：把源画进 canvas，再把黑底改成透明，交给引擎 ----
      function frame() {
        if (!ctx || !active || dead) return;
        ctx.clearRect(0, 0, 256, 144);
        if (clip) {
          if (video.readyState < 2) return;               // 还没解出帧
          ctx.drawImage(video, 0, 0, 256, 144);
        } else {
          if (!img.complete || !img.naturalWidth) return;
          // 立绘是竖图，按 contain 缩进 16:9 的框里会留边，所以居中缩放
          const s = Math.min(256 / img.naturalWidth, 144 / img.naturalHeight);
          const w = img.naturalWidth * s, h = img.naturalHeight * s;
          ctx.drawImage(img, (256 - w) / 2, (144 - h) / 2, w, h);
        }

        let data;
        try {
          data = ctx.getImageData(0, 0, 256, 144);
        } catch (error) {
          // 拿不到像素（跨域限制）：立绘本就有 alpha，直接给；视频没法救，跳过
          if (!clip) push();
          return;
        }
        const px = data.data;
        for (let i = 0; i < px.length; i += 4) {
          const m = px[i] > px[i + 1] ? (px[i] > px[i + 2] ? px[i] : px[i + 2])
                                      : (px[i + 1] > px[i + 2] ? px[i + 1] : px[i + 2]);
          px[i + 3] = m < CUT_LO ? 0 : m < CUT_HI ? ((m - CUT_LO) * 255 / (CUT_HI - CUT_LO)) | 0 : 255;
        }
        ctx.putImageData(data, 0, 0);
        push();
      }

      // ---- 交给引擎 ----
      // 宽高比随来源变（立绘 363:420，视频 256:144），引擎靠它决定四边形多宽。
      function push() {
        if (typeof window.__ossPetTexture !== "function") return;
        if (!window.__ossPetTexture(cv)) return;
        const aspect = clip ? 256 / 144 : (img.naturalWidth || 363) / (img.naturalHeight || 420);
        if (typeof window.__ossPetSet === "function") window.__ossPetSet({ aspect });
      }

      // ---- 帧循环：只在播动作时跑。立绘是静态的，出一帧就够 ----
      function tick() {
        if (dead || !clip) { raf = 0; return; }
        raf = requestAnimationFrame(tick);
        syncRate();
        frame();
      }
      function startTick() {
        if (!raf) raf = requestAnimationFrame(tick);
      }
      function stopTick() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      }
      // 唯一的停播路径：清掉动作名、回到立绘、出最后一帧。
      function clear() {
        clip = null;
        stopTick();
        frame();
      }

      // ---- 切一段动作。done 在播完时调用；不传就回立绘 ----
      // opts.loop：播完一遍就回绕（用于「待得久一点」的动作，如撸猫、吹笛子）。
      //   回绕时不触发 done —— 由调度器自己的定时器决定什么时候收。
      function play(name, done, opts) {
        if (dead || !name) return;
        const looped = !!(opts && opts.loop);
        // hold：播完停在最后一帧，什么都不做。
        // 「转过去看风景」要的就是这个 —— 转身那 0.5 秒播完就冻在背面，
        // 不循环（循环会一直转身）、也不回立绘（那会转回来）。
        // 什么时候离开由调用方自己定（调度器挂一个 setTimeout 到点再 next）。
        const holdFrame = !!(opts && opts.hold);
        video.onended = () => {
          video.onended = null;
          if (dead) return;
          if (looped) {
            // 回到开头继续播，不通知调度器（它还不想收）
            video.currentTime = 0;
            video.play().then(() => syncRate()).catch(() => {});
            return;
          }
          if (holdFrame) return;      // 停在最后那一帧，画面不动
          if (typeof done === "function") done();
          else clear();
        };
        video.src = BASE + "clip/" + encodeURIComponent(name) + ".webm";
        video.loop = looped;
        video.currentTime = 0;
        // 时间流速作用到动作本身。倍率的实际写入在 syncRate() 里 ——
        // 那里每帧都会检查，所以播放中拖滑杆也会立刻跟上，不用等这一段播完。
        clip = name;
        syncRate();
        // play() 之后同步一次：部分浏览器会在真正开始播放时把 playbackRate 重置回 1。
        video.play().then(() => {
          syncRate();
          startTick();
        }).catch(() => {
          console.warn("[pet] clip autoplay blocked:", name);
          clear();
        });
      }

      // ---- 等引擎就绪再开工 ----
      // 引擎脚本异步插入，__ossPetTexture 出现前调用会被吞掉。超时 30 秒放弃。
      function boot(onReady) {
        let tries = 0;
        const tick = () => {
          if (dead) return;
          if (typeof window.__ossPetTexture !== "function") {
            if (++tries > 150) return;
            setTimeout(tick, 200);
            return;
          }
          frame();                                  // 先把立绘推过去
          if (typeof onReady === "function") onReady();
        };
        if (img.complete) tick();
        else img.addEventListener("load", tick, { once: true });
        img.addEventListener("error", tick, { once: true });   // 图挂了也别卡住
      }

      return {
        boot,
        play,
        // 朝向：flip = 1 面朝左（side.png 原样），-1 面朝右
        face(dir) {
          if (typeof window.__ossPetSet === "function") window.__ossPetSet({ flip: dir < 0 ? -1 : 1 });
        },
        // 走到 (x, z)，duration 秒内到位。z 是「离相机多少米」，越大越远。
        moveTo(x, z, duration) {
          if (typeof window.__ossPetMove !== "function") return false;
          window.__ossPetMove(x, z, duration);
          return true;
        },
        // 纯读：现在离相机多远（米）。只读，不改任何状态。
        // 必须用 __ossPetPos（读现状），不能用 __ossPetMove 去“读”——
        // 后者是下命令，调一次就把正在进行的定时位移取消掉。
        posZ() {
          if (typeof window.__ossPetPos !== "function") return NaN;
          const p = window.__ossPetPos();
          return p && Number.isFinite(p.z) ? p.z : NaN;
        },
        // 显隐：停止产帧并清空纹理源，屏幕上一点都不留
        setActive(on) {
          active = on !== false;
          if (!active) {
            stopTick();
            try { video.pause(); } catch (error) { /* 已经停了 */ }
            if (typeof window.__ossPetTexture === "function") window.__ossPetTexture(null);
          } else if (clip && video.readyState >= 2) {
            // 重新播放时也要把倍率写回去：play() 可能把它重置成 1。
            try { video.play().then(() => { syncRate(); startTick(); }).catch(() => {}); } catch (error) { /* 下一帧再说 */ }
          } else {
            frame();
          }
        },
        dispose() {
          dead = true;
          stopTick();
          video.onended = null;
          try { video.pause(); video.removeAttribute("src"); video.load(); } catch (error) { /* 已经停了 */ }
          img.removeAttribute("src");
          cv.width = 1;
          cv.height = 1;
        },
      };
    }

    // 大肥鱼的行为调度：单队列，播完一段抽下一段。
    // 抽签分两层（先抽组再抽组内）—— 平铺 50 个动作一起抽会变成杂耍。
    // onDream(show)：睡觉时的梦境面板回调。只有玩家点「睡觉与做梦」触发时才为 true。
    function createPetScheduler(pet, win, onDream) {
      const NEAR_Z = 4.8;
      const CLIP_SEC = 10.04;
      // 玩游戏时的落点与走过去的时长。
      // GAME_Z 是「离相机的米数」：越小越近、越靠画面下方。
      // 3.0 时脚会被画面底边切掉，退到 3.8 —— 大约半个身位，鱼整体上移一点就露出来了。
      const GAME_Z = 3.8;
      const GAME_WALK_SEC = 4;
      // 一次位移最多走多远（米）。原来远档能一下跳到 26~41 米，等于瞬移，
      // 落点太稀。现在每段走路只走一小步，落点密、看得见它在草地上挪。
      const STEP_MAX = 7;

      // ---- 动作表 ----
      // w    组内权重
      // hold 循环时长（秒，[min,max]）。没有 = 播一遍就切
      // walk 是否要配位移
      const GROUPS = {
        walk: { weight: 26, clips: ["漂浮踏步", "螃蟹走路", "左转奔跑"] },
        idle: { weight: 20, clips: ["东张西望", "哈欠连天", "超大伸懒腰"] },
        // 背对看风景：单独一组，权重 8。它不在 idle 里，因为 idle 那三个都只播一遍，
        // 而这个要靠 HOLD 循环 40~90 秒才成立。
        backview: { weight: 8, clips: ["背对看风景"] },
        daily: { weight: 7, clips: ["照镜子", "悠闲哼歌", "打瞌睡被惊醒"] },
        play: { weight: 16, clips: ["撸猫", "原地专心玩魔方", "下五子棋", "三球抛接", "扑克魔术", "荡秋千"] },
        season: { weight: 8, clips: ["被落叶淹没", "堆雪人", "摇扇纳凉", "玩水枪"] },
        talent: { weight: 8, clips: ["吹笛子", "小提琴演奏", "轻快摇摆舞", "可爱宅舞", "优雅女仆舞"] },
        eat: { weight: 5, clips: ["期待开饭", "吃饭·碗饭", "吃饭团", "吃早餐", "吃午餐", "吃晚餐", "吃西瓜", "大口吃零食", "偷吃零食被抓住"] },
        mood: { weight: 5, clips: ["点击回应-害羞惊讶", "深度思考碎碎念", "用鲸鱼尾巴拍打地面"] },
        rare: { weight: 3, clips: ["蝴蝶蜜蜂环绕头顶开花", "原地重力下蹲压缩"] },
        // 睡觉可以随机抽到（它自己的作息），也可以由玩家点「睡觉与做梦」触发。
        // 区别在于来源：用户点的才弹头顶那个梦境面板 —— 随机睡时弹面板会动用户界面，不可控。
        sleep: { weight: 5, clips: ["睡觉-开始"] },
      };

      // 需要循环播放、待久一点的动作。没列在这里的一律播一遍。
      const HOLD = {
        "撸猫": [20, 40],
        "吹笛子": [20, 30],
        "小提琴演奏": [20, 30],
        "悠闲哼歌": [30, 60],
        "原地专心玩魔方": [15, 35],
        // 转过去看风景要「看很久」：截出来的片子只有 1 秒转身，靠循环待够 40~90 秒。
        "背对看风景": [40, 90],
      };

      const GROUP_KEYS = Object.keys(GROUPS);
      const GROUP_TOTAL = GROUP_KEYS.reduce((s, k) => s + GROUPS[k].weight, 0);

      // 壁纸模式下点鱼本身会播的回应。五个都是素材库自带的「被摸」反应。
      const CLICK_REACTS = [
        "点击回应-害羞惊讶",
        "点击回应-开心跃动",
        "点击回应-挠痒咯咯笑",
        "点击回应-元气挥手",
        "点击回应-傲娇生气",
      ];

      let lastClip = "";
      let facing = -1;
      let disposed = false;
      let queueTimer = 0;
      let busy = false;          // 正在跑一段，期间的插队要排队
      // 这次睡觉是谁发起的：true = 玩家点了按钮，false = 队列随机抽到。
      // 只有玩家点的那种才弹头顶的梦境面板 —— 随机睡的时候弹面板等于动用户界面。
      let sleepByUser = false;
      // 睡着期间屏蔽天气反应。见 reactWeather() 里那条 clearTimeout 的说明。
      let sleeping = false;
      // 正在玩游戏：鱼被钉在画面下方背对镜头，天气反应和队列都不打扰它。
      let gameWatching = false;

      // 环境事件的冷却
      const lastTrigger = { rain: 0, thunder: 0, clear: 0, cold: 0, hot: 0 };

      const rand = (a, b) => a + Math.random() * (b - a);
      const now = () => Date.now();
      const roll = (prob) => Math.random() < prob;

      // 时间流速。倍率越快，等待越短、动作播放越快（playbackRate 在引擎侧同步）。
      function ts() {
        const v = typeof win.__ossTimeScale === "function" ? win.__ossTimeScale() : 1;
        return Number.isFinite(v) && v > 0 ? Math.min(v, 8) : 1;
      }
      const wait = (seconds) => (seconds * 1000) / ts();

      // 某个纵深下横向能走多远。只问引擎，不在客户端重算一遍。
      function halfWidth(z) {
        try {
          if (typeof win.__ossPetHalfWidth === "function") {
            const h = win.__ossPetHalfWidth(z);
            if (Number.isFinite(h) && h > 0) return h;
          }
        } catch (error) { /* 引擎没起来 */ }
        return 3;
      }

      // ---- 打雷抖屏 ----
      function shake() {
        const el = document.getElementById("__dsh-weather-sandbox");
        if (!el) return;
        const frames = [[3, -2], [-2, 3], [1, -1], [0, 0]];
        let i = 0;
        const tick = () => {
          if (i >= frames.length) { el.style.transform = ""; return; }
          el.style.transform = "translate(" + frames[i][0] + "px," + frames[i][1] + "px)";
          i++;
          setTimeout(tick, 55);
        };
        tick();
      }

      // ---- 抽签：先抽组，再抽组内 ----
      function pick() {
        for (let guard = 0; guard < 10; guard++) {
          let r = Math.random() * GROUP_TOTAL;
          let g = GROUP_KEYS[GROUP_KEYS.length - 1];
          for (const k of GROUP_KEYS) {
            r -= GROUPS[k].weight;
            if (r <= 0) { g = k; break; }
          }
          const list = GROUPS[g].clips;
          const clip = list[(Math.random() * list.length) | 0];
          if (clip !== lastClip) return { clip, group: g };
        }
        return { clip: GROUPS.idle.clips[0], group: "idle" };
      }

      // ---- 队列主体 ----
      // 每段结束都回到这里：挑一段、该走就走、播、播完再回来。
      function step() {
        if (disposed) return;
        busy = false;
        const { clip, group } = pick();
        lastClip = clip;

        // 走路配位移。落点密不密取决于「下一步离现在多远」，不是「绝对目标多随机」——
        // 所以先从整幅画面抽目标距离，再把单次位移钳到 STEP_MAX 以内，每段走一小步。
        if (group === "walk") {
          const r = Math.random();
          const tz = r < 0.05 ? NEAR_Z
                   : r < 0.30 ? rand(NEAR_Z, 11)
                   : rand(14, 30);
          const near = Number.isFinite(pet.posZ()) ? pet.posZ() : tz;
          const z = near + Math.max(-STEP_MAX, Math.min(STEP_MAX, tz - near));
          const hw = halfWidth(z);
          pet.moveTo(rand(-hw, hw), z, CLIP_SEC);
        }

        const hold = HOLD[clip];
        // 抽到睡觉：走三连流程，来源记成「队列」（不弹梦境面板）。
        if (clip === "睡觉-开始") {
          sleepByUser = false;
          sleepSequence();
          busy = true;
          return;
        }
        pet.play(clip, () => {
          if (disposed) return;
          if (hold) loopThenNext(clip, rand(hold[0], hold[1]));
          else next();
        }, hold ? { loopAfter: true } : undefined);
        busy = true;
      }

      // 播完一遍之后继续循环，循环到时间再收。
      // 引擎那边 loop 只影响视频是否回绕；这里用定时器控制「什么时候离开」。
      function loopThenNext(clip, seconds) {
        // 背对看风景是特例：它只有 0.5 秒的「转过去」，循环起来就一直在转。
        // 这段要的是转完冻住，所以走 hold，不走 loop。
        if (clip === "背对看风景") {
          pet.play(clip, null, { hold: true });
          clearTimeout(queueTimer);
          queueTimer = setTimeout(() => {
            if (disposed) return;
            next();
          }, wait(seconds));
          return;
        }
        pet.play(clip, next, { loopAfter: true, loop: true });
        clearTimeout(queueTimer);
        queueTimer = setTimeout(() => {
          if (disposed) return;
          next();
        }, wait(seconds));
      }

      // ---- 睡觉：走到角落 → 开始 → 循环几分钟 → 起来 → 走回来 ----
      // 三件事按顺序排，中间每一步都要等上一段播完。
      // 位置选画面左下的中景：那里有草、不挡画面，而且离相机不远，
      // 玩家能看清它真的躺下了 —— 这就是「看着自己的宠物睡觉」。
      // 睡觉地点：向日葵丛底下。世界 (4.3, 10.7)，固定不随机 —— 这是它的窝。
      // 对外接口的 z 是「离相机米数」，世界 z 10.7 对应约 6.3 米。
      const SLEEP_SPOT = { x: 4.3, z: 6.3 };

      // 睡觉三连：走到窝 → 躺下 → 循环 1~3 分钟 → 起来 → 伸懒腰 → 刷牙。
      // 走路用「漂浮踏步」配位移，不能边播「睡觉-开始」边位移（会变成躺着平移）。
      function sleepSequence() {
        if (disposed) return;
        sleeping = true;
        pet.moveTo(SLEEP_SPOT.x, SLEEP_SPOT.z, CLIP_SEC);
        pet.play("漂浮踏步", () => {
          if (disposed) return;
          pet.play("睡觉-开始", () => {
            if (disposed) return;
            pet.play("睡觉-循环", () => {}, { loop: true });
            // 躺稳了才弹 —— 此时鱼已经走到窝里、位置不再变，面板定位才准。
            if (sleepByUser && typeof onDream === "function") onDream(true);
            clearTimeout(queueTimer);
            // 睡 3~5 分钟（真实时间，不吃时间流速）
            queueTimer = setTimeout(() => {
              if (disposed) return;
              pet.play("睡觉-起来", () => {
                if (disposed) return;
                sleeping = false;
                if (typeof onDream === "function") onDream(false);
                // 4. 醒来伸个懒腰，再刷牙
                pet.play("超大伸懒腰", () => {
                  if (disposed) return;
                  pet.play("晨间刷牙", () => {
                    if (disposed) return;
                    // 5. 离开窝，回中景再回队列
                    pet.moveTo(rand(-1.5, 1.5), rand(9, 14), CLIP_SEC);
                    next();
                  });
                });
              });
            }, rand(180, 300) * 1000);
          });
        });
      }

      function next() {
        if (disposed) return;
        busy = false;
        clearTimeout(queueTimer);
        queueTimer = setTimeout(step, wait(rand(0.6, 2.4)));
      }

      // ---- 环境事件：插队 ----
      function sampleWeather() {
        if (typeof win.__openSeaShelter !== "object" || !win.__openSeaShelter) return null;
        let d;
        try { d = win.__openSeaShelter.drive(); } catch (error) { return null; }
        if (!d || !d.ready) return null;
        const precip = d.vaporPrecip || 0;
        const tempC = Number.isFinite(d.centerC) ? d.centerC : 20;
        return {
          rain: precip > 0.01,
          thunder: precip > 0.02 && d.updraft > 0.15,
          clear: precip < 0.002 && (d.humidityPct || 0) < 85,
          cold: tempC < 0,
          hot: tempC > 30,
        };
      }

      // 天气反应表。加一条新反应只要加一行。
      // 季节类动作（堆雪人/摇扇/玩水枪/被落叶淹没）挂在这里 —— 它们是「对环境有反应」，
      // 不是「随机抽到」。玩家看到它在雪地里堆雪人，那才像听懂了天气。
      const REACTIONS = [
        { key: "thunder", prob: 1.0,  cool: 15000, clip: "被吓一跳" },
        { key: "rain",    prob: 0.45, cool: 30000, clip: "鲸鱼吐泡泡特效" },
        { key: "clear",   prob: 0.5,  cool: 40000, clip: "点击回应-开心跃动" },
        { key: "cold",    prob: 0.6,  cool: 45000, clip: "原地小憩沉眠" },
        { key: "hot",     prob: 0.6,  cool: 60000, clip: "摇扇纳凉" },
      ];

      function reactWeather() {
        if (disposed) return;
        // 睡着的时候不搭理天气。
        // 这一条是「睡了没几秒就醒」的根因：reactWeather 每 660ms 跑一次，
        // 一旦触发就 clearTimeout(queueTimer) —— 而睡眠计时正是挂在 queueTimer 上，
        // 于是天一变它就被叫醒，3~5 分钟的睡眠变成几秒。
        // 睡着、正在玩游戏：都不搭理天气。
        // 游戏这条和睡觉同理：reactWeather 会 clearTimeout(queueTimer) 抢队列，
        // 不挡住的话，天一变鱼就走了 —— 它明明该盯着棋盘。
        if (sleeping || gameWatching) return;
        const s = sampleWeather();
        if (!s) return;
        const t = now();
        for (const r of REACTIONS) {
          if (s[r.key] && t - lastTrigger[r.key] > r.cool && roll(r.prob)) {
            lastTrigger[r.key] = t;
            if (r.key === "thunder") shake();
            // 打断当前这一段。被打断的那一段不会再回调，所以这里负责把队列接回来。
            clearTimeout(queueTimer);
            pet.play(r.clip, () => { if (!disposed) next(); });
            break;   // 一次只反应一件事，别在雷雨里连切四个动作
          }
        }
      }

      // ---- 换边：纯粹让侧脸换一边，不影响正在播的动作 ----
      function flipSide() {
        if (disposed) return;
        facing = -facing;
        pet.face(facing);
        setTimeout(flipSide, wait(rand(20, 55)));
      }

      let weatherTimer = 0;

      return {
        // 外部手动让它睡。面板上的「睡觉与做梦」按钮调这个。
        // 和队列抽签的区别：这个是玩家点的，立刻打断当前这段，并且会弹出梦境面板。
        sleepNow() {
          if (disposed) return false;
          clearTimeout(queueTimer);
          sleepByUser = true;
          sleepSequence();
          return true;
        },
        // 玩家点「看风景」：立刻转过去背对镜头，站一会儿再回队列。
        // 和自动抽到的区别只在于「立刻」，播的内容完全一样（背对看风景 + 循环）。
        sceneryNow() {
          if (disposed) return false;
          clearTimeout(queueTimer);
          lastClip = "背对看风景";
          // 播一遍（转身那 0.5 秒）后冻在最后一帧，站住不动。
          pet.play("背对看风景", null, { hold: true });
          const ms = rand(30, 60) * 1000;
          queueTimer = setTimeout(() => { if (!disposed) next(); }, ms);
          busy = true;
          return true;
        },
        // 开始玩游戏：走到画面下方中间，转身背对镜头，然后彻底不动。
        // 为什么是「背对」而不是「面朝」：面朝像是站在那儿等你按按钮；
        // 背对才像「它已经专心对着屏幕了」，你就是从背后路过的那个人。
        // 和看风景的区别在于：这个没有自动回队列的定时器 —— 游戏不关，
        // 它就一直坐在那儿，直到 stopGame 把它叫回来。
        playGame() {
          if (disposed) return false;
          clearTimeout(queueTimer);
          gameWatching = true;
          sleeping = false;
          // 落点：画面下方、横向居中偏左一点，让出中间给棋盘
          pet.moveTo(-1.2, GAME_Z, GAME_WALK_SEC);
          pet.face(-1);
          // 先走一段（带位移），再转身定住
          pet.play("漂浮踏步", () => {
            if (disposed || !gameWatching) return;
            pet.play("背对看风景", () => {
              if (disposed || !gameWatching) return;
              pet.play("待机呼吸休闲", null, { hold: true });
            }, { hold: true });
          });
          const ms = GAME_WALK_SEC * 1000;
          queueTimer = setTimeout(() => {
            if (disposed || !gameWatching) return;
            pet.play("背对看风景", () => {
              if (disposed || !gameWatching) return;
              pet.play("待机呼吸休闲", null, { hold: true });
            }, { hold: true });
          }, ms);
          busy = true;
          return true;
        },
        // 游戏关了：转回来，继续过自己的日子。
        stopGame() {
          if (disposed || !gameWatching) return false;
          gameWatching = false;
          clearTimeout(queueTimer);
          sleeping = false;
          facing = -facing;                 // 转身
          pet.face(facing);
          pet.play("东张西望", () => { if (!disposed) next(); });
          busy = false;
          return true;
        },
        // 玩家点了鱼本身（壁纸模式下）：播一个随机的「点击回应」，播完回队列。
        // 不碰队列当前那一段的定时器之外的东西 —— 打断是对的，点了就该有反应。
        react() {
          if (disposed) return false;
          const pool = CLICK_REACTS;
          const clip = pool[(Math.random() * pool.length) | 0];
          clearTimeout(queueTimer);
          lastClip = clip;
          pet.play(clip, () => { if (!disposed) next(); });
          busy = true;
          return true;
        },
        // 玩家点了地面（壁纸模式）：播走路动作。位移已经由调用方下过了。
        // 时长按位移距离给：走近处 2.2 秒，走远处也是 2.2 秒，动作对得上就行。
        reactWalk() {
          if (disposed) return false;
          clearTimeout(queueTimer);
          lastClip = "漂浮踏步";
          pet.play("漂浮踏步", () => { if (!disposed) next(); });
          busy = true;
          return true;
        },
        start() {
          if (disposed) return;
          pet.face(facing);
          step();                                        // 一进场就在动，才像活的
          setTimeout(flipSide, wait(rand(12, 30)));
          weatherTimer = setInterval(reactWeather, Math.max(100, 660 / ts()));
        },
        dispose() {
          disposed = true;
          clearTimeout(queueTimer);
          clearInterval(weatherTimer);
        },
      };
    }

    // ----------------------------------------------------------------- apply

    function apply(ctx) {
      if (typeof document === "undefined") return;
      const doc = document;
      const win = window;

      // 【清掉所有可能残留的节点】
      // 原来只清了 IDS.pane / fab / panel / ui / glass 这几个 id。
      // 但左下角那几个按钮的 id 是 "P-ai"、"P-help" 这类【派生 id】，
      // 它们和 "P" 不是同一个字符串，querySelectorAll("#P") 匹配不到。
      //
      // 后果：插件重载（apply 再跑一次）时，旧的面板节点还在 DOM 里，
      // 新代码又建一个新的，于是左下角出现两套按钮。
      // 用户点了「创世大陆」时看到「又弹出一个面板」，就是这个原因。
      //
      // 现在用【前缀匹配】把所有以 P 开头的节点全清掉，
      // 以后再加任何派生 id 都不会漏。
      for (const stale of doc.querySelectorAll('[id^="' + IDS.pane + '"]')) stale.remove();
      for (const id of [IDS.pane, IDS.fab, IDS.panel, IDS.ui, IDS.glass]) {
        for (const stale of doc.querySelectorAll("#" + id)) stale.remove();
      }

      const copy = pickCopy();
      const state = readSettings();

      // 系统「减少动态效果」：云主体照样画，只是把自主漂移和呼吸停掉。
      const motionQuery = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
      const reduced = !!(motionQuery && motionQuery.matches);

      const pane = doc.createElement("div");
      pane.id = IDS.pane;
      pane.setAttribute("aria-hidden", "true");
      pane.style.cssText = "position:fixed;inset:0;z-index:2147480000;pointer-events:none;overflow:hidden";

      const weather = doc.createElement("div");
      weather.id = IDS.weather;
      weather.style.cssText = "position:absolute;inset:0;z-index:1;pointer-events:none";

      // 大肥鱼不占 DOM 层：它由引擎画进 3D 场景（见 createPetPass）。
      pane.append(weather);
      (doc.body || doc.documentElement).appendChild(pane);

      const petEntity = createPetEntity();
      // onDream 要等梦境面板建好后才能接（它在下面），先用一个转发变量。
      let dreamToggle = null;
      const petScheduler = createPetScheduler(petEntity, win, (show) => {
        if (typeof dreamToggle === "function") dreamToggle(show);
      });

      const uiStyle = doc.createElement("style");
      uiStyle.id = IDS.ui;
      uiStyle.setAttribute("data-plugin", PLUGIN);
      uiStyle.textContent = uiCss();
      (doc.head || doc.documentElement).appendChild(uiStyle);

      const engine = createWeatherEngine(weather);

      // ======================================================================
      //  联动总图 —— 雷雨昏暗（一级），雨雾柔化（独立链路）
      //
      //  ⚠ 完整的三场（温度/水汽/气压）循环图见文件头部「生态联动总图」。
      //    这一节只讲【效果层】怎么响应驱动层，不重复物理场的细节。
      //
      //    [闪电开 + 雨]                            ← 触发条件
      //         │
      //         └─(雷雨昏暗)────────────────────────────────────
      //               云: 量150 凝聚100 风100
      //               光: 太阳×0.3 光晕×0.35 光束0.75
      //               雨: 跟着云走（云满则雨密，无需额外代码）
      //    [雨势 downpour] ──▶ [光]                  ← 独立链路，与闪电无关
      //         太阳×(1-0.25w)  光晕×(1+2.2w)  光束×(1-0.2w)
      //         w = 当前雨量 / 1400，0..1
      //  驱动层（温度/水汽/气压）算出「天气本身」，通过 rainBudget / snowBudget /
      //  pushCloud 给这一层加成。分工是：驱动层决定「下不下、下多大」，这一层决定「怎么演」。
      //  旧的「数量+频率拉满触发超级暴雨」已删除 —— 暴雨该由气压骤降 + 水汽饱和
      //  自然产生，不该由闪电滑杆触发（因果反了，且会和水汽模块互相打架）。
      //  三条铁律：
      //    1. 只改「推给引擎的值」，绝不改用户的滑杆位置。关掉闪电立刻复原。
      //    2. 用户一动某个云/光滑杆，只有那一个参数归用户（taken），其余照常联动。
      //       接管标记只在「闪电关掉」或「离开雨场景」时清除。
      //    3. 只做「压暗」，不做「改形状」：雷雨天要一整片压下来的黑云。
      // ======================================================================
      // 雷暴压暗的强度 0..1，不是布尔。
      // 布尔的话「进入雷暴」和「离开雷暴」都是瞬间切换，画面直接闪一下黑/闪一下亮。
      // 改成数值 + 每拍逼近：压暗要一两秒才到位，也要一两秒才恢复 —— 和云聚集/散开同节奏。
      let stormDim = 0;
      // 上一次真正推给引擎的场景。驱动层每拍重算形态，只有真的变了才重绘 ——
      // setScene 会重建雨滴数组，每拍都调会让画面卡顿。
      let lastShape = "none";
      // 「用户接管」按参数分开记，不再一动手就整体停掉联动。
      const taken = { amount: false, density: false, unite: false, opacity: false, wind: false, sun: false };
      function clearTaken() {
        for (const k in taken) taken[k] = false;
      }

      let immersive = false;
      // 裸全屏（「开始建造」走的这条路）：比壁纸模式藏得更彻底。
      // 壁纸模式的 immersiveCss 故意保留输入框那一座座位（见那里的注释），
      // 那是给「壁纸与交互」配的 —— 建造时留着它只会挡画面。
      let immersiveBare = false;
      let glassSaved = null;
      let oceanState = "pending";
      const glass = doc.createElement("style");
      glass.id = IDS.glass;
      (doc.head || doc.documentElement).appendChild(glass);

      function paintGlass(value) {
        // 裸全屏时追加一条：把输入框那一整座座位也藏掉。
        // 壁纸模式保留它（用户要边看边跟 AI 说话），建造模式不要 ——
        // 建造时画面上只该有世界本身。
        const bareCss = immersiveBare ? `
  body [data-composer-seat],
  body [data-slot="main"] [data-slot="conversation.hero.frame"],
  body [data-slot="main"] [data-conversation-scroll] {
    display: none !important;
  }
` : "";
        glass.textContent = glassCss(value) + immersiveCss(immersive) + bareCss;
        const targets = [doc.documentElement, doc.body].filter(Boolean);
        if (glassSaved === null) {
          glassSaved = targets.map((element) => ({
            element,
            value: element.style.getPropertyValue("background"),
            priority: element.style.getPropertyPriority("background"),
          }));
        }
        if (oceanState === "failed") {
          restorePageBackground();
        } else {
          for (const element of targets) element.style.setProperty("background", "transparent", "important");
        }
      }

      // 沉浸模式切换：Ctrl+Shift+H。只切一个变量再重画玻璃即可，
      // 沉浸态的内容由 immersiveCss() 决定。
      // 沉浸模式：隐藏 DSH 界面，并在屏幕正中放一个「回到界面」大按钮。
      // 没有这个按钮，用户进去就出不来 —— 快捷键不能作为唯一出口。
      let restoreBtn = null;
      let dpadHint = null;      // 「回到界面」左边的方向键提示
      let mindBtn = null;       // 「开启灵智」，排在方向键提示左边
      let gameBtn = null;       // 「游戏」，排在开启灵智左边
      let voiceBtn = null;      // 「音色」，排在游戏左边
      let profileBtn = null;    // 「画像」，排在音色左边
      // 音色常量放在这里而不是后面：setImmersive 建按钮时就要读它们，
      // 声明在后面会撞 TDZ（const 不像 function 那样提升）。
      const QORA_VOICE_KEY = "dsh-weather-sandbox/qoraVoice";
      const QORA_VOICES = ["F2", "M2", "M3"];
      // 画像的存储键。声明在这里（而不是面板那边）是因为开启灵智的
      // mindProfileNote() 要用它，那边在文件更靠前的位置 —— 晚声明会撞 TDZ。
      const PROFILE_KEY = "dsh-weather-sandbox/profile";
      // bare = true：只进全屏，不建那一组附带按钮（回到界面 / 方向键 /
      // 灵智 / 游戏 / 语音 / 画像）。「看世界」走这条路 —— 它只要全屏本身。
      //
      // 为什么需要：那组按钮是给「壁纸与交互」模式配的，属于另一条路线。
      // 「看世界」只是想安静地看方块，附带六个按钮反而挡画面。
      function setImmersive(next, bare) {
        immersive = !!next;
        // 裸全屏标志必须在 paintGlass 之前设好 —— 由它决定要不要藏输入框
        immersiveBare = immersive && !!bare;
        // 【退出沉浸 ≠ 退出方块大陆】（本轮改动）
        // 原来这里是「退出沉浸就自动取消勾选方块大陆」，理由是
        // 「回到有对话框的界面鼠标就转不动世界了，方块层只剩一张背景图」。
        // 但这个理由现在不成立了：
        //   1. 用户需要「切出去和 AI 说话 → 切回来看方块长出来」，
        //      取消勾选会把世界重置（引擎模块被卸载重建），说一句话世界就没了。
        //   2. 背后那张方块图继续画着，本来也不影响前面的界面。
        // 所以现在退出沉浸只把界面还回来，方块世界原地保留。
        // 真要关方块大陆，用户自己去取消那个勾选框 —— 那是显式操作。
        paintGlass(readSettings().glass);
        if (immersive && bare) {
          // 裸全屏：一个附带按钮都不建，已有的也一并收掉
          for (const b of [restoreBtn, dpadHint, mindBtn, gameBtn, voiceBtn, profileBtn]) {
            try { if (b) b.remove() } catch (error) { /* 已移除 */ }
          }
          restoreBtn = null; dpadHint = null; mindBtn = null;
          gameBtn = null; voiceBtn = null; profileBtn = null;
          try { setGameMenu(false) } catch (error) { /* 没这个菜单 */ }
        } else if (immersive) {
          if (!restoreBtn) {
            restoreBtn = doc.createElement("button");
            restoreBtn.type = "button";
              restoreBtn.innerHTML = '<span class="oss-gold-shine">回到界面</span>';
            restoreBtn.title = "回到界面";
              restoreBtn.style.cssText = [
                // 与悬浮按钮（right:14px / bottom:14px / 30x30）并排：放在它左边 8px
                "position:fixed", "right:52px", "bottom:14px", "z-index:2147480099",
                "height:30px", "padding:0 12px", "border-radius:999px",
                "display:inline-flex", "align-items:center", "justify-content:center", "cursor:pointer",
                "font:inherit", "font-size:11.5px", "font-weight:600", "letter-spacing:.3px", "white-space:nowrap", "overflow:hidden",
                "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
                "border:1px solid #d9a93c99",
                "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
                "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
                "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease, box-shadow 160ms ease",
              ].join(";");
              restoreBtn.addEventListener("mouseenter", () => {
                if (restoreBtn.firstChild) restoreBtn.firstChild.style.filter = "brightness(1.15)";
                restoreBtn.style.transform = "translateY(-1px)";
                restoreBtn.style.boxShadow = "0 3px 16px #00000040, 0 0 0 1px #d9a93c66";
              });
              restoreBtn.addEventListener("mouseleave", () => {
                if (restoreBtn.firstChild) restoreBtn.firstChild.style.filter = "";
                restoreBtn.style.transform = "translateY(0)";
                restoreBtn.style.boxShadow = "0 2px 12px #00000033, 0 0 0 1px #d9a93c22";
              });
            restoreBtn.addEventListener("click", () => setImmersive(false));
            doc.body.appendChild(restoreBtn);
          }
          // 「回到界面」左边一个方形方向键提示。
          // 壁纸模式改名成「壁纸与交互」之后，玩家要知道自己能控制那条鱼 ——
          // 一个方向键图形比一句说明直观，也不占地方。
          if (!dpadHint) {
            dpadHint = doc.createElement("button");
            dpadHint.type = "button";
            dpadHint.title = "方向键移动";
            dpadHint.style.cssText = [
              "position:fixed", "right:148px", "bottom:14px", "z-index:2147480099",
              "width:30px", "height:30px", "padding:0", "border-radius:9px",
              "display:inline-flex", "align-items:center", "justify-content:center",
              "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
              "border:1px solid #d9a93c99", "color:#c9922a", "cursor:pointer",
              "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
              "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
              "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease",
            ].join(";");
            // 标准方向键布局：上面单独一个 ↑，下面一排 ← ↓ →。
            // 不画成「十字星」那种全面屏展开图标 —— 玩家要认的是键盘方向键。
            dpadHint.innerHTML = [
              '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"',
              ' stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">',
              // 上：一个向上箭头
              '<path d="M12 3.2 12 8.4M9.6 5.6 12 3.2l2.4 2.4"/>',
              // 下排三个：左、下、右
              '<path d="M4.2 16.6 6.6 16.6M5.4 15.4 4.2 16.6l1.2 1.2"/>',
              '<path d="M12 14.2 12 19.4M9.6 17 12 19.4l2.4-2.4"/>',
              '<path d="M19.8 16.6 17.4 16.6M18.6 15.4 19.8 16.6l-1.2 1.2"/>',
              '</svg>',
            ].join("");
            dpadHint.addEventListener("click", () => {
              // 点它不做事，只是一个提示 —— 但它得能吃掉点击，否则会穿透到世界上去
            });
            doc.body.appendChild(dpadHint);
          }
          // 「开启灵智」并进右下角这一排，排在方向键提示左边。
          // 放在这里而不是面板里：灵智是「在世界里发生的事」，面板是调参的地方。
          if (!mindBtn) {
            mindBtn = doc.createElement("button");
            mindBtn.type = "button";
            mindBtn.textContent = "开启灵智";
            mindBtn.title = "新开一个对话，让它能想事、能跟你说话（推荐用极简预设，聊得久）";
            mindBtn.style.cssText = [
              "position:fixed", "right:186px", "bottom:14px", "z-index:2147480099",
              "height:30px", "padding:0 12px", "border-radius:999px",
              "display:inline-flex", "align-items:center", "justify-content:center", "cursor:pointer",
              "font:inherit", "font-size:11.5px", "font-weight:600", "letter-spacing:.3px", "white-space:nowrap",
              "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
              "border:1px solid #d9a93c99", "color:#c9922a",
              "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
              "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
              "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease",
            ].join(";");
            mindBtn.addEventListener("click", () => { onMind(); });
            doc.body.appendChild(mindBtn);
          }
          // 「游戏」排在开启灵智左边。点它只弹一个很小的目录（往上偏左），
          // 目录里再点游戏，才出画面 —— 两层，不一次端上来一个大窗。
          if (!gameBtn) {
            gameBtn = doc.createElement("button");
            gameBtn.type = "button";
            gameBtn.textContent = "🎮 游戏";
            gameBtn.title = "选一个游戏，和它一起玩";
            gameBtn.style.cssText = [
              "position:fixed", "right:266px", "bottom:14px", "z-index:2147480099",
              "height:30px", "padding:0 12px", "border-radius:999px",
              "display:inline-flex", "align-items:center", "justify-content:center", "cursor:pointer",
              "font:inherit", "font-size:11.5px", "font-weight:600", "letter-spacing:.3px", "white-space:nowrap",
              "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
              "border:1px solid #d9a93c99", "color:#c9922a",
              "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
              "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
              "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease",
            ].join(";");
            gameBtn.addEventListener("click", () => { setGameMenu(!gameMenuOpen); });
            doc.body.appendChild(gameBtn);
          }
          // 「音色」排在游戏左边。点一次轮换一个音色，并且立刻念一句样音 ——
          // 那句样音同时干两件事：让你听到效果，以及解开浏览器的自动播放限制
          // （用户手势之后才允许出声，一旦点过，后面鱼说话就不会被拦）。
          if (!voiceBtn) {
            voiceBtn = doc.createElement("button");
            voiceBtn.type = "button";
            voiceBtn.style.cssText = [
              "position:fixed", "right:340px", "bottom:14px", "z-index:2147480099",
              "height:30px", "padding:0 12px", "border-radius:999px",
              "display:inline-flex", "align-items:center", "justify-content:center", "cursor:pointer",
              "font:inherit", "font-size:11.5px", "font-weight:600", "letter-spacing:.3px", "white-space:nowrap",
              "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
              "border:1px solid #d9a93c99", "color:#c9922a",
              "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
              "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
              "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease",
            ].join(";");
            const label = () => {
              const now = (typeof getQoraVoice === "function") ? getQoraVoice() : "M3";
              const names = { F2: "女声", M2: "男声", M3: "少年" };
              voiceBtn.textContent = "🔊 " + (names[now] || now);
              voiceBtn.title = "点一下换音色并试听（F2 女声 / M2 男声 / M3 少年）";
            };
            label();
            voiceBtn.addEventListener("click", () => {
              const order = ["M3", "F2", "M2"];
              const now = getQoraVoice();
              const next = order[(order.indexOf(now) + 1) % order.length];
              setQoraVoice(next);
              label();
              // 试听：一句最能听出音色差别的话
              try { speakText("哎你听我说话，这声儿行不行？"); } catch (error) { /* 没声音就算了 */ }
            });
            doc.body.appendChild(voiceBtn);
          }
          // 「画像」：你写一句话，告诉它你希望它怎么对你说话、或者它该是什么人。
          // 内容存 localStorage（只有你能写），下次开启灵智时随消息一起交给它。
          if (!profileBtn) {
            profileBtn = doc.createElement("button");
            profileBtn.type = "button";
            profileBtn.textContent = "🎭 画像";
            profileBtn.title = "写一句：你希望它怎么对你说话，或者它该是什么性格";
            profileBtn.style.cssText = [
              "position:fixed", "right:414px", "bottom:14px", "z-index:2147480099",
              "height:30px", "padding:0 12px", "border-radius:999px",
              "display:inline-flex", "align-items:center", "justify-content:center", "cursor:pointer",
              "font:inherit", "font-size:11.5px", "font-weight:600", "letter-spacing:.3px", "white-space:nowrap",
              "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
              "border:1px solid #d9a93c99", "color:#c9922a",
              "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
              "box-shadow:0 2px 12px #00000033, 0 0 0 1px #d9a93c22",
              "transition:opacity 160ms ease, transform 160ms ease, color 160ms ease",
            ].join(";");
            profileBtn.addEventListener("click", () => { openProfilePanel(); });
            doc.body.appendChild(profileBtn);
          }
        } else if (restoreBtn) {
          restoreBtn.remove();
          restoreBtn = null;
          if (dpadHint) { dpadHint.remove(); dpadHint = null; }
          if (mindBtn) { mindBtn.remove(); mindBtn = null; }
          if (gameBtn) { gameBtn.remove(); gameBtn = null; }
          if (voiceBtn) { voiceBtn.remove(); voiceBtn = null; }
          if (profileBtn) { profileBtn.remove(); profileBtn = null; }
          setGameMenu(false);
        }
        // 方块大陆的动作按钮：进了世界就出，离开世界就收。
        // 它们属于「在世界里操作」，所以不在面板里，直接浮在画面右下角。
        updateVoxelHud();
        // 对话按钮的文字跟着沉浸状态走（「对话」/「看世界」）
        try { syncTalkButton() } catch (error) { /* 按钮还没建 */ }
        // 底部物品栏（材质选择）：同一个条件 —— 只有方块世界里才有东西可建。
        updateHotbar();
        // AI 建造台：和物品栏同一个条件 —— 只在方块世界里出现。
        // 它是第二种建造方式（AI 一句话建），和手搭并列。
        updateAiPanel();
        // 【重新进方块世界 = 重启 AI 通道轮询】
        // 轮询在连续失败 5 次后会自己停下（避免 404 刷屏拖死页面）。
        // 用户重新进来时给它一次机会 —— 这时候 Host 路由通常已经就绪了。
        try {
          if (immersive && readSettings().voxelVisible === true) {
            aiChannelStopped = false
            aiFailCount = 0
            aiPollDelay = AI_POLL_FAST
            if (!aiPollTimer && !aiPolling) scheduleAiPoll(300)
          }
        } catch (error) { /* 忽略 */ }
      }

      // ============================================================
      //  世界里的方块动作条（收纳 / 放回）
      // ============================================================
      // 为什么不放在面板里：
      //   面板是「调世界参数」的地方，而收纳/放回是「在世界里动手」。
      //   玩家进了方块大陆，界面全让开了，按钮应该跟着世界一起出现，
      //   放在右下角和「回到界面」并排 —— 那里本来就是世界的控制区。
      let voxelHud = null
      let voxelHudStat = null
      let voxelHudDemolish = null

      function buildVoxelHud() {
        const host = doc.createElement("div")
        host.id = IDS.pane + "-voxel-hud"
        host.style.cssText = [
          "position:fixed", "right:14px", "bottom:52px", "z-index:2147480098",
          "display:none", "flex-direction:column", "align-items:flex-end", "gap:8px",
          "pointer-events:none",
        ].join(";")

        const stat = doc.createElement("div")
        stat.style.cssText = [
          "font:inherit", "font-size:11px", "font-weight:600",
          "padding:3px 9px", "border-radius:999px",
          "background:#000000cc", "color:#fff", "letter-spacing:.2px",
          "pointer-events:none", "display:none",
        ].join(";")

        const row = doc.createElement("div")
        row.style.cssText = "display:flex;gap:8px;pointer-events:auto"

        const mkBtn = (label, title) => {
          const b = doc.createElement("button")
          b.type = "button"
          b.textContent = label
          b.title = title || label
          // 统一黄框：样式全在 .oss-hud-btn 里，这里不写内联颜色，
          // 免得以后再改配色要逐处找。
          b.className = "oss-hud-btn"
          return b
        }

        // 固化：把零散的几块合成一个整体。
        // 没有它的话，分几次建出来的楼是「好几栋」——
        // 拖动只动其中一栋，地基走了上层留在原地。
        const fuse = mkBtn("固化并保存图纸", "把所有建筑合并成一个整体，同时把图纸存进仓库")
        // 一键拆除：拆干净，砖全部进仓库。
        // 和「收纳」的区别要说清：
        //   收纳 = 存成蓝图（以后能放回来）
        //   拆除 = 变回散砖（砖进仓库，蓝图没了）
        const demolish = mkBtn("拆除", "拆掉世界里所有方块，砖块全部收进仓库")
        // 重置：清空存档，重新搭样板凉亭。
        // 它是「我把世界搞乱了想重来」的出口 —— 也顺便清掉 localStorage 里的存档。
        const reset = mkBtn("重置", "清空世界并重新搭一座样板凉亭")
        // 仓库：一次看三样东西 —— 砖头 / 图纸 / 宏
        const wh = mkBtn("仓库", "查看砖头、图纸、宏三个仓库")
        fuse.addEventListener("click", onVoxelFuse)
        demolish.addEventListener("click", onVoxelDemolish)
        reset.addEventListener("click", onVoxelReset)
        wh.addEventListener("click", toggleWarehouses)

        row.append(fuse, demolish, reset, wh)
        host.append(stat, row)
        doc.body.appendChild(host)

        voxelHud = host
        voxelHudStat = stat
        voxelHudDemolish = demolish
      }

      // 固化：把所有建筑合成一个整体。
      // 场景：分几次建出来的楼是好几栋，拖一栋其他不动。
      // 合并后共享一个 buildId —— 拖、转、拆存图纸都按整栋算。
      // 固化：把零散的建筑合成一个整体，并且【存进图纸仓库】。
      //
      // 【为什么要存图纸】
      // 之前只做合并，结果是「固化完仓库里什么都没有」——
      // 固化在用户看来就是「把这栋楼定下来」，定下来的东西当然该有档案。
      // 而且不存的话，拆掉它就彻底没了，固化等于白做。
      //
      // 【为什么要求命名】
      // 「整体-001」这种自动名没有意义，用户分不清哪个是哪个。
      // 让用户起个名字（或看到默认名直接确认），图纸仓库才是有用的。
      function onVoxelFuse() {
        const vp = win.__voxelPass
        if (!vp || typeof vp.mergeBuildings !== "function") {
          aiLog("固化不可用：引擎没有 mergeBuildings")
          return
        }
        const list = typeof vp.listBuildingRots === "function" ? vp.listBuildingRots() : []
        // 【只排除内置样板，别排除玩家的东西】
        // pavilion / boat 是插件自带的场景，一直躺在世界里。
        // 不排除的话，用户点一次固化，凉亭和船就被吞进他的建筑里 ——
        // 拆的时候跟着消失，图纸里还多出一艘船。
        //
        // 但 "user" 绝对不能排除：那是玩家手点放出来的方块，
        // 正是最该被固化的东西。之前把它和样板一起排除，
        // 结果玩家搭了 45 块点固化，什么都不弹。
        const SKIP = new Set(["pavilion", "boat"])
        const ids = list
          .map((b) => b.id)
          .filter((id) => id && !SKIP.has(id) && !id.startsWith("macro:") && !id.startsWith("bp:"))
        if (!ids.length) {
          aiLog("固化：世界里没有可合并的建筑（样板凉亭/船不算）")
          return
        }

        // 推荐名：取第一栋有意义的名字，否则「建筑-001」
        // 推荐名：优先用有名字的；只有 user/ai 这种默认值时给「建筑-001」
        const first = ids.find((id) => !/^(ai$|user$|testbox$|saved$|agent$|pavilion$|boat$|macro:|bp:|整体-)/.test(id))
        let suggest = first || ""
        if (!suggest) {
          let n = 1
          const taken = new Set((vp.listBlueprints ? vp.listBlueprints() : []).map((b) => b.name))
          while (taken.has("建筑-" + String(n).padStart(3, "0"))) n++
          suggest = "建筑-" + String(n).padStart(3, "0")
        }

        askFuseName(ids, suggest)
      }

      // 命名框：一个小输入框 + 确定/取消。
      // 回车 = 确定，Esc = 取消。确定之后才真正合并 + 存图纸。
      function askFuseName(ids, suggest) {
        const old = doc.getElementById(IDS.pane + "-fuse")
        if (old) old.remove()

        const box = doc.createElement("div")
        box.id = IDS.pane + "-fuse"
        box.style.cssText = [
          "position:fixed", "left:50%", "top:50%", "transform:translate(-50%,-50%)",
          "z-index:2147480100", "padding:18px 20px", "border-radius:16px",
          "background:rgba(20,24,32,.96)", "color:#fff", "min-width:300px",
          "border:1px solid #ffffff44", "pointer-events:auto",
          "font:13px/1.6 system-ui,-apple-system,sans-serif",
          "backdrop-filter:blur(16px)", "-webkit-backdrop-filter:blur(16px)",
          "box-shadow:0 12px 40px #00000088",
        ].join(";")

        const title = doc.createElement("div")
        title.textContent = "固化并存入图纸仓库"
        title.style.cssText = "font-weight:700;font-size:14px;margin-bottom:4px"
        const hint = doc.createElement("div")
        hint.textContent = "合并 " + ids.length + " 个建筑，起个名字存进仓库"
        hint.style.cssText = "opacity:.6;font-size:12px;margin-bottom:12px"

        const input = doc.createElement("input")
        input.type = "text"
        input.value = suggest
        input.style.cssText = [
          "width:100%", "box-sizing:border-box", "height:34px", "padding:0 10px",
          "border-radius:10px", "border:1px solid #ffffff44",
          "background:rgba(255,255,255,.08)", "color:#fff",
          "font:inherit", "outline:none",
        ].join(";")

        const row = doc.createElement("div")
        row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:14px"

        const mk = (label, primary) => {
          const b = doc.createElement("button")
          b.type = "button"
          b.textContent = label
          b.style.cssText = [
            "height:32px", "padding:0 16px", "border-radius:999px", "cursor:pointer",
            "font:inherit", "font-weight:700", "font-size:12.5px",
            primary
              ? "border:1px solid #d9a93c99;background:#d9a93c22;color:#fff"
              : "border:1px solid #ffffff44;background:transparent;color:#fff",
          ].join(";")
          return b
        }
        const ok = mk("固化", true)
        const cancel = mk("取消", false)

        const finish = (name) => {
          try { box.remove() } catch (err) { /* 已移除 */ }
          if (!name) return
          const vp = win.__voxelPass
          if (!vp || typeof vp.mergeBuildings !== "function") return
          // 【和 AI 走同一个函数】
          // 固化的完整语义（合并 + 存图纸）在引擎的 mergeBuildings 里，
          // 第三个参数 saveName 传了就连图纸一起存。
          // 界面这里不再自己调 snapshotBuilding —— 两边各写一遍就会漂移。
          const r = vp.mergeBuildings(ids, name, name)
          if (!r || !r.ok) {
            aiLog("固化失败：" + ((r && r.error) || "unknown"))
            return
          }
          if (r.snapshot && r.snapshot.ok) {
            aiLog("固化完成：" + name + "（" + r.blocks + " 块），图纸已存入仓库")
          } else {
            aiLog("固化完成：" + name + "（" + r.blocks + " 块），但图纸保存失败")
          }
          refreshVoxelHud()
        }

        ok.addEventListener("click", () => finish(String(input.value || "").trim()))
        cancel.addEventListener("click", () => finish(null))
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); finish(String(input.value || "").trim()) }
          else if (ev.key === "Escape") { ev.preventDefault(); finish(null) }
        })

        row.append(cancel, ok)
        box.append(title, hint, input, row)
        doc.body.appendChild(box)
        try { input.focus(); input.select() } catch (err) { /* 焦点失败不影响 */ }
      }

      // 重置世界：清存档 + 重新搭样板凉亭
      function onVoxelReset() {
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.resetWorld !== "function") return
          const n = vp.resetWorld()
          refreshVoxelHud()
          if (typeof toast === "function") toast("已重置，重新搭了 " + n + " 块样板")
        } catch (error) { console.warn("[Open Sea Shelter] reset failed", error) }
      }

      // 一键拆除：把世界拆干净，砖进仓库。
      // 不做二次确认 —— 砖不会丢（全在仓库里），所以拆错了可以重新搭。
      function onVoxelDemolish() {
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.demolishAll !== "function") return
          const s = vp.stats ? vp.stats() : null
          // 【空世界也照样执行，不再静默 return】
          // 按钮现在已经永不置灰，点了就该给个明确回应，
          // 而不是什么也不发生（那才是真的"按不动"）。
          //
          // 注意判据是 s.total > 0 才算"有东西"：
          // 一个方块也是方块，不能因为数量少就当成空。
          if (!s || !s.total) {
            if (typeof toast === "function") toast("世界是空的，没有可拆的方块")
            return
          }
          // demolishAll 现在返回 { count, saved } —— 每栋建筑会先存成图纸再拆
          const r = vp.demolishAll()
          refreshVoxelHud()
          if (typeof toast === "function") {
            const cnt = r && Number.isFinite(r.count) ? r.count : 0
            const saved = r && r.saved ? r.saved.length : 0
            toast(saved > 0
              ? "拆除 " + cnt + " 块，存下 " + saved + " 份图纸"
              : "拆除 " + cnt + " 块，已收进仓库")
          }
        } catch (error) { console.warn("[Open Sea Shelter] demolish failed", error) }
      }

      // 刷新动作条的可见性和文字。
      // 只在「沉浸态 + 方块大陆开着」时显示 —— 其他时候玩家在调参数，
      // 画面上不该多出两个按钮。
      function updateVoxelHud() {
        let want = false
        try {
          want = immersive && readSettings().voxelVisible === true
        } catch (error) { want = false }
        if (want && !voxelHud) buildVoxelHud()
        if (!voxelHud) return
        voxelHud.style.display = want ? "flex" : "none"
        if (want) refreshVoxelHud()
      }

      function refreshVoxelHud() {
        if (!voxelHudStat) return
        try {
          const vp = win.__voxelPass
          if (!vp) return
          // 【状态条整条不显示】
          // 用户明确要求：仓库按钮上面那行字（世界 N 块 · 仓库 …）没价值，全去掉。
          // 想看数量点「仓库」按钮，那里有完整的砖头/图纸/宏三个列表。
          //
          // 注意：这段只控制状态文字的显示，不碰按钮的可用性 ——
          // 下面的拆除按钮解禁和仓库刷新必须继续执行。
          voxelHudStat.style.display = "none"
          // 【拆除按钮永不置灰】
          // 用户的要求：世界是空的也该能点。点下去没东西可拆，
          // onVoxelDemolish 里会自己判断并提示，不需要在这里提前禁掉。
          //
          // 之前这里是 !(s && s.total) —— 世界没方块就灰掉。
          // 但那个判断从来没生效过（上面那个 buildVoxelHud 崩溃导致
          // voxelHudDemolish 一直是 null），所以用户一直以为它能点。
          // 修好崩溃之后判断才第一次跑，反而把按钮灰掉了。
          // 按用户的意思：去掉禁用。一个方块也没有也让你点。
          if (voxelHudDemolish) voxelHudDemolish.disabled = false
          // 【仓库面板跟着刷】
          // 拆除/固化都会往图纸仓库里加东西，但 renderWarehouses 以前
          // 只在「面板内部操作」和「点仓库按钮打开」时才被调用。
          // 结果：拆除后图纸确实存进去了，但面板还显示旧内容，
          // 用户以为没存上，非要点一下仓库按钮才刷新 —— 现在这里补上。
          //
          // renderWarehouses 内部有 if (!whPanel) return，
          // 面板没建过就是空操作，不会白造一个出来。
          renderWarehouses()
        } catch (error) { /* 忽略 */ }
      }
      // ============================================================
      //  底部物品栏（材质选择 + 放置/删除）
      // ============================================================
      // 为什么是「底部横条」而不是面板里的按钮：
      //   这是沙盒游戏的通用语言 —— 材质在手边一字排开，点一下就选中，
      //   然后点画面就放。面板是用来调世界参数的，建东西不该把它打开。
      //
      // 只在「沉浸态 + 方块大陆开着」时出现，和右上角的收纳条同一个条件。
      let hotbar = null
      let hotbarMat = 0            // 当前选中的材质索引
      let hotbarErase = false      // 删除模式
      // 这两个必须声明在 buildHotbar 之前：
      // buildHotbar 内部会往里 push，而 let 有 TDZ ——
      // 声明放在函数后面的话，第一次调用就 ReferenceError。
      let matButtons = []
      let eraseBtn = null
      // 施工高度：-1 = 自动（落在这一列顶上），0..31 = 固定层。
      // 和引擎里的 buildY 保持同步，每次改动都 setBuildY 推过去。
      let buildY = -1

      function buildHotbar() {
        const wrap = doc.createElement("div")
        wrap.id = IDS.pane + "-hotbar"
        wrap.style.cssText = [
          "position:fixed", "left:50%", "bottom:14px", "transform:translateX(-50%)",
          "z-index:2147480098", "display:none", "gap:6px", "padding:6px 8px",
          "border-radius:14px", "pointer-events:auto",
          "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 82%, transparent)",
          "border:1px solid #ffffff55",
          "backdrop-filter:blur(12px)", "-webkit-backdrop-filter:blur(12px)",
          "box-shadow:0 4px 20px #00000044",
          "align-items:center",
        ].join(";")

        let mats = []
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.materials === "function") mats = vp.materials()
        } catch (error) { /* 引擎没起来 */ }
        // 引擎还没起来时用一份本地兜底，保证栏位不空
        if (!mats.length) {
          // 和引擎 MATERIALS 保持一致：24 色
          mats = [
            { id: 0, name: "红", css: "#e62e33" },
            { id: 1, name: "黄", css: "#f2c71a" },
            { id: 2, name: "蓝", css: "#298cf2" },
            { id: 3, name: "白", css: "#f0f0ea" },
            { id: 4, name: "橙", css: "#f27a1a" },
            { id: 5, name: "绿", css: "#33b857" },
            { id: 6, name: "浅红", css: "#f79e9e" },
            { id: 7, name: "浅黄", css: "#fae68c" },
            { id: 8, name: "浅蓝", css: "#99c7fa" },
            { id: 9, name: "浅绿", css: "#a6e6ad" },
            { id: 10, name: "深红", css: "#9e1a1f" },
            { id: 11, name: "深黄", css: "#ad850a" },
            { id: 12, name: "深蓝", css: "#0d296b" },
            { id: 13, name: "深绿", css: "#0f5224" },
            { id: 14, name: "浅棕", css: "#d1ae80" },
            { id: 15, name: "棕", css: "#734d29" },
            { id: 16, name: "浅灰", css: "#b8b8b8" },
            { id: 17, name: "深灰", css: "#616166" },
            { id: 18, name: "黑", css: "#1a1a1f" },
            { id: 19, name: "粉", css: "#d98ccc" },
            { id: 20, name: "青", css: "#26a6ad" },
            { id: 21, name: "紫", css: "#7347a6" },
            { id: 22, name: "橄榄", css: "#858c38" },
            { id: 23, name: "肤色", css: "#e0b89e" },
          ]
        }

        const cells = []
        matButtons = []
        // 【24 色默认只露出前 6 个】
        // 全部铺开要 24×34 ≈ 816 像素宽，在 1080p 上几乎占满屏幕下沿，
        // 而且压住了世界。前 6 个是魔方六色，最常用；
        // 剩下的收进一个「更多」展开，需要时再打开。
        // 默认只摆一个颜色块，其余全收起来。
        // 24 个色块一字排开太占地方，而绝大多数时候用的就是手上那一块。
        // 想换色点「›」展开（展开/收起按钮本来就有，这里只是把默认值改成 1）。
        const HOTBAR_SHOWN = 1
        let matExpanded = false
        const matSpacer = []   // 第 7 个以后，展开时才插进 DOM

        for (let idx = 0; idx < mats.length; idx++) {
          const m = mats[idx]
          const b = doc.createElement("button")
          b.type = "button"
          b.title = m.name
          b.dataset.mat = String(m.id)
          b.style.cssText = [
            "width:30px", "height:30px", "padding:0", "border-radius:8px", "cursor:pointer",
            "border:2px solid transparent", "transition:border-color 120ms ease, transform 120ms ease",
            "background:" + m.css,
          ].join(";")
          b.addEventListener("click", () => {
            hotbarMat = m.id
            hotbarErase = false
            refreshHotbar()
          })
          matButtons.push(b)
          if (idx < HOTBAR_SHOWN) {
            cells.push(b)
          } else {
            b.style.display = "none"
            matSpacer.push(b)
            cells.push(b)      // 仍然进 cells，只是先不显示
          }
        }

        // 展开 / 收起按钮：24 色里后 18 个藏在这里
        const expand = doc.createElement("button")
        expand.type = "button"
        expand.title = "展开全部 24 色"
        expand.textContent = "＋"
        expand.style.cssText = [
          "width:26px", "height:30px", "padding:0", "border-radius:8px", "cursor:pointer",
          "border:1px solid #ffffff33", "font-size:14px", "font-weight:700",
          "background:#00000022", "color:inherit",
        ].join(";")
        expand.addEventListener("click", () => {
          matExpanded = !matExpanded
          for (const b of matSpacer) b.style.display = matExpanded ? "block" : "none"
          expand.textContent = matExpanded ? "－" : "＋"
          expand.title = matExpanded ? "收起（只留 6 个常用色）" : "展开全部 24 色"
          refreshHotbar()
        })

        // 分隔线
        const sep = doc.createElement("div")
        sep.style.cssText = "width:1px;height:22px;background:#88888855;margin:0 2px"

        // 删除工具
        const erase = doc.createElement("button")
        erase.type = "button"
        erase.title = "删除（点方块挖掉）"
        erase.textContent = "挖"
        erase.style.cssText = [
          "width:30px", "height:30px", "padding:0", "border-radius:8px", "cursor:pointer",
          "border:2px solid transparent", "font-size:12px", "font-weight:700",
          "background:#00000022", "color:inherit",
        ].join(";")
        erase.addEventListener("click", () => {
          hotbarErase = !hotbarErase
          refreshHotbar()
        })
        eraseBtn = erase

        // 流光：点开一个滑块，0 = 关闭，100 = 最强。默认 50。
        // 放在「挖」右边，因为两者都跟"世界看起来什么样"有关。
        const flowBtn = doc.createElement("button")
        flowBtn.type = "button"
        flowBtn.title = "流光强度（发光方块身上的光带）"
        flowBtn.textContent = "光"
        flowBtn.style.cssText = [
          "width:30px", "height:30px", "padding:0", "border-radius:8px", "cursor:pointer",
          "border:2px solid transparent", "font-size:12px", "font-weight:700",
          "background:#00000022", "color:inherit",
        ].join(";")

        const flowPop = doc.createElement("div")
        flowPop.style.cssText = [
          "position:fixed", "display:none", "z-index:2147480100",
          "padding:8px 10px", "border-radius:10px",
          "background:rgba(20,24,32,.92)", "border:1px solid #ffffff44",
          "box-shadow:0 8px 24px #00000066",
          "font:12px/1.4 system-ui,-apple-system,sans-serif", "color:#e8b64a",
        ].join(";")
        const flowLabel = doc.createElement("div")
        flowLabel.textContent = "流光"
        flowLabel.style.cssText = "margin-bottom:4px;font-weight:700"
        const flowInput = doc.createElement("input")
        flowInput.type = "range"
        flowInput.min = "0"
        flowInput.max = "100"
        flowInput.step = "1"
        flowInput.value = "50"
        flowInput.style.cssText = "width:120px;display:block"
        const flowVal = doc.createElement("div")
        flowVal.textContent = "50"
        flowVal.style.cssText = "opacity:.6;text-align:right;font-size:11px"

        const applyFlow = (v) => {
          flowVal.textContent = String(v)
          const vp = win.__voxelPass
          if (vp && typeof vp.setFlow === "function") vp.setFlow(Number(v))
        }
        flowInput.addEventListener("input", () => applyFlow(flowInput.value))

        flowBtn.addEventListener("click", (ev) => {
          ev.stopPropagation()
          const show = flowPop.style.display !== "block"
          if (show) {
            const r = flowBtn.getBoundingClientRect()
            flowPop.style.left = Math.round(r.left) + "px"
            flowPop.style.top = Math.round(r.top - 78) + "px"
            flowPop.style.display = "block"
          } else {
            flowPop.style.display = "none"
          }
        })
        // 点别处关掉
        doc.addEventListener("click", (ev) => {
          if (flowPop.style.display !== "block") return
          if (flowPop.contains(ev.target) || ev.target === flowBtn) return
          flowPop.style.display = "none"
        }, true)

        flowPop.append(flowLabel, flowInput, flowVal)
        doc.body.appendChild(flowPop)

        // 【这里不能再引用 level】
        // 原来末尾有个「施工高度指示」，永远显示「自动」，没有点击入口，
        // 是块死文字 —— 已经删掉。但删定义时漏了这里的引用，
        // level 成了 undefined，append 直接抛错，整条物品栏都渲染不出来。
        // 表现就是「下面的颜色框框怎么没了」。
        wrap.append(...cells, expand, sep, erase, flowBtn)
        doc.body.appendChild(wrap)
        hotbar = wrap
        refreshHotbar()
      }

      function refreshHotbar() {
        for (const b of matButtons) {
          const id = Number(b.dataset.mat)
          const on = !hotbarErase && id === hotbarMat
          b.style.borderColor = on ? "#d9a93c" : "transparent"
          b.style.transform = on ? "translateY(-2px)" : ""
        }
        if (eraseBtn) {
          eraseBtn.style.borderColor = hotbarErase ? "#d9a93c" : "transparent"
          eraseBtn.style.transform = hotbarErase ? "translateY(-2px)" : ""
        }
      }

      // 设定施工高度并同步给引擎。
      // -1 = 自动；0..31 = 固定在某一层。
      function setBuildY(y) {
        buildY = y < 0 ? -1 : Math.max(0, Math.min(31, y | 0))
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.setBuildY === "function") vp.setBuildY(buildY)
        } catch (error) { /* 引擎没起来 */ }
        refreshHotbar()
      }

      function updateHotbar() {
        let want = false
        try {
          want = immersive && readSettings().voxelVisible === true
        } catch (error) { want = false }
        if (want && !hotbar) buildHotbar()
        if (!hotbar) return
        hotbar.style.display = want ? "flex" : "none"
      }

      // ============================================================
      //  建造交互：点击 / 拖拽 / 右键删除 + 反馈
      // ============================================================
      // 这是「用户体验」的核心，自己搭过房子之后补出来的几件事：
      //
      //   · 原来只用 click —— 想铺一片地板得点几十下。
      //     现在按住左键拖动，经过的每一格都会放一块（MC 的铺法）。
      //   · 原来放置失败完全没反馈。现在：
      //       点中了但那一列满了 → 提示"这一列到顶了"
      //       没点中地面（点到天上去了）→ 静默（这是正常的，不该报警）
      //   · 原来删除要先点「挖」按钮再点方块，太绕。
      //     现在右键点方块直接删，左键放、右键删，符合沙盒习惯。
      //   · 材质索引越界（比如以后面板传来 99）现在被夹到合法范围，
      //     不会静默画成白玉。
      //
      // 事件分工（重要，别改乱）：
      //   pointerdown/move/up  —— 建造拖拽，用【冒泡】阶段
      //   click                —— 不用了（拖拽已经把单击包含了）
      //   壁纸模式那套点鱼/点地面用的是 document 的【捕获】阶段，
      //   它在冒泡之前跑，且只在没点中 UI 时才起作用 —— 两边不冲突。

      let buildDragging = false
      let lastPlacedKey = ""

      function canBuild(e) {
        if (!immersive) return false
        try { if (readSettings().voxelVisible !== true) return false } catch (error) { return false }
        if (!e) return false
        if (e.target && e.target.closest && e.target.closest(
          "button, input, .oss-panel, .oss-subpanel, .oss-game, .oss-gamemenu, #" + IDS.pane + "-hotbar, #" + IDS.pane + "-voxel-hud"
        )) return false
        // 游戏开着时一律不建造：玩家在棋盘上拖，不该顺手盖一栋楼。
        // 用 globalThis 上的标记而不是闭包里的 gameOpen：canBuild 定义在游戏窗之前，
        // 直接引用会在初始化完成前撞上 TDZ（那不是「false」，是抛错）。
        if (win.__ossGameOpen === true) return false
        return true
      }

      // 夹到合法材质范围。越界时按白玉处理并提醒一次。
      function safeMat(m) {
        const v = Number(m)
        // 【上限曾经写成 11，这是错的】
        // 调色板有 24 个材质（0..23）。写成 >11 之后，材质 12~23
        // （深蓝/深绿/棕/灰/黑/粉/青/紫/橄榄/肤色）全被判成"无效"，
        // 于是统统退回 0（红）—— 用户看到的就是"点什么都是红方块"。
        // 真正的边界由引擎的 MATERIALS 长度决定，这里跟它对齐。
        let max = 23
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.materials === "function") {
            const mats = vp.materials()
            if (mats && mats.length) max = mats.length - 1
          }
        } catch (error) { /* 引擎没起来就用 23 */ }
        if (!Number.isInteger(v) || v < 0 || v > max) {
          toast("材质无效，已用红色代替")
          return 0
        }
        return v
      }

      // 极简提示条：出现在画面上部中间，1.2 秒后自己消失。
      // 不做队列、不堆叠 —— 同一时刻只会有一条，新的覆盖旧的。
      // 建造反馈不需要历史记录，用户要的是"我刚才那一下成了没有"。
      let toastEl = null
      let toastTimer = 0
      function toast(text) {
        if (!text) return
        if (!toastEl) {
          toastEl = doc.createElement("div")
          toastEl.style.cssText = [
            "position:fixed", "left:50%", "top:64px", "transform:translateX(-50%)",
            "z-index:2147480100", "pointer-events:none",
            "padding:6px 14px", "border-radius:999px",
            "font:inherit", "font-size:12px", "font-weight:600", "letter-spacing:.3px",
            "background:#000000cc", "color:#fff", "white-space:nowrap",
            "opacity:0", "transition:opacity 160ms ease",
          ].join(";")
          doc.body.appendChild(toastEl)
        }
        toastEl.textContent = text
        toastEl.style.opacity = "1"
        if (toastTimer) win.clearTimeout(toastTimer)
        toastTimer = win.setTimeout(() => {
          if (toastEl) toastEl.style.opacity = "0"
          toastTimer = 0
        }, 1200)
      }

      function doPlaceAt(clientX, clientY, mat) {
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.placeAt !== "function") return false
          const r = vp.placeAt(clientX, clientY, mat, "user")
          if (r) {
            lastPlacedKey = r.x + "," + r.y + "," + r.z
            refreshVoxelHud()
            return true
          }
          // 失败分两种，只有一种是用户需要知道的：
          //   能拾取到地面但放不上去 → 这一列到顶了（32 层）
          //   拾取不到地面          → 点到天上去了，正常，不提示
          if (typeof vp.pick === "function" && vp.pick(clientX, clientY)) {
            toast("这一列到顶了（32 层）")
          }
          return false
        } catch (error) { return false }
      }

      function doRemoveAt(clientX, clientY) {
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.removeAt !== "function") return false
          const r = vp.removeAt(clientX, clientY)
          if (r) { refreshVoxelHud(); return true }
          return false
        } catch (error) { return false }
      }

      // ---- 左键：按下即放，拖动连放 ----
      // 三种建法，从慢到快：
      //   ① 单击 / 拖动        —— 一块一块放（精修用）
      //   ② Shift + 拖框       —— 一片平面一次填满（屋顶、地板）
      //   ③ Alt + 拖框         —— 一片立方体一次填满（柱子、墙体）
      // ② 和 ③ 的差别是「一层的面」和「有高度的体」，后者是盖柱子/墙的关键。
      let regionStart = null
      let regionMode = ""        // "flat" = 平面， "solid" = 立方体
      let regionEl = null
      // 防误触：按下后必须真的移动超过这个像素数才算「拖动」
      const DRAG_THRESHOLD = 4
      let dragStartX = 0
      let dragStartY = 0
      let dragMoved = false

      function showRegionBox(x1, y1, x2, y2) {
        if (!regionEl) {
          regionEl = doc.createElement("div")
          regionEl.style.cssText = [
            "position:fixed", "z-index:2147480101", "pointer-events:none",
            "border:1px dashed #d9a93c", "background:#d9a93c22", "border-radius:2px",
          ].join(";")
          doc.body.appendChild(regionEl)
        }
        regionEl.style.display = "block"
        regionEl.style.left = Math.min(x1, x2) + "px"
        regionEl.style.top = Math.min(y1, y2) + "px"
        regionEl.style.width = Math.abs(x2 - x1) + "px"
        regionEl.style.height = Math.abs(y2 - y1) + "px"
      }
      function hideRegionBox() {
        if (regionEl) regionEl.style.display = "none"
      }

      // ============================================================
      //  拖拽旋转建筑
      // ============================================================
      // 按住一栋楼左右拖 = 这栋楼绕自己的竖轴转，世界不动。
      //
      // 【怎么和「放置方块」区分】
      // 按下时先问引擎：这个点在哪栋楼上？
      //   在建筑上 → 进入旋转模式，整个拖动过程不放任何方块
      //   不在建筑上 → 走原来的放置/挖除逻辑
      // 所以拖建筑旋转、拖空地盖房子，是同一个左键的两个分支。
      //
      // 【为什么每拖 90px 才转一档】
      // 转一格就响太灵敏，手一抖就转过去了。
      // 90px 大约是屏幕上半个建筑宽度，拖起来跟手。
      const ROT_DRAG_PX = 90
      let rotateTarget = null        // 正在旋转的 buildId
      let rotateStartX = 0
      let rotateBaseRot = 0
      let rotateLastStep = 0

      // ============================================================
      //  拖拽移动建筑
      // ============================================================
      // 按住 Ctrl + 左键拖一栋楼 = 这栋楼在地面上平移。
      //
      // 为什么不和旋转共用左键：
      //   同一栋楼上「左右拖」和「上下拖」都是很自然的动作，靠方向猜意图不可靠。
      //   给移动单独一个修饰键，两件事就不会打架。
      //
      // 拖拽期间**不实时改数据**，只在松手时一次性落位 ——
      // 实时改的话每移动一像素就要遍历几百块方块，必然卡。
      // 拖的时候只画一个跟随的提示，松手才真正搬。
      // 【不用固定的「每像素多少格」】
      // 原来写死 0.25 格/像素，结果拖一小段就飞出很远 ——
      // 因为那个值比屏幕实际对应的比例大好几倍，而且视角一变就不准。
      //
      // 现在改成【按世界坐标算】：
      //   按下时记起点对应的地面格，松开时记终点对应的地面格，
      //   两者之差就是移动量。拖多少像素就走多少，和眼睛看到的一致。
      let moveTarget = null
      let moveStartX = 0
      let moveStartY = 0
      let moveStartCell = null       // 按下时对应的地面格 {x, z}
      let moveDragging = false

      function tryBeginMove(e) {
        const vp = win.__voxelPass
        if (!vp || typeof vp.pickBuilding !== "function") return false
        let hit = null
        try { hit = vp.pickBuilding(e.clientX, e.clientY) } catch (error) { return false }
        if (!hit || !hit.building) return false
        moveTarget = hit.building
        moveStartX = e.clientX
        moveStartY = e.clientY
        // 记下起点对应的地面格 —— 后面用「终点格 - 起点格」算位移，
        // 这样灵敏度天然和视角一致，不用调任何常数。
        moveStartCell = hit.cell ? { x: hit.cell.x, z: hit.cell.z } : null
        moveDragging = false
        toast("抓住 " + hit.building + "，拖动搬到别处")
        return true
      }

      function updateMove(e) {
        if (!moveTarget) return
        const dx = e.clientX - moveStartX
        const dy = e.clientY - moveStartY
        // 超过阈值才算真的在拖
        if (!moveDragging && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
        moveDragging = true
      }

      function endMove(e) {
        if (!moveTarget) return false
        const bid = moveTarget
        const moved = moveDragging
        moveTarget = null
        moveDragging = false
        if (!moved) return true

        // 松手才落位。
        // 【位移 = 终点地面格 - 起点地面格】
        // 不再用「像素 × 常数」，而是真的问引擎：松手这个屏幕点对应哪个格子。
        // 于是拖多少像素就走多少，不同缩放下手感一致。
        let dxCell = 0
        let dzCell = 0
        try {
          const vp2 = win.__voxelPass
          if (vp2 && typeof vp2.pick === "function" && moveStartCell && e) {
            const endCell = vp2.pick(e.clientX, e.clientY)
            if (endCell) {
              dxCell = endCell.x - moveStartCell.x
              dzCell = endCell.z - moveStartCell.z
            }
          }
        } catch (error) { /* 拾取失败就当没移动 */ }
        moveStartCell = null
        if (dxCell === 0 && dzCell === 0) { toast("没移动"); return true }

        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.canMoveBuilding === "function") {
            const chk = vp.canMoveBuilding(bid, dxCell, dzCell)
            if (chk && !chk.ok) {
              toast("搬不动：超出世界边界")
              return true
            }
          }
          if (vp && typeof vp.setBuildingOffset === "function") {
            const r = vp.setBuildingOffset(bid, dxCell, dzCell)
            if (r && r.ok) toast(bid + " 移动 " + dxCell + "," + dzCell + " 格")
            else toast("移动失败: " + ((r && r.error) || "未知"))
          }
        } catch (error) {
          toast("移动抛错: " + (error && error.message ? error.message : error))
        }
        return true
      }

      // ============================================================
      //  旋转 / 移动的修饰键
      // ============================================================
      // 用户的原话：「左键是点键，点方块给用户造件作用。
      // 现在左键如果点到建筑上，直接变成旋转了。」
      //
      // 所以：左键永远只用于建造，不再抢。
      // 要旋转或移动，必须先按住 R 或 M 再拖：
      //   R + 左键拖建筑  → 旋转
      //   M + 左键拖建筑  → 移动
      // 按 R/M 的时候给个提示，让人知道现在进入了哪个模式。
      let keyR = false
      let keyM = false

      function onModKeyDown(e) {
        // 输入框里打字时不要抢键
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : ''
        if (tag === 'input' || tag === 'textarea') return
        if (e.target && e.target.isContentEditable) return
        if (e.key === 'r' || e.key === 'R') {
          if (!keyR) { keyR = true; toast('R：拖建筑旋转') }
        } else if (e.key === 'm' || e.key === 'M') {
          if (!keyM) { keyM = true; toast('M：拖建筑移动') }
        }
      }

      function onModKeyUp(e) {
        if (e.key === 'r' || e.key === 'R') keyR = false
        if (e.key === 'm' || e.key === 'M') keyM = false
      }

      // 窗口失焦时清掉，否则「按着 R 切出去再回来」会一直以为在按
      function onModBlur() { keyR = false; keyM = false }

      function tryBeginRotate(e) {
        const vp = win.__voxelPass
        if (!vp) { return false }
        if (typeof vp.pickBuilding !== "function") {
          // 【这句一定要看得见】
          // 引擎没更新到带 pickBuilding 的版本时，这里会静默返回 false，
          // 用户看到的现象就是「转了没反应」—— 和「点空了」分不开。
          toast("引擎未更新：缺少 pickBuilding")
          return false
        }
        let hit = null
        try { hit = vp.pickBuilding(e.clientX, e.clientY) } catch (error) {
          toast("拾取失败: " + (error && error.message ? error.message : error))
          return false
        }
        if (!hit) {
          toast("拾取返回空（可能没打到地面）")
          return false
        }
        if (!hit.building) {
          // 点到了空地。不弹提示 —— 那是正常操作（要盖房子）。
          return false
        }
        rotateTarget = hit.building
        rotateStartX = e.clientX
        rotateBaseRot = hit.rotY || 0
        rotateLastStep = 0
        toast("抓住 " + hit.building + "，左右拖旋转")
        return true
      }

      function updateRotate(e) {
        if (!rotateTarget) return
        const dx = e.clientX - rotateStartX
        const step = Math.round(dx / ROT_DRAG_PX)
        if (step === rotateLastStep) return
        rotateLastStep = step
        // 往右拖 = 顺时针（角度增加），往左拖 = 逆时针
        const next = rotateBaseRot + step * 90
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.setBuildingRot === "function") {
            const r = vp.setBuildingRot(rotateTarget, next)
            if (r && r.ok) {
              if (step !== 0) toast(rotateTarget + " · " + r.rotY + "°")
            } else {
              toast("旋转失败: " + ((r && r.error) || "未知"))
            }
          } else {
            toast("引擎缺少 setBuildingRot")
          }
        } catch (error) {
          toast("旋转抛错: " + (error && error.message ? error.message : error))
        }
      }

      function endRotate() {
        if (!rotateTarget) return false
        rotateTarget = null
        rotateLastStep = 0
        return true
      }

      function onBuildDown(e) {
        if (e.button !== 0) return
        if (!canBuild(e)) return
        // 【先问：这是不是点在建筑上？】
        // 在建筑上 → 接管为「拖拽旋转」，不放方块。
        // 这样「拖楼转圈」和「拖地盖房」共用左键，不会互相干扰。
        // Alt/Shift 框选优先 —— 那是明确的批量操作意图。
        // 【左键只建造】除非按住了 R 或 M。
        // 这是用户明确要求的：左键点到建筑上不应该变成旋转。
        if (!e.altKey && !e.shiftKey) {
          if (keyM) {
            if (tryBeginMove(e)) { e.preventDefault(); return }
            toast('M 模式下要按住一栋建筑')
          } else if (keyR) {
            if (tryBeginRotate(e)) { e.preventDefault(); return }
            toast('R 模式下要按住一栋建筑')
          }
        }
        // Alt + 拖动 = 立方体（有高度）；Shift + 拖动 = 平面（一层）
        // 两个都按住时 Alt 优先 —— 立方体包含平面，不需要再组合。
        if (e.altKey || e.shiftKey) {
          regionStart = { x: e.clientX, y: e.clientY }
          regionMode = e.altKey ? "solid" : "flat"
          showRegionBox(e.clientX, e.clientY, e.clientX, e.clientY)
          e.preventDefault()
          return
        }
        buildDragging = true
        lastPlacedKey = ""
        // 【防误触：拖拽必须真的移动一段距离】
        // 用户反馈「稍微点重一点就连续放两三块」——原因是 pointerdown 立刻放一块，
        // 手指（或鼠标）轻微抖动就触发了 pointermove 又放一块。
        // 现在：按下时只记录起点，真正移动超过阈值（4px）才放第一块；
        // 如果到 pointerup 都没超过阈值，当成「单击」放一块。
        dragStartX = e.clientX
        dragStartY = e.clientY
        dragMoved = false
        // 开始一个撤销步：整个拖动过程算一步
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.undoBegin === "function") vp.undoBegin()
        } catch (error) { /* 忽略 */ }
        e.preventDefault()
      }

      function onBuildMove(e) {
        // 移动进行中：只记状态，不碰方块（松手才落位）
        if (moveTarget) {
          updateMove(e)
          return
        }
        // 旋转进行中：只转建筑，不碰方块
        if (rotateTarget) {
          updateRotate(e)
          return
        }
        // 框选进行中：只画框，不落块
        if (regionStart) {
          showRegionBox(regionStart.x, regionStart.y, e.clientX, e.clientY)
          return
        }
        if (!buildDragging) return
        if (!canBuild(e)) return

        // 先看有没有真的移动过阈值
        const dx = e.clientX - dragStartX
        const dy = e.clientY - dragStartY
        if (!dragMoved) {
          if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
          dragMoved = true
          // 刚越过阈值：先把起点那一格放下去，再接下去连放
          doPlaceAt(dragStartX, dragStartY, hotbarErase ? 0 : safeMat(hotbarMat))
          lastPlacedKey = ""
        }

        // 同一格不重复放（否则拖一下就叠一片）
        try {
          const vp = win.__voxelPass
          if (vp && typeof vp.pick === "function") {
            const g = vp.pick(e.clientX, e.clientY)
            if (!g) return
            const k = g.x + "," + g.z
            if (k === lastPlacedKey) return
            lastPlacedKey = k
          }
        } catch (error) { /* 忽略 */ }
        if (hotbarErase) doRemoveAt(e.clientX, e.clientY)
        else doPlaceAt(e.clientX, e.clientY, safeMat(hotbarMat))
      }

      function onBuildUp(e) {
        // 移动结束：到这里才真正落位
        if (endMove(e)) {
          e.preventDefault()
          return
        }
        // 旋转结束：角度已经在拖动过程中落地了，这里只收拾状态
        if (endRotate()) {
          e.preventDefault()
          return
        }
        // 框选结束：一次填满这片区域
        if (regionStart) {
          const a = regionStart
          const mode = regionMode
          regionStart = null
          regionMode = ""
          hideRegionBox()
          try {
            const vp = win.__voxelPass
            if (!vp) return
            const mat = hotbarErase ? 0 : safeMat(hotbarMat)
            // 整个框选算一个撤销步
            if (typeof vp.undoBegin === "function") vp.undoBegin()

            if (hotbarErase) {
              // 删除：平面模式挖一层，立方体模式也先按平面挖（够用）
              if (typeof vp.clearRect === "function") {
                const r = vp.clearRect(a.x, a.y, e.clientX, e.clientY)
                if (r && r.error === "too_big") toast("区域太大（上限 4096 格）")
                else if (r && r.count) toast("清掉 " + r.count + " 块")
              }
              if (typeof vp.undoEnd === "function") vp.undoEnd()
              refreshVoxelHud()
              return
            }

            if (mode === "solid") {
              // 立方体：从当前施工高度往上立 height 层
              if (typeof vp.fillSolid === "function") {
                const h = Math.max(1, buildY < 0 ? 1 : 4)   // 默认立 4 层
                const r = vp.fillSolid(a.x, a.y, e.clientX, e.clientY, h, mat, "user")
                if (r && r.error === "too_big") toast("区域太大，请缩小范围")
                else if (r && r.count) toast("立柱 " + r.count + " 块")
                else if (!r) toast("框到了画面外")
              }
              if (typeof vp.undoEnd === "function") vp.undoEnd()
              refreshVoxelHud()
              return
            }

            // 平面
            if (typeof vp.fillRect === "function") {
              const r = vp.fillRect(a.x, a.y, e.clientX, e.clientY, mat, "user")
              if (r && r.error === "too_big") toast("区域太大（上限 4096 格），请缩小范围")
              else if (r && r.count) toast("填充 " + r.count + " 块")
              else if (!r) toast("框到了画面外，没落在底板上")
            }
            if (typeof vp.undoEnd === "function") vp.undoEnd()
            refreshVoxelHud()
          } catch (error) { console.warn("[Open Sea Shelter] region fill failed", error) }
          return
        }

        // 普通按下：如果到最后都没移动过阈值，当成单击，放一块
        if (buildDragging) {
          if (!dragMoved) {
            doPlaceAt(e.clientX, e.clientY, hotbarErase ? 0 : safeMat(hotbarMat))
          }
          // 提交这一整次拖动为一个撤销步
          try {
            const vp = win.__voxelPass
            if (vp && typeof vp.undoEnd === "function") vp.undoEnd()
          } catch (error) { /* 忽略 */ }
          refreshVoxelHud()
        }
        buildDragging = false
        dragMoved = false
        lastPlacedKey = ""
      }

      // ---- 右键：撤销上一步 ----
      // 【不再只是「挖掉点中的那一块」】
      // 用户说得很准：鼠标太灵敏，稍微拖一下就连着放好几块，
      // 而之前只能一块块挖掉 —— 放着容易、拆着费劲。
      // 现在右键 = 撤销上一步操作（一次拖动 / 一次框选 / 一次点击，都只算一步）。
      // 想挖单块仍然可以用物品栏的「挖」按钮，或者按住右键点具体位置。
      function onBuildContextMenu(e) {
        if (!canBuild(e)) return
        e.preventDefault()
        doUndo()
      }

      // 撤销一步 + 提示
      function doUndo() {
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.undo !== "function") return
          const r = vp.undo()
          refreshVoxelHud()
          if (!r) {
            toast("没有可撤销的操作了")
            return
          }
          toast("撤销了 " + r.count + " 块" + (r.remaining ? "" : "（已到最前）"))
        } catch (error) { console.warn("[Open Sea Shelter] undo failed", error) }
      }

      // Ctrl+Z 也撤销（常规习惯）
      function onUndoKey(e) {
        if (!immersive) return
        try { if (readSettings().voxelVisible !== true) return } catch (error) { return }
        if (e.target && e.target.closest && e.target.closest("input, textarea")) return
        if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
          e.preventDefault()
          doUndo()
        }
      }
      doc.addEventListener("keydown", onUndoKey)

      // ---- 方块世界的快捷键 ----
      // 单键、不需要鼠标配合，打字时自动让位（target 是输入框就跳过）。
      // 全部在「沉浸模式 + 方块大陆可见」时才生效，不影响在别处打字。
      const onVoxelHotkey = (e) => {
        if (!immersive) return
        try { if (readSettings().voxelVisible !== true) return } catch (error) { return }
        if (e.target && e.target.closest && e.target.closest("input, textarea, [contenteditable='true']")) return
        if (e.ctrlKey || e.metaKey || e.altKey) return
        const vp = win.__voxelPass
        if (!vp) return
        const k = e.key

        // G 显示/隐藏地基，B 显示/隐藏建筑
        if (k === "g" || k === "G") {
          e.preventDefault()
          const parts = vp.getParts ? vp.getParts() : null
          if (!parts) return
          vp.setPart("plate", !parts.showPlate)
          paintVoxelToggles()
          return
        }
        if (k === "b" || k === "B") {
          e.preventDefault()
          const parts = vp.getParts ? vp.getParts() : null
          if (!parts) return
          vp.setPart("build", !parts.showBuild)
          paintVoxelToggles()
          return
        }
        // F 进入/退出建造模式
        if (k === "f" || k === "F") {
          e.preventDefault()
          const next = !readSettings().voxelBuildMode
          commit({ voxelBuildMode: next })
          paintVoxelToggles()
          return
        }
        // 数字 1-6 选材质（前六个常用色）
        if (k >= "1" && k <= "6") {
          e.preventDefault()
          commit({ voxelMat: Number(k) - 1 })
          return
        }
        // [ ] 切换建造层
        if (k === "[") {
          e.preventDefault()
          setBuildY(buildY <= 0 ? -1 : buildY - 1)
          return
        }
        if (k === "]") {
          e.preventDefault()
          setBuildY(buildY < 0 ? 0 : buildY + 1)
          return
        }
      }
      doc.addEventListener("keydown", onVoxelHotkey)

      doc.addEventListener("keydown", onModKeyDown)
doc.addEventListener("keyup", onModKeyUp)
win.addEventListener("blur", onModBlur)
doc.addEventListener("pointerdown", onBuildDown)
      doc.addEventListener("pointermove", onBuildMove)
      doc.addEventListener("pointerup", onBuildUp)
      doc.addEventListener("pointercancel", onBuildUp)
      doc.addEventListener("contextmenu", onBuildContextMenu)

      // ---- 施工高度：PageUp / PageDown ----
      // 为什么不用滚轮：滚轮已经是相机推拉，抢了会毁掉观察手感。
      // 为什么不用上下箭头：那是移动鱼的键。
      // PageUp 抬一层、PageDown 降一层，降到 -1 以下就是「自动」。
      const onBuildYKey = (e) => {
        if (!immersive) return
        try { if (readSettings().voxelVisible !== true) return } catch (error) { return }
        if (e.target && e.target.closest && e.target.closest("input, textarea")) return
        if (e.key === "PageUp") {
          e.preventDefault()
          setBuildY(buildY < 0 ? 0 : buildY + 1)
        } else if (e.key === "PageDown") {
          e.preventDefault()
          // 从 0 再往下就是自动
          setBuildY(buildY <= 0 ? -1 : buildY - 1)
        }
      }
      doc.addEventListener("keydown", onBuildYKey)

      // ============================================================
      //  AI 建造台（世界里的输入框）
      // ============================================================
      // 和底部物品栏并列的第二种建造方式：
      //   物品栏 = 人一块一块手搭
      //   这里   = AI 吐一句话，解析器展开，方块一帧帧长出来
      //
      // 为什么放在世界里而不是面板里：
      //   发指令的时候得能看见世界。面板一开就挡住画面，
      //   而且执行过程中进度条要一直看得见。
      //
      // 这是补丁 9 说的「只给一个文本输入框，其余交给解析器」。

      // ============================================================
      //  世界里的按钮条（不再是「面板」）
      // ============================================================
      // 用户说得对：不需要一个带边框的面板把按钮包起来，
      // 就是几个独立按钮贴在左下角。
      //
      // 三个按钮：
      //   [创世]     肥鱼创世 —— 开一个创世对话
      //   [看世界]   进出沉浸模式
      //   [?]        说明书 —— 弹出全部操作说明
      //
      // 【左键还给「建造」】
      // 之前左键点到建筑上会直接变成旋转，把用户点方块建造的动作抢走了。
      // 现在旋转和移动都要先按一个键（或点一个按钮）才生效，
      // 平时左键就是点方块。
      let aiPanel = null
      let aiProgEl = null
      let aiLogEl = null
      let aiProgTimer = 0

      // ---- 方块世界的两个显示开关 ----
      // 「展示大陆」「展示建筑」这两个按钮在主面板那排（图片/攻略右边）。
      // 提成模块级是因为「建造模式」模块按钮也要能把它们点亮，
      // 而那个按钮在另一个函数作用域里。
      let voxelPlateBtn = null
      let voxelBuildBtn = null
      // 右上角那排（说明书 / 攻略）。和左下动作排同生共死。
      let voxelTopRight = null

      // 按下态：只切 aria-pressed，具体长什么样全交给 .oss-hud-btn 的 CSS。
      // 之前这里直接写 style.borderColor / style.background，
      // 内联样式优先级高于 class，会把统一的黄框盖掉。
      function paintVoxelToggle(btn, on) {
        if (!btn) return
        btn.setAttribute("aria-pressed", on ? "true" : "false")
      }

      // 两个开关一起点亮（建造模式进来时用：至少要让用户看到东西）
      function paintVoxelToggles(plateOn, buildOn) {
        paintVoxelToggle(voxelPlateBtn, plateOn)
        paintVoxelToggle(voxelBuildBtn, buildOn)
      }

      function buildAiPanel() {
        // 外层只是一个透明的定位容器，没有任何视觉（无边框无背景）
        const wrap = doc.createElement("div")
        wrap.id = IDS.pane + "-ai"
        wrap.style.cssText = [
          "position:fixed", "left:14px", "bottom:14px", "z-index:2147480098",
          "display:none", "flex-direction:column", "gap:6px", "align-items:flex-start",
          "pointer-events:none",
        ].join(";")

        // 一行按钮
        const row = doc.createElement("div")
        row.style.cssText = "display:flex;gap:6px;align-items:center;pointer-events:auto"

        const mkBtn = (label, tip, primary) => {
          const b = doc.createElement("button")
          b.type = "button"
          b.textContent = label
          b.title = tip
          // 统一黄框；primary 用 .oss-primary 变成实心金
          b.className = primary ? "oss-hud-btn oss-primary" : "oss-hud-btn"
          return b
        }

        // 创世：和「开始建造」同款 —— 透明黄框 + 金色流光文字
        const create = mkBtn("创世", "开一个创世对话，让 AI 接管这个世界", false)
        create.classList.add("oss-ai-create")
        // 流光是裁在文字上的，要包一层 span
        create.textContent = ""
        const createSpan = doc.createElement("span")
        createSpan.className = "oss-gold-shine"
        createSpan.textContent = "创世"
        create.appendChild(createSpan)
        create.addEventListener("click", onCreate)

        const talk = mkBtn("开始建造", "进出沉浸模式", false)
        talk.classList.add("oss-ai-talk")
        // 流光要挂在 <span> 上：background-clip:text 是裁在文字元素上的，
        // 直接裁在 button 上会把按钮的边框和背景一起吃掉。
        // 和「回到界面」那个按钮用的是同一个 .oss-gold-shine class。
        talk.textContent = ""
        const talkSpan = doc.createElement("span")
        talkSpan.className = "oss-gold-shine"
        talkSpan.textContent = immersive ? "回到对话" : "开始建造"
        talk.appendChild(talkSpan)
        talk.addEventListener("click", goTalk)
        // 文案随状态变时也要改 span 里的字，不是 button 自己的 textContent
        talk._setLabel = (t) => { talkSpan.textContent = t }

        // 说明书 / 攻略：挪到右上角独立一排。
        // 这两个是「查东西」，不是「操作」——和左下那排动作按钮性质不同。
        // 用得少，所以允许仓库面板（top:96px）展开时压住它们：
        // 这里 z-index 比仓库低一级，仓库一开就自然盖住，符合预期。
        const topRight = doc.createElement("div")
        topRight.id = IDS.pane + "-topright"
        topRight.style.cssText = [
          "position:fixed", "right:14px", "top:14px", "z-index:2147480097",
          "display:flex", "gap:6px", "align-items:center", "pointer-events:auto",
        ].join(";")

        const help = mkBtn("说明书", "操作说明与快捷键", false)
        help.addEventListener("click", showHelp)

        // 图片通道：把照片变成方块像素画
        const imgBtn = mkBtn("图片", "把图片变成方块", false)
        imgBtn.addEventListener("click", buildImagePanel)

        // 攻略：收集到的建造方法、踩过的坑，都往这里放。
        // 存在 localStorage 里（和图纸一样），程序退出不会丢。
        const guideBtn = mkBtn("攻略", "建造攻略与经验，长期保存", false)
        guideBtn.addEventListener("click", showGuideBook)

        topRight.append(help, guideBtn)
        doc.body.appendChild(topRight)
        // 和左下那排同生共死：updateAiPanel 里一起切显隐，
        // 否则退出方块世界后这两个按钮还挂在右上角。
        voxelTopRight = topRight

        // 展示大陆 / 展示建筑：两个开关，按下时用 aria-pressed 高亮。
        // 只跟方块世界有关，所以放在建造这条线上，不进天气设置面板。
        const plateBtn = mkBtn("展示大陆", "显示/隐藏方块大陆的地基（关掉后建筑悬在海面上）", false)
        plateBtn.classList.add("oss-voxel-plate-btn")
        const buildBtn = mkBtn("展示建筑", "显示/隐藏世界里已经建好的方块", false)
        buildBtn.classList.add("oss-voxel-build-btn")
        // 交给模块级保存，建造模式按钮要能把它们一起点亮
        voxelPlateBtn = plateBtn
        voxelBuildBtn = buildBtn

        try {
          const cur = readSettings()
          paintVoxelToggle(plateBtn, cur.voxelPlate !== false)
          paintVoxelToggle(buildBtn, cur.voxelBuild !== false)
        } catch (error) { /* 设置读不到就按默认开处理 */ }

        const togglePart = (btn, key, part) => {
          const next = btn.getAttribute("aria-pressed") !== "true"
          paintVoxelToggle(btn, next)
          try { commit({ [key]: next }) } catch (error) { /* 存不下也先让当前生效 */ }
          if (typeof win.__ossVoxelPart === "function") {
            try { win.__ossVoxelPart(part, next) } catch (error) { /* 主循环下一拍补推 */ }
          }
        }
        plateBtn.addEventListener("click", () => togglePart(plateBtn, "voxelPlate", "plate"))
        buildBtn.addEventListener("click", () => togglePart(buildBtn, "voxelBuild", "build"))

        // 左下这排只放「动作」：创世、看世界、图片，加两个显示开关。
        // 说明书和攻略已经移到右上角（见上面 topRight），不在这里。
        row.append(create, talk, imgBtn, plateBtn, buildBtn)

        // 进度 + 日志：只在有东西可显示时才有高度
        const prog = doc.createElement("div")
        prog.style.cssText = [
          "display:none", "pointer-events:none",
          "font:inherit", "font-size:11px", "color:#fff",
          "padding:2px 8px", "border-radius:999px",
          "background:rgba(20,24,32,.5)",
        ].join(";")

        const log = doc.createElement("div")
        log.style.cssText = [
          "display:none", "pointer-events:none", "max-width:300px",
          "font:inherit", "font-size:10.5px", "line-height:1.5",
          "color:#fff", "padding:4px 8px", "border-radius:8px",
          "background:rgba(20,24,32,.5)", "white-space:pre-wrap",
          "font-family:ui-monospace,Consolas,monospace",
        ].join(";")

        wrap.append(row, prog, log)
        doc.body.appendChild(wrap)

        aiPanel = wrap
        aiProgEl = prog
        aiLogEl = log
        syncTalkButton()
      }


      // ============================================================
      //  图片通道：左进右出
      // ============================================================
      //
      // 左：用户把图片拖进来（或点击选择）
      // 右：显示转换后的 24 色方块预览
      //
      // 右出口给三个动作：
      //   复制  —— 把预览图放进剪贴板，用户 Ctrl+V 贴进对话框，AI 就看到
      //   下载  —— 存成 PNG 文件
      //   建到世界 —— 直接调 voxel_image，不需要 AI 参与
      //
      // 【为什么复制最重要】
      // 这是唯一一条「用户点一下、AI 就能看到」的路。
      // 上传和下载都要离开页面，只有剪贴板粘贴是原地完成的。

      const IMG_PALETTE = [
        [0xe6, 0x2e, 0x33], [0xf2, 0xc7, 0x1a], [0x29, 0x8c, 0xf2], [0xf0, 0xf0, 0xea],
        [0xf2, 0x7a, 0x1a], [0x33, 0xb8, 0x57], [0xf7, 0x9e, 0x9e], [0xfa, 0xe6, 0x8c],
        [0x99, 0xc7, 0xfa], [0xa6, 0xe6, 0xad], [0x9e, 0x1a, 0x1f], [0xad, 0x85, 0x0a],
        [0x0d, 0x29, 0x6b], [0x0f, 0x52, 0x24], [0xd1, 0xae, 0x80], [0x73, 0x4d, 0x29],
        [0x1f, 0x7a, 0x6b], [0x61, 0x61, 0x66], [0x1a, 0x1a, 0x1f], [0xd9, 0x8c, 0xcc],
        [0x26, 0xa6, 0xad], [0x73, 0x47, 0xa6], [0x85, 0x8c, 0x38], [0xe0, 0xb8, 0x9e],
        // 24~31 中间调：填 24 色缺的色阶（黄绿之间、蓝青之间、橙红之间）
        [0x2d, 0x9e, 0x8f], [0x1f, 0x6f, 0x8b], [0xc7, 0x3e, 0x2e], [0xc9, 0x4f, 0x7c],
        [0x6b, 0xa3, 0x3c], [0x7a, 0x2e, 0x3a], [0x6b, 0x7a, 0x8f], [0xe8, 0xdc, 0xc0],
        // 32~37 质感材质：和引擎 MATERIALS 同序
        [0xdc, 0xe8, 0xf0], [0xcc, 0xdd, 0xff], [0xd4, 0xaf, 0x37], [0xc8, 0xcc, 0xd0],
        [0xb8, 0x73, 0x33], [0x2a, 0x2a, 0x30],
      ]


      // 最近邻：把一个 RGB 映射到 24 色里的某一个。
      //
      // 【这是纯欧氏距离，没有任何额外规则】
      // 我在这里加过"饱和度惩罚"，想压住偏白的倾向。结果是：
      // 它确实减少了发白，但也把颜色往我设计的偏向里推 ——
      // 用户的原话是「为什么不能按图是什么颜色就打什么，还要你设计」。
      // 他说得对。调色板已经是固定约束了，匹配这一步应该老老实实
      // 取最近的那一个，不和数学讨价还价。
      //
      // 偏白的真正来源是【缩放平均】（已经把采样改成区域主色解决了），
      // 不是匹配算法。在这里动规则是治错了地方。
      function imgNearest(r, g, b) {
        let best = 0
        let bd = Infinity
        for (let i = 0; i < IMG_PALETTE.length; i++) {
          const p2 = IMG_PALETTE[i]
          const d = (r - p2[0]) ** 2 + (g - p2[1]) ** 2 + (b - p2[2]) ** 2
          if (d < bd) { bd = d; best = i }
        }
        return best
      }

      // 这个颜色该发光多亮（0..7）。
      //
      // 取「亮度」和「饱和度 × 峰值」中较大的那个作为得分：
      //   亮度   —— 白、黄这种本身亮的东西
      //   饱和度 —— 红、紫、青这种纯色（亮度公式对红蓝天然偏低，
      //             只看亮度会把霓虹红判成完全不发光）
      // 深色的两项都低，自然不发光。
      //
      // 得分 0.30 以下不发光，0.85 以上满档，中间线性。
      // 门槛 0.30 是"照片打印整体亮不亮"的总闸，觉得整体太亮就往上提。
      //
      // 【浅色封顶 4 档】
      // 红黄蓝绿这类纯色有一个通道很低（R=46、G=51…），加亮到 8 档也是
      // 那个低通道压着，不会变白。但浅色系三个通道都很高（浅黄最低 140），
      // 加一点就三个一起冲顶 —— 变成纯白，颜色就没了。
      // 判据用「三通道最低值」：越低说明余量越大，越扛得住加亮。
      //   最低值 > 150 → 封顶 4 档（浅黄 140、浅蓝 153、浅灰 184、暖白 192…）
      //   其余照常，最高 7 档
      function imgGlow(r, g, b) {
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
        const mx = Math.max(r, g, b) / 255
        const mn = Math.min(r, g, b) / 255
        const sat = mx <= 0 ? 0 : (mx - mn) / mx
        // 饱和度乘以峰值：纯黑饱和度为 0；深棕饱和度可能高但很暗，都不该发光。
        const neon = sat * mx
        const score = Math.max(lum, neon)
        if (score <= 0.30) return 0
        const t = Math.min(1, (score - 0.30) / (0.85 - 0.30))
        const raw = Math.round(t * 7)
        // 三通道最低值 > 150 就是浅色系，封顶 4 档
        const floor = Math.min(r, g, b)
        return floor > 150 ? Math.min(raw, 4) : raw
      }

      // ---- 面板 ----
      // ============================================================
      //  图片通道：三个框 + 两条出口
      // ============================================================
      //
      //   左框  原图（拖进来）
      //   中框  背景层（自动抠出，完整的矩形）
      //   右框  抠图层（自动抠出，只有人物形状）
      //
      //   下面两条出口：
      //     打印抠图层      → 按层数往上叠，配合内缩做出体积
      //
      // 【抠图为什么不用 AI】
      // 原则零。从四条边检测背景色、洪水填充、连通区域才算背景 —— 纯数组操作。
      // 零 token，且不会算错。

      let imgSrc = null
      let imgMask = null      // Uint8Array，1 = 背景
      let imgBgCanvas = null  // 背景层 canvas
      let imgFgCanvas = null  // 抠图层 canvas（带 alpha）
      let imgW = 0
      let imgH = 0

      // 从四条边找背景色（取前两名）
      function detectBgColors(imgData, w, h) {
        const counts = new Map()
        const add = (x, y) => {
          const i = (y * w + x) * 4
          const key = (imgData[i] << 16) | (imgData[i + 1] << 8) | imgData[i + 2]
          counts.set(key, (counts.get(key) || 0) + 1)
        }
        for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1) }
        for (let y = 0; y < h; y++) { add(0, y); add(w - 1, y) }
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([k]) => [(k >> 16) & 255, (k >> 8) & 255, k & 255])
      }

      // 算出背景蒙版。
      //
      // 做两遍：
      //   1. 全图扫描，标出颜色像背景的格子
      //   2. 对这些格子做 8 邻域连通域，只有成片的才算背景
      //
      // 扫全图而不是从四条边洪水填充：被前景包住的区域（字母 O 的圆孔、
      // P 的内腔）从边缘永远走不到，但它们本身就是背景色，应当算背景。
      // 保留连通域则是因为全图颜色匹配会把前景内部颜色相近的像素也挖掉，
      // 成片才算能挡掉孤立噪点。
      //
      // 8 邻域：四邻域下斜向的抗锯齿边缘会把背景和内部隔开。
      //
      // 像素格式是 RGBA（每像素 4 字节），voxel/image.js 是 RGB，判据要一致，
      // 改一边得照着改另一边。
      function buildMask(imgData, w, h, bgColors, tol) {
        const mask = new Uint8Array(w * h)
        if (!bgColors.length) return mask
        const matches = (p) => {
          const i = p * 4
          const r = imgData[i], g = imgData[i + 1], b = imgData[i + 2]
          for (const c of bgColors) {
            if (Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) <= tol) return true
          }
          return false
        }

        // 第一遍：全图扫一遍，标出所有「颜色像背景」的格子
        const like = new Uint8Array(w * h)
        for (let p = 0; p < w * h; p++) {
          if (matches(p)) like[p] = 1
        }

        // 第二遍：对 like 做 8 邻域连通域，成片的才计为背景
        const seen = new Uint8Array(w * h)
        const queue = new Int32Array(w * h)
        const cells = []
        const MIN_COMPONENT = 2

        for (let s = 0; s < w * h; s++) {
          if (!like[s] || seen[s]) continue
          let head = 0
          let tail = 0
          cells.length = 0
          seen[s] = 1
          queue[tail++] = s
          cells.push(s)

          while (head < tail) {
            const p = queue[head++]
            const x = p % w
            const y = (p - x) / w
            const hasL = x > 0
            const hasR = x < w - 1
            const visit = (n) => {
              if (seen[n] || !like[n]) return
              seen[n] = 1
              queue[tail++] = n
              cells.push(n)
            }
            if (hasL) visit(p - 1)
            if (hasR) visit(p + 1)
            if (y > 0) {
              visit(p - w)
              if (hasL) visit(p - w - 1)
              if (hasR) visit(p - w + 1)
            }
            if (y < h - 1) {
              visit(p + w)
              if (hasL) visit(p + w - 1)
              if (hasR) visit(p + w + 1)
            }
          }

          if (cells.length >= MIN_COMPONENT) {
            for (let k = 0; k < cells.length; k++) mask[cells[k]] = 1
          }
        }

        return mask
      }

      // 把原图拆成两张 canvas
      function splitToTwoCanvases(src, mask, w, h) {
        const srcCv = doc.createElement("canvas")
        srcCv.width = w
        srcCv.height = h
        const sg = srcCv.getContext("2d")
        sg.drawImage(src, 0, 0, w, h)
        const srcData = sg.getImageData(0, 0, w, h).data

        const bgCv = doc.createElement("canvas")
        bgCv.width = w
        bgCv.height = h
        const bgG = bgCv.getContext("2d")
        const bgImg = bgG.createImageData(w, h)

        const fgCv = doc.createElement("canvas")
        fgCv.width = w
        fgCv.height = h
        const fgG = fgCv.getContext("2d")
        const fgImg = fgG.createImageData(w, h)

        // 背景层 = 完整原图，不做任何挖空。
        // 人物层 = 只有人物，其余透明。两层含义不同，别混用。
        // 两层叠起来，从正面看是完整的画，但人物浮在前面有厚度。
        for (let p = 0; p < w * h; p++) {
          const i = p * 4
          // 背景层：只保留背景，人物位置透明。
          // 这样单独打背景层时，人形位置是空的，不会盖住前面的人物层。
          if (mask[p]) {
            bgImg.data[i] = srcData[i]
            bgImg.data[i + 1] = srcData[i + 1]
            bgImg.data[i + 2] = srcData[i + 2]
            bgImg.data[i + 3] = 255
          }

          // 人物层：只有非背景的部分
          if (!mask[p]) {
            fgImg.data[i] = srcData[i]
            fgImg.data[i + 1] = srcData[i + 1]
            fgImg.data[i + 2] = srcData[i + 2]
            fgImg.data[i + 3] = 255
          }
        }
        bgG.putImageData(bgImg, 0, 0)
        fgG.putImageData(fgImg, 0, 0)
        return { bgCv, fgCv }
      }

      // 把 canvas 采样成网格（透明处返回 -1）
      // wantGlow = true 时，函数会把每个格子的发光档也填进 outGlow（同一格的二维数组）。
      // 不传就完全和以前一样，返回值仍然是纯 grid —— 老调用点一行都不用改。
      //
      // 透明格（useAlpha 且 alpha<128）发光档记 0：空格子不该发光。
      function canvasToGrid(canvas, cols, rows, useAlpha, outGlow) {
        const cv = doc.createElement("canvas")
        // 采样：区域主色，不是单点取色。
        // 每格把覆盖到的原图像素全部读出来，各自映射到调色板，
        // 取出现次数最多的那个。单点取样时，细描边会被抽签漏掉，
        // 线条一段一段断；按区域投票则只要描边占这一格一定比例就能保住。
        // 开销是遍历原图分辨率一遍，打印是低频操作，可以接受。
        const srcW = Math.max(1, canvas.width)
        const srcH = Math.max(1, canvas.height)
        const srcCv = doc.createElement("canvas")
        srcCv.width = srcW
        srcCv.height = srcH
        const sg = srcCv.getContext("2d")
        sg.drawImage(canvas, 0, 0)
        const src = sg.getImageData(0, 0, srcW, srcH).data

        const grid = []
        for (let y = 0; y < rows; y++) {
          const row = []
          const glowRow = outGlow ? [] : null
          // 这一格覆盖的源像素范围
          const sy0 = Math.floor(y * srcH / rows)
          const sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * srcH / rows))
          for (let x = 0; x < cols; x++) {
            const sx0 = Math.floor(x * srcW / cols)
            const sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * srcW / cols))

            // 纯众数投票：一格里哪个颜色像素最多就选哪个，不加权重。
            // 任何加权都是在替图做判断。线条断裂和偏白靠提高分辨率解决，
            // 那是物理约束，算法变不出来。
            const score = new Map()
            let total = 0
            let transparent = 0
            for (let yy = sy0; yy < sy1; yy++) {
              for (let xx = sx0; xx < sx1; xx++) {
                const i = (yy * srcW + xx) * 4
                total++
                if (useAlpha && src[i + 3] < 128) { transparent++; continue }
                const idx = imgNearest(src[i], src[i + 1], src[i + 2])
                score.set(idx, (score.get(idx) || 0) + 1)
              }
            }

            // 过半数透明 → 这格算空
            if (useAlpha && transparent * 2 > total) {
              row.push(-1)
              if (glowRow) glowRow.push(0)
              continue
            }

            // 票数最高的颜色赢
            let bestIdx = 0
            let bestN = -1
            for (const [idx, n] of score) {
              if (n > bestN) { bestN = n; bestIdx = idx }
            }
            // 一点没有前景像素（这格全透明但没过半）时退回 0
            if (!score.size) bestIdx = 0
            row.push(bestIdx)
            // 发光档跟着选中的颜色走：这块砖是粉，就按粉算它该多亮。
            // 不能取"这格最亮的像素" —— 那会让暗色砖带上亮色的高发光档。
            if (glowRow) {
              const pc = IMG_PALETTE[bestIdx]
              glowRow.push(imgGlow(pc[0], pc[1], pc[2]))
            }
          }
          grid.push(row)
          if (outGlow) outGlow.push(glowRow)
        }
        return grid
      }

      // ---- 面板 ----
      function buildImagePanel() {
        const old = doc.getElementById(IDS.pane + "-img")
        if (old) old.remove()

        const box = doc.createElement("div")
        box.id = IDS.pane + "-img"
        box.style.cssText = [
          "position:fixed", "left:50%", "top:50%", "transform:translate(-50%,-50%)",
          "z-index:2147480101", "padding:20px 22px", "border-radius:20px",
          // 全透明：只压一层极淡底色，不加 backdrop-filter。
          // 一旦加模糊，底色调得再淡，背后也是糊的，看不穿 3D 场景。
          "background:rgba(24,28,38,.10)", "color:#fff", "width:min(1080px,96vw)",
          "border:1px solid rgba(255,255,255,.18)",
          "pointer-events:auto",
          "font:12px/1.6 system-ui,-apple-system,sans-serif",
          // 阴影必须有：没有它，透明面板和背后画面糊在一起分不清边界
          "box-shadow:0 24px 64px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.12)",
        ].join(";")

        const title = doc.createElement("div")
        title.textContent = "图片 → 方块"
        title.style.cssText = [
          "font-weight:600", "font-size:15px", "letter-spacing:.2px",
          "padding-bottom:12px", "margin-bottom:14px",
          "border-bottom:1px solid rgba(255,255,255,.08)",
        ].join(";")

        const guide = doc.createElement("div")
        guide.style.cssText = [
          "font-size:11.5px", "opacity:.75", "margin-bottom:14px",
          "padding:12px 14px", "border-radius:12px",
          "background:rgba(255,255,255,.04)",
          "border:1px solid rgba(255,255,255,.06)",
          "line-height:1.8",
        ].join(";")

        const gline = (n, text, extra) => {
          const row2 = doc.createElement("div")
          row2.style.cssText = "display:flex;gap:8px;align-items:flex-start"
          const num = doc.createElement("span")
          num.textContent = n
          num.style.cssText = "color:#d9a93c;font-weight:700;flex:none"
          const body2 = doc.createElement("span")
          body2.textContent = text
          row2.append(num, body2)
          if (extra) {
            const sub = doc.createElement("span")
            sub.textContent = extra
            sub.style.cssText = "display:block;opacity:.6;margin-top:1px"
            body2.appendChild(sub)
          }
          return row2
        }

        guide.append(
          gline("1.", "把图片拖进最左边的框",
            "或点它选文件。支持 PNG 和 JPEG。"),
          gline("2.", "中间三个框会自动填好",
            "原图 = 一整张；背景层 = 抠掉人物；抠图层 = 只有人物，棋盘格处是空的。"),
          gline("3.", "拖「占地」定大小，「抠图容差」调抠得干不干净",
            "世界 420×420 米，被前景包住的内腔会自动一起抠掉。"),
          gline("4.", "点下面的按钮直接建，不经过 AI",
            "「建平面」= 整张原图一面墙；「打印抠图层」= 只叠抠出来的人物。"),
          gline("5.", "打印按钮右边的数字是层数，点一次按那个层数往上叠",
            "只打抠图层那一面，透明处留空。每点一次 Z 往后挪一格，叠成真正的厚度。"),
        )

        // ---- 三框 ----
        const row = doc.createElement("div")
        row.style.cssText = "display:flex;gap:12px;align-items:stretch"

        const mkPane = (label) => {
          const wrap = doc.createElement("div")
          wrap.style.cssText = "flex:1;display:flex;flex-direction:column;gap:6px;min-width:0"
          const cap = doc.createElement("div")
          cap.textContent = label
          // 标题改黄，和这一批按钮同一个金色系
          cap.style.cssText = [
            "font-size:10.5px", "color:#e8b64a", "text-align:center",
            "letter-spacing:.4px", "font-weight:600",
          ].join(";")
          const pane = doc.createElement("div")
          pane.style.cssText = [
            "height:220px", "border-radius:12px",
            "border:1px solid rgba(255,255,255,.10)",
            "background:rgba(255,255,255,.03)", "display:flex",
            "align-items:center", "justify-content:center", "overflow:hidden",
            "position:relative",
            "box-shadow:inset 0 1px 3px rgba(0,0,0,.2)",
          ].join(";")
          wrap.append(cap, pane)
          return { wrap, pane }
        }

        // 四个框：原图 → 平面预览 → 背景层 → 抠图层
        //
        // 「平面预览」是转换后的结果（24 色量化），和「原图」不同 ——
        // 原图是照片色，预览是方块色。用户看到的就是建出来会是什么样。
        const leftBox = mkPane("原图")
        const flatBox = mkPane("平面预览")
        const midBox = mkPane("背景层")
        const rightBox = mkPane("抠图层")

        leftBox.pane.style.border = "2px dashed #ffffff44"
        leftBox.pane.style.cursor = "pointer"
        const leftTip = doc.createElement("div")
        leftTip.textContent = "拖图片进来 / 点击选择"
        leftTip.style.cssText = "opacity:.45;font-size:11px;text-align:center;padding:16px"
        leftBox.pane.appendChild(leftTip)

        const flatTip = doc.createElement("div")
        flatTip.textContent = "转换结果"
        flatTip.style.cssText = "opacity:.3;font-size:11px"
        flatBox.pane.appendChild(flatTip)

        const midTip = doc.createElement("div")
        midTip.textContent = "自动抠出"
        midTip.style.cssText = "opacity:.3;font-size:11px"
        midBox.pane.appendChild(midTip)

        const rightTip = doc.createElement("div")
        rightTip.textContent = "自动抠出"
        rightTip.style.cssText = "opacity:.3;font-size:11px"
        rightBox.pane.appendChild(rightTip)

        // 抠图层用棋盘格背景表示透明
        rightBox.pane.style.backgroundImage =
          "linear-gradient(45deg,#ffffff11 25%,transparent 25%,transparent 75%,#ffffff11 75%)," +
          "linear-gradient(45deg,#ffffff11 25%,transparent 25%,transparent 75%,#ffffff11 75%)"
        rightBox.pane.style.backgroundSize = "12px 12px"
        rightBox.pane.style.backgroundPosition = "0 0,6px 6px"

        row.append(leftBox.wrap, flatBox.wrap, midBox.wrap, rightBox.wrap)
        box.append(title, guide, row)

        // ---- 参数 ----
        const ctrl = doc.createElement("div")
        ctrl.style.cssText = "display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap"

        const densLabel = doc.createElement("span")
        densLabel.textContent = "占地"
        densLabel.style.cssText = "opacity:.6;flex:none"

        const dens = doc.createElement("input")
        dens.type = "range"
        dens.min = "4"
        // 上限从 64 提到 128。
        // 64 米本来就顶到 code 里的 128 格上限了，滑块只剩最右边一小段可用，
        // 鼠标根本拖不准 —— 用户反馈"拖不了那么大"就是这个原因。
        // 现在 60 米只占滑块的 45%，好拖；真想要极限也能拖到 128 米。
        dens.max = "128"
        // 默认占地从 20 米改成 60 米。
        // 20 米 = 40 格宽，一张五个字母的图每个字母只有 8 格 ——
        // 物理上画不出霓虹描边，怎么调采样算法都是徒劳的。
        // 60 米 = 120 格宽，每个字母 24 格，才够还原细节。
        // 代价是方块数 ×9（面积），但 MAX_VOXELS 上限 50 万，放得下。
        dens.value = "60"
        // 滑块加宽，240px 太短，一格对应的像素太少，拖不准
        dens.style.cssText = "flex:1;min-width:160px;max-width:340px"

        const densVal = doc.createElement("span")
        densVal.style.cssText = "opacity:.6;min-width:96px;text-align:right"

        const tolLabel = doc.createElement("span")
        tolLabel.textContent = "抠图容差"
        tolLabel.style.cssText = "opacity:.6;flex:none;margin-left:8px"

        const tol = doc.createElement("input")
        tol.type = "range"
        tol.min = "10"
        // 上限 200：深色内腔（如深蓝到黑的曼哈顿距离 161）需要拉到这里才能抠掉。
        // 默认值仍是 40 —— 拉到 200 会把近乎全图判成背景，不该是默认。
        tol.max = "200"
        tol.value = "40"
        tol.style.cssText = "width:100px"

        const tolVal = doc.createElement("span")
        tolVal.textContent = "40"
        tolVal.style.cssText = "opacity:.5;min-width:28px"

        // 每层内缩：控制「打印抠图层一次」叠上去时，第 N 层相对第 1 层缩小多少。
        // 0 = 每层同尺寸（叠成等宽的柱子）
        // >0 = 逐层收窄，叠出斜面 / 收口 / 穹顶
        // 单位是「占原宽度的百分比」，按层号线性收缩。
        const insetLabel = doc.createElement("span")
        insetLabel.textContent = "每层内缩"
        insetLabel.style.cssText = "opacity:.6;flex:none;margin-left:8px"

        const inset = doc.createElement("input")
        inset.type = "range"
        inset.min = "0"
        inset.max = "40"
        inset.step = "1"
        inset.value = "0"
        inset.style.cssText = "width:90px"
        inset.title = "每叠一层，宽度收缩多少百分比。0 = 每层一样宽；10 = 每层窄 10%"

        const insetVal = doc.createElement("span")
        insetVal.textContent = "0%"
        insetVal.style.cssText = "opacity:.5;min-width:34px"
        inset.addEventListener("input", () => {
          insetVal.textContent = inset.value + "%"
        })

        ctrl.append(densLabel, dens, densVal, tolLabel, tol, tolVal, insetLabel, inset, insetVal)
        box.appendChild(ctrl)

        // ---- 出口 ----
        const btns = doc.createElement("div")
        btns.style.cssText = [
          "display:flex", "gap:10px", "justify-content:flex-end",
          "margin-top:18px", "padding-top:16px",
          "border-top:1px solid rgba(255,255,255,.08)",
        ].join(";")

        const mk2 = (label) => {
          const b = doc.createElement("button")
          b.type = "button"
          b.textContent = label
          b.style.cssText = [
            "height:34px", "padding:0 20px", "border-radius:10px", "cursor:pointer",
            "font:inherit", "font-weight:600", "font-size:12px", "letter-spacing:.2px",
            "transition:filter .15s,transform .1s",
            // 全按钮统一黄色调（和主面板那组一致），只有这一种。
            "border:1px solid rgba(201,146,42,.75);background:rgba(217,169,50,.16);color:#e8b64a",
          ].join(";")
          b.addEventListener("mouseenter", () => { b.style.filter = "brightness(1.25)" })
          b.addEventListener("mouseleave", () => { b.style.filter = "" })
          return b
        }
        // 打印按钮 + 层数框合成一个控件：点右边按钮按当前层数叠。
        // 层数 1 = 老行为（点一次一层）。
        // 建平面：把整张原图打成一面墙。照片、海报用这个。
        const btnFlat = mk2("建平面")

        const printWrap = doc.createElement("div")
        printWrap.style.cssText = "display:inline-flex;align-items:stretch;gap:0"

        // 打印抠图层：只打抠出来的人物，按右边层数往上叠。
        const btnPrintFg = mk2("打印抠图层")
        btnPrintFg.style.borderTopRightRadius = "0"
        btnPrintFg.style.borderBottomRightRadius = "0"


        const layerNum = doc.createElement("input")
        layerNum.type = "number"
        layerNum.min = "1"
        layerNum.max = "40"
        layerNum.value = "1"
        layerNum.title = "叠几层。配合「每层内缩」可以直接叠出斜面或穹顶"
        layerNum.style.cssText = [
          "width:44px", "text-align:center",
          "border:1px solid rgba(201,146,42,.75)", "border-left:none",
          "border-radius:0 8px 8px 0",
          "background:rgba(217,169,50,.16)", "color:#e8b64a",
          "font:inherit", "font-size:12px",
        ].join(";")

        printWrap.append(btnPrintFg, layerNum)
        // 拆除：把图片打印出来的建筑从世界里撤掉，不用退出建造模式再去点世界里的拆除。
        const btnClearImg = mk2("拆除")
        const btnClose = mk2("关闭")
        btns.append(btnClose, btnFlat, printWrap, btnClearImg)
        box.appendChild(btns)

        // ---- 行为 ----
        const fileInput = doc.createElement("input")
        fileInput.type = "file"
        fileInput.accept = "image/png,image/jpeg,image/webp,image/*"
        fileInput.style.display = "none"

      // cols = 米 / 0.5（每格 0.5 米）。
      // 上限 256 格 = 128 米，和滑块的 max 对齐。
      // 注意：256×192 格 ≈ 4.9 万个方块，接近 MAX_VOXELS(50万) 的十分之一，
      // 叠多层会更慢，但仍然放得下。
      const colsForMeters = (m) => Math.max(4, Math.min(256, Math.round((Number(m) || 60) / 0.5)))

        const refresh = () => {
          if (!imgSrc) return
          const cols = colsForMeters(dens.value)
          const rows = Math.max(1, Math.min(128, Math.round(cols * imgH / imgW)))
          densVal.innerHTML = ""
          const l1 = doc.createElement("div")
          l1.textContent = (cols * 0.5).toFixed(0) + "×" + (rows * 0.5).toFixed(0) + "米"
          l1.style.cssText = "font-weight:700;font-size:11.5px"
          const l2 = doc.createElement("div")
          l2.textContent = cols + "×" + rows + "格"
          l2.style.cssText = "opacity:.5;font-size:10.5px"
          densVal.append(l1, l2)

          // 重建蒙版和两张图层（容差变了要重算）
          const cv = doc.createElement("canvas")
          cv.width = imgW
          cv.height = imgH
          const g = cv.getContext("2d")
          g.drawImage(imgSrc, 0, 0, imgW, imgH)
          const data = g.getImageData(0, 0, imgW, imgH).data
          const bgColors = detectBgColors(data, imgW, imgH)
          const tolNum = Number(tol.value) || 40
          // buildMask 内部已经用「全图颜色扫描 + 连通域」把内腔一起算进背景，
          // 不需要再单独补洞。
          imgMask = buildMask(data, imgW, imgH, bgColors, tolNum)
          const { bgCv, fgCv } = splitToTwoCanvases(imgSrc, imgMask, imgW, imgH)
          imgBgCanvas = bgCv
          imgFgCanvas = fgCv

          // 平面预览：原图量化成 24 色的小图
          flatBox.pane.innerHTML = ""
          const flatCv = doc.createElement("canvas")
          const previewCols = Math.min(64, cols)
          const previewRows = Math.max(1, Math.round(previewCols * imgH / imgW))
          flatCv.width = previewCols
          flatCv.height = previewRows
          const fg2 = flatCv.getContext("2d")
          fg2.imageSmoothingEnabled = false
          fg2.drawImage(imgSrc, 0, 0, previewCols, previewRows)
          const flatData = fg2.getImageData(0, 0, previewCols, previewRows)
          for (let yy = 0; yy < previewRows; yy++) {
            for (let xx = 0; xx < previewCols; xx++) {
              const ii = (yy * previewCols + xx) * 4
              const mi = imgNearest(flatData.data[ii], flatData.data[ii + 1], flatData.data[ii + 2])
              const cc = IMG_PALETTE[mi]
              flatData.data[ii] = cc[0]
              flatData.data[ii + 1] = cc[1]
              flatData.data[ii + 2] = cc[2]
            }
          }
          fg2.putImageData(flatData, 0, 0)
          const flatImg = doc.createElement("img")
          flatImg.src = flatCv.toDataURL("image/png")
          flatImg.style.cssText = "max-width:100%;max-height:220px;image-rendering:pixelated"
          flatBox.pane.appendChild(flatImg)

          // 显示到中框和右框
          midBox.pane.innerHTML = ""
          const m = doc.createElement("img")
          m.src = bgCv.toDataURL("image/png")
          m.style.cssText = "max-width:100%;max-height:220px;image-rendering:pixelated"
          midBox.pane.appendChild(m)

          rightBox.pane.innerHTML = ""
          const r2 = doc.createElement("img")
          r2.src = fgCv.toDataURL("image/png")
          r2.style.cssText = "max-width:100%;max-height:220px;image-rendering:pixelated"
          rightBox.pane.appendChild(r2)
        }

        const loadFile = (file) => {
          if (!file || !/^image\//.test(file.type)) {
            aiLog("图片通道：请拖图片文件进来")
            return
          }
          const url = URL.createObjectURL(file)
          const im = new Image()
          im.onload = () => {
            imgSrc = im
            imgW = im.naturalWidth
            imgH = im.naturalHeight
            leftBox.pane.innerHTML = ""
            const thumb = doc.createElement("img")
            thumb.src = url
            thumb.style.cssText = "max-width:100%;max-height:220px;display:block"
            leftBox.pane.appendChild(thumb)
            leftBox.pane.style.border = "1px solid #ffffff22"
            refresh()
          }
          im.onerror = () => aiLog("图片通道：这张图读不了")
          im.src = url
        }

        leftBox.pane.addEventListener("click", () => fileInput.click())
        fileInput.addEventListener("change", () => {
          if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0])
        })
        leftBox.pane.addEventListener("dragover", (ev) => {
          ev.preventDefault(); ev.stopPropagation()
          leftBox.pane.style.borderColor = "#d9a93c"
        })
        leftBox.pane.addEventListener("dragleave", () => {
          leftBox.pane.style.borderColor = "#ffffff44"
        })
        leftBox.pane.addEventListener("drop", (ev) => {
          ev.preventDefault(); ev.stopPropagation()
          leftBox.pane.style.borderColor = "#ffffff22"
          const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]
          if (f) loadFile(f)
        })
        for (const evName of ["dragover", "drop", "dragenter"]) {
          box.addEventListener(evName, (ev) => { ev.preventDefault(); ev.stopPropagation() })
        }

        dens.addEventListener("input", refresh)
        tol.addEventListener("input", () => { tolVal.textContent = tol.value; refresh() })

        // grid 转 box 指令。
        //
        // flipX：左右翻转。默认 false，现有调用方不受影响。
        //
        // 【为什么需要】
        // 引擎的相机从 +Z 方向看向 -Z（voxel-terrain.js 第 131 行）。
        // 站在这个视角，屏幕上的左右和 X 轴方向是相反的 ——
        // 图建进去是对的，但看上去是镜像。
        //
        // 翻转公式：某一段占 [runStart, runStart+w)，翻到
        //   [cols-runStart-w, cols-runStart)
        // 加上 baseX 就是世界坐标。
        //
        // glowGrid：可选，和 grid 同尺寸的二维发光档数组。
        //   【同一段里发光档必须一致才能合并】—— 否则一格里亮一格里暗，
        //   合并成一条 box 就只能取一个值，整段的光会被抹平。
        //   所以合并键从「材质号」变成「材质号 + 发光档」。
        //   不传 glowGrid 时行为和老版本完全一致（等价于全部 glow=0）。
        const gridToLines = (grid, cols, rows, baseX, baseZ, flipX, glowGrid) => {
          const out = []
          for (let ry = 0; ry < rows; ry++) {
            const wy = rows - 1 - ry
            let runStart = -1
            let runMat = -2
            let runGlow = -1
            for (let rx = 0; rx <= cols; rx++) {
              const m = rx < cols ? grid[ry][rx] : -2
              const gg = (glowGrid && ry < glowGrid.length && rx < cols) ? glowGrid[ry][rx] : 0
              if (m !== runMat || gg !== runGlow) {
                if (runMat >= 0 && runStart >= 0 && rx > runStart) {
                  const w = rx - runStart
                  const sx = flipX ? (cols - runStart - w) : runStart
                  // 第 8 个参数是发光档。0 的时候也照写 —— 省掉它会让解析路径
                  // 多一条分支，而指令文本里多一个 " 0" 只多两个字节，不值当。
                  out.push("box " + (baseX + sx) + " " + wy + " " + baseZ + " " + w + " 1 1 " + runMat + " " + (runGlow < 0 ? 0 : runGlow))
                }
                runStart = m >= 0 ? rx : -1
                runMat = m
                runGlow = gg
              }
            }
          }
          return out
        }

        // 图片建墙的下一块该放哪。
        // 以前 baseZ 写死 100，每张图都堆在同一个平面上，互相盖住。
        // 现在每建一次往后挪一块：立体两层占 2 格，平面占 1 格，再空 1 格。
        // 到 Z 末尾就从头再来（世界 Z 只有 192 格，装不下就让用户自己清）。
        let imgNextZ = 100


        // 打印抠图层一次：只把「抠图层」打到墙上，点一次打一层，不累加。
        //
        // 【点一次长一层 —— 这是堆立体的办法】
        // 第一次点打在 baseZ+1，第二次 baseZ+2，依此类推，层与层紧贴。
        // 点 N 次就是 N 块厚的一摞，从侧面看有真实厚度。
        // Z 上限 191（世界 192 格），到顶就提示，不会静默失败。
        //
        // 【为什么要换图/换占地/换容差就重开一摞】
        // 层号和当前图绑着。换了图还接着上一摞的计数，
        // 会把新图打在旧图后面几格远的地方 —— 那不是立体，那是错位。
        //
        // 透明格（-1）不产出方块 —— 这正是想看到的效果：
        // 抠得干净，墙上就只有人形的洞；抠得太狠，人形会缺一块。
        // 【层数和坐标都从引擎问，别写死】
        // 原来写死 191（=Z 方向 192 格减 1）。引擎 SIZE 放大到 420 后
        // Z 有 840 格，写死等于只能叠到 191 层位置就停，白白浪费大半空间。
        const fgWorld = (() => {
          try {
            const vp = win.__voxelPass
            const w = vp && typeof vp.world === "function" ? vp.world() : null
            return w && Number.isFinite(w.gridZ) ? w : null
          } catch (error) { return null }
        })()
        const FG_Z_BASE = 100
        const FG_Z_MAX = (fgWorld ? fgWorld.gridZ : 192) - FG_Z_BASE - 1
        let fgLayerCount = 0
        let fgLayerSig = ""

        // ---- 建平面：整张原图打成一面墙 ----
        // 照片、海报用这个。不叠层，一次一面墙。
        // 下一张图自动往后挪，不会盖掉上一张。
        // 建平面往后排的游标（复用外层那个 imgNextZ）
        const doFlat = () => {
          if (!imgSrc) { aiLog("图片通道：先放一张图进来"); return }
          const vp = win.__voxelPass
          if (!vp || typeof vp.submitAI !== "function") { aiLog("图片通道：引擎没起来"); return }
          const cols = colsForMeters(dens.value)
          const rows = Math.max(1, Math.min(128, Math.round(cols * imgH / imgW)))
          const gridX = fgWorld ? fgWorld.gridX : 840
          const gridZ = fgWorld ? fgWorld.gridZ : 840
          const baseX = Math.max(0, Math.floor((gridX - cols) / 2))
          let baseZ = imgNextZ
          if (baseZ + 1 >= gridZ) baseZ = Math.floor(gridZ / 2) - 20

          const fullGlow = []
          const fullGrid = canvasToGrid(imgSrc, cols, rows, false, fullGlow)
          const lines = gridToLines(fullGrid, cols, rows, baseX, baseZ, true, fullGlow)
          if (!lines.length) { aiLog("建平面：这一面是空的"); return }

          const r = vp.submitAI(lines.join("\n"), "image:" + Date.now())
          if (r && r.ok) {
            imgNextZ = baseZ + 2
            aiLog("建平面：已建 " + r.total + " 块（" + cols + "×" + rows + "，Z=" + baseZ + "）")
          } else {
            aiLog("建平面：建造失败 " + JSON.stringify(r && r.errors))
          }
        }

        // ---- 叠层打印：只打抠出来的人物 ----
        // 透明处留空，所以打出来就是人形的墙。
        // 每次点按「层数」往上叠，配合「每层内缩」可以叠出体积。
        let fgCount = 0
        let fgSig = ""

        // 返回 true 表示叠上了一层。
        const printOneLayer = () => {
          if (!imgSrc || !imgFgCanvas) return false
          const vp = win.__voxelPass
          if (!vp || typeof vp.submitAI !== "function") return false

          const cols = colsForMeters(dens.value)
          const rows = Math.max(1, Math.min(128, Math.round(cols * imgH / imgW)))
          const gridX = fgWorld ? fgWorld.gridX : 840
          const baseX = Math.max(0, Math.floor((gridX - cols) / 2))

          // 换图 / 换占地 / 换容差 → 新的一摞，层号归零
          const sig = imgW + "x" + imgH + ":" + cols + ":" + tol.value
          if (sig !== fgSig) { fgSig = sig; fgCount = 0 }

          if (fgCount >= FG_Z_MAX) return false

          const layerZ = FG_Z_BASE + 1 + fgCount

          const insetPct = Number(inset.value) || 0
          const scale = Math.max(0.05, 1 - (insetPct / 100) * fgCount)
          const lcols = Math.max(1, Math.round(cols * scale))
          const lrows = Math.max(1, Math.round(rows * scale))
          const lbaseX = baseX + Math.floor((cols - lcols) / 2)

          const glow = []
          const grid = canvasToGrid(imgFgCanvas, lcols, lrows, true, glow)
          const lines = gridToLines(grid, lcols, lrows, lbaseX, layerZ, true, glow)
          if (!lines.length) return false

          let solid = 0
          for (let yy = 0; yy < lrows; yy++) {
            for (let xx = 0; xx < lcols; xx++) if (grid[yy][xx] >= 0) solid++
          }

          const r = vp.submitAI(lines.join("\n"), "image-fg:" + Date.now())
          if (r && r.ok) {
            fgCount++
            aiLog("抠图层：第 " + fgCount + " 层，" + r.total + " 块（Z=" + layerZ
              + "，" + lcols + "×" + lrows + "，缩放 " + Math.round(scale * 100) + "%，实心 " + solid + "）")
            return true
          }
          aiLog("抠图层：建造失败 " + JSON.stringify(r && r.errors))
          return false
        }

        // 一次叠 N 层。中途失败就停，已经叠上去的保留。
        const printLayers = (times) => {
          if (!imgSrc || !imgFgCanvas) { aiLog("抠图层：先放一张图进来"); return }
          const vp = win.__voxelPass
          if (!vp || typeof vp.submitAI !== "function") { aiLog("抠图层：引擎没起来"); return }
          let n = Math.max(1, Math.min(40, Math.round(Number(times) || 1)))
          let done = 0
          while (n > 0) {
            if (fgCount >= FG_Z_MAX) { aiLog("抠图层：到世界边缘了（已 " + fgCount + " 层）"); break }
            if (!printOneLayer()) break
            done++
            n--
          }
          if (done > 1) aiLog("抠图层：本次叠了 " + done + " 层")
        }

        btnFlat.addEventListener("click", doFlat)
        btnPrintFg.addEventListener("click", () => printLayers(layerNum.value))
        // 拆除：把图片打印出来的建筑从世界里撤掉，不用退出建造模式再去点世界里的拆除。
        // 按 buildId 前缀 "image" 认领 —— 图片打印出来的都带这个前缀。
        btnClearImg.addEventListener("click", () => {
          const vp = win.__voxelPass
          if (!vp) { aiLog("拆除：引擎没起来"); return }
          const list = vp.listBuildingRots ? vp.listBuildingRots() : []
          const mine = (Array.isArray(list) ? list : []).filter(
            (b) => String(b.id || b.name || "").startsWith("image")
          )
          if (!mine.length) { aiLog("拆除：没有找到图片打印出来的建筑"); return }
          let removed = 0
          for (const b of mine) {
            const id = String(b.id || b.name || "")
            if (!id) continue
            const r = vp.demolishBuilding ? vp.demolishBuilding(id) : null
            if (r) removed++
          }
          fgCount = 0
          imgNextZ = Math.floor(((fgWorld ? fgWorld.gridZ : 840)) * 0.6)
          if (typeof refreshVoxelHud === "function") refreshVoxelHud()
          aiLog("拆除：已清掉 " + removed + " 批图片建筑")
        })
        btnClose.addEventListener("click", () => { try { box.remove() } catch (err) { /* 已移除 */ } })
        doc.body.appendChild(box)
        doc.body.appendChild(fileInput)
      }

      // ============================================================
      //  攻略本
      // ============================================================
      //
      // 建造方法、踩过的坑、好用的参数组合 —— 都往这里记。
      //
      // 【必须持久化】
      // 图纸丢了是白干，攻略丢了是白想。两者都存 localStorage。
      // 这也是原则零的一部分：这些内容不该靠 AI 记住，该靠磁盘。

      const GUIDE_KEY = "dsh-weather-sandbox/build-guide-v1"

      function loadGuideEntries() {
        try {
          const raw = win.localStorage.getItem(GUIDE_KEY)
          if (!raw) return []
          const arr = JSON.parse(raw)
          return Array.isArray(arr) ? arr.filter((e) => e && typeof e.title === "string") : []
        } catch (error) {
          return []
        }
      }

      function saveGuideEntries(list) {
        try {
          win.localStorage.setItem(GUIDE_KEY, JSON.stringify(list.slice(0, 200)))
          return true
        } catch (error) {
          return false
        }
      }

      function showGuideBook() {
        const old = doc.getElementById(IDS.pane + "-guide")
        if (old) { old.remove(); return }

        const box = doc.createElement("div")
        box.id = IDS.pane + "-guide"
        box.style.cssText = [
          "position:fixed", "left:14px", "bottom:64px", "z-index:2147480100",
          "width:min(460px,92vw)", "max-height:min(560px,72vh)", "overflow-y:auto",
          "padding:14px", "border-radius:14px", "pointer-events:auto",
          "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 96%, transparent)",
          "border:1px solid #ffffff55",
          "backdrop-filter:blur(16px)", "-webkit-backdrop-filter:blur(16px)",
          "box-shadow:0 10px 32px #00000055",
          "font:inherit", "font-size:12px",
        ].join(";")

        const head = doc.createElement("div")
        head.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:4px"
        const title = doc.createElement("div")
        title.textContent = "攻略本"
        title.style.cssText = "font-weight:700;font-size:13.5px"
        const closeBtn = doc.createElement("button")
        closeBtn.type = "button"
        closeBtn.textContent = "×"
        closeBtn.title = "收起"
        closeBtn.style.cssText = [
          "width:22px", "height:22px", "padding:0", "border-radius:6px",
          "cursor:pointer", "border:none", "background:transparent",
          "color:inherit", "opacity:.45", "font-size:16px", "line-height:1",
        ].join(";")
        closeBtn.addEventListener("click", () => { try { box.remove() } catch (e) { /* 已移除 */ } })
        head.append(title, closeBtn)

        const hint = doc.createElement("div")
        hint.textContent = "记下来会一直留着（存在本地，程序退出也不丢）"
        hint.style.cssText = "opacity:.45;font-size:10.5px;margin-bottom:10px"

        // ---- 新增区 ----
        const inputTitle = doc.createElement("input")
        inputTitle.type = "text"
        inputTitle.placeholder = "标题，比如：塔楼怎么收腰"
        inputTitle.style.cssText = [
          "width:100%", "box-sizing:border-box", "height:28px", "padding:0 8px",
          "margin-bottom:6px", "border-radius:7px",
          "border:1px solid #ffffff33", "background:#00000012", "color:inherit",
          "font:inherit", "font-size:11.5px", "outline:none",
        ].join(";")

        const inputBody = doc.createElement("textarea")
        inputBody.placeholder = "内容。可以写做法、参数、踩过的坑。"
        inputBody.rows = 3
        inputBody.style.cssText = [
          "width:100%", "box-sizing:border-box", "padding:6px 8px",
          "margin-bottom:6px", "border-radius:7px", "resize:vertical",
          "border:1px solid #ffffff33", "background:#00000012", "color:inherit",
          "font:inherit", "font-size:11.5px", "outline:none",
        ].join(";")

        const addBtn = doc.createElement("button")
        addBtn.type = "button"
        addBtn.textContent = "记下来"
        addBtn.style.cssText = [
          "width:100%", "padding:6px", "border-radius:7px", "cursor:pointer",
          "border:1px solid #d9a93c88", "background:#d9a93c1a", "color:inherit",
          "font:inherit", "font-size:11.5px", "font-weight:700",
        ].join(";")

        const listBox = doc.createElement("div")
        listBox.style.cssText = "margin-top:12px;display:flex;flex-direction:column;gap:6px"

        const renderList = () => {
          const list = loadGuideEntries()
          listBox.textContent = ""
          if (!list.length) {
            const empty = doc.createElement("div")
            empty.textContent = "还没有记录。"
            empty.style.cssText = "opacity:.35;font-size:11px;padding:8px 0"
            listBox.appendChild(empty)
            return
          }
          list.forEach((e, idx) => {
            const card = doc.createElement("div")
            card.style.cssText = [
              "padding:8px 10px", "border-radius:8px",
              "border:1px solid #ffffff22", "background:#00000010",
            ].join(";")
            const ct = doc.createElement("div")
            ct.style.cssText = "display:flex;justify-content:space-between;gap:8px;align-items:flex-start"
            const cname = doc.createElement("div")
            cname.textContent = e.title
            cname.style.cssText = "font-weight:700;font-size:11.5px;flex:1"
            const del = doc.createElement("button")
            del.type = "button"
            del.textContent = "×"
            del.title = "删掉这条"
            del.style.cssText = [
              "width:18px", "height:18px", "padding:0", "border-radius:5px",
              "cursor:pointer", "border:none", "background:transparent",
              "color:inherit", "opacity:.35", "font-size:14px", "line-height:1", "flex:none",
            ].join(";")
            del.addEventListener("click", () => {
              const cur = loadGuideEntries()
              cur.splice(idx, 1)
              saveGuideEntries(cur)
              renderList()
            })
            ct.append(cname, del)
            const cb = doc.createElement("div")
            cb.textContent = e.body || ""
            cb.style.cssText = "opacity:.65;font-size:11px;margin-top:3px;white-space:pre-wrap;line-height:1.6"
            card.append(ct, cb)
            listBox.appendChild(card)
          })
        }

        addBtn.addEventListener("click", () => {
          const titleText = String(inputTitle.value || "").trim()
          if (!titleText) { inputTitle.focus(); return }
          const list = loadGuideEntries()
          list.unshift({
            title: titleText,
            body: String(inputBody.value || "").trim(),
            at: Date.now(),
          })
          if (saveGuideEntries(list)) {
            inputTitle.value = ""
            inputBody.value = ""
            renderList()
          } else {
            aiLog("攻略本：存不下（本地存储满了）")
          }
        })

        box.append(head, hint, inputTitle, inputBody, addBtn, listBox)
        doc.body.appendChild(box)
        renderList()
        try { inputTitle.focus() } catch (error) { /* 忽略 */ }
      }

      // ---- 操作说明（把快捷键写出来，用户不用猜）----
      function showHelp() {
        if (doc.getElementById(IDS.pane + "-help")) {
          doc.getElementById(IDS.pane + "-help").remove()
          return
        }
        const box = doc.createElement("div")
        box.id = IDS.pane + "-help"
        box.style.cssText = [
          "position:fixed", "right:14px", "top:88px", "z-index:2147480099",
          "width:300px", "padding:14px", "border-radius:14px",
          "background:rgba(20,24,32,.92)", "color:#fff",
          "border:1px solid #ffffff44", "pointer-events:auto",
          "backdrop-filter:blur(14px)", "-webkit-backdrop-filter:blur(14px)",
          "box-shadow:0 8px 28px #00000066",
          "font:inherit", "font-size:12px", "line-height:1.8",
        ].join(";")

        const rows = [
          ["左键点 / 拖空地", "放置方块"],
          ["右键 / Ctrl+Z", "撤销上一步"],
          ["Shift + 拖", "框选铺一层"],
          ["Alt + 拖", "框选起立体"],
          ["PageUp / PageDown", "抬高 / 降低建造层"],
          ["滚轮", "推近推远"],
          ["<b>R + 拖建筑</b>", "<b>旋转这栋楼</b>"],
          ["<b>M + 拖建筑</b>", "<b>移动这栋楼</b>"],
          ["点 ? 后再拖", "临时进入旋转/移动"],
        ]
        // 单键快捷键。不需要鼠标配合，按了就生效。
        const keys = [
          ["F", "进入 / 退出建造模式"],
          ["1 - 6", "选红黄蓝白橙绿"],
          ["G", "显示 / 隐藏地基"],
          ["B", "显示 / 隐藏建筑"],
          ["[ / ]", "建造层降一 / 升一层"],
        ]
        const mkRows = (list) => list.map(([k, v]) =>
          '<div style="display:flex;justify-content:space-between;gap:10px">' +
          '<span style="opacity:.75">' + k + '</span>' +
          '<span style="text-align:right">' + v + '</span></div>'
        ).join("")

        box.innerHTML =
          '<div style="font-weight:700;margin-bottom:8px;font-size:12.5px">世界操作</div>' +
          mkRows(rows) +
          '<div style="margin-top:12px;font-weight:700;margin-bottom:8px;font-size:12.5px">快捷键</div>' +
          mkRows(keys) +
          '<div style="margin-top:10px;opacity:.6;font-size:11px">' +
          '旋转和移动要按住字母键再拖。单键快捷键在输入框里打字时不生效。</div>'

        doc.body.appendChild(box)
      }



      // 进入/退出沉浸的双向开关。
      // 【原来只能单向】goTalk 只做「退出沉浸」，再点一次没反应 ——
      // 用户点了「对话」退出之后，想回去看世界就没有按钮了。
      // 现在按当前状态决定方向：在里面就出去，在外面就进来。
      // 按钮文字也跟着变，让人一眼知道点下去会发生什么。
      function goTalk() {
        if (immersive) {
          // 在沉浸态 → 退出，去和 AI 说话
          setImmersive(false)
          // 焦点给输入框。DSH 的输入框不是我们建的，只能按特征找。
          win.setTimeout(() => {
            try {
              const cands = doc.querySelectorAll(
                '[data-slot="main"] textarea, [data-slot="main"] [contenteditable="true"], ' +
                'textarea[placeholder], [contenteditable="true"]'
              )
              for (const el of cands) {
                if (el.offsetParent === null) continue   // 不可见的跳过
                el.focus()
                break
              }
            } catch (error) { /* 找不到就算了 */ }
          }, 120)
        } else {
          // 在界面里 → 进裸全屏看世界。
          // 第二个参数 bare=true：不建壁纸模式那套按钮（回到界面/方向键/
          // 灵智/游戏/语音/画像）。「看世界」只是安静地看方块，
          // 那一组是「壁纸与交互」路线的配套，不该跟着出来。
          //
          // 退出不用另外加按钮或快捷键：这个按钮本身就是切换键，
          // 进全屏后文字会变成「对话」，点它就回到界面（见 syncTalkButton）。
          setImmersive(true, true)
        }
        syncTalkButton()
      }

      // 按钮文字随状态变：「对话」/「看世界」
      // 未进入时说「开始建造」，进去后说「回到对话」，点它回界面。
      function syncTalkButton() {
        const btn = doc.querySelector("." + "oss-ai-talk")
        if (!btn) return
        // 这个按钮的文案包在 <span class="oss-gold-shine"> 里，
        // 直接改 btn.textContent 会把 span 整个冲掉，流光就没了。
        const label = immersive ? "回到对话" : "开始建造"
        if (typeof btn._setLabel === "function") btn._setLabel(label)
        else btn.textContent = label
        btn.title = immersive ? "回到界面和 AI 说话" : "回到方块世界"
      }

      function aiLog(line) {
        // 先打到控制台：面板上的日志区在沉浸态下可能看不见，
        // F12 是唯一稳定的观察点。这一步不能受 aiLogEl 影响。
        try { console.log("[weather-sandbox] " + line) } catch (error) { /* 没有 console */ }
        if (!aiLogEl) return
        const t = new Date()
        const stamp = String(t.getHours()).padStart(2, "0") + ":" +
          String(t.getMinutes()).padStart(2, "0") + ":" +
          String(t.getSeconds()).padStart(2, "0")
        aiLogEl.textContent = ("[" + stamp + "] " + line + "\n" + aiLogEl.textContent).slice(0, 2000)
      }

      // ============================================================
      //  肥鱼创世
      // ============================================================
      // 用户点它之后要做三件事：
      //   1. 大肥鱼进入做梦状态（动画层，后面接）
      //   2. 弹窗问：用当前对话的 AI，还是新开一个对话
      //   3. 往那个会话发一条「你已进入创世大陆」的消息
      //
      // 【第 3 步为什么是整个功能的核心】
      //   AI 平时坐在聊天框里，就算工具列表里有 voxel_build，它也不会
      //   主动想到「我可以去操作一个 3D 世界」。必须有人告诉它：
      //   「你现在在一个可造物的世界里，这是工作区，这些是你的工具。」
      //   这条消息就是那个「通知」。没有它，AI 永远在山脚下站着。
      // 【这条消息是跟真实 AI 试过之后精简的】
      // 第一版写了世界尺寸、7 个工具摘要、"详见 SKILL 文件"。
      // 实测反馈：工具描述里已经有完整语法规格，那段摘要是冗余的，
      // 而且"详见 SKILL"当时文件根本不在它能读的地方 —— 纯噪音。
      //
      // 真正起作用的只有两条行为约束 + 一条工具里没有的信息：
      //   1. 先 query（不放这条，AI 会直接开始堆方块）
      //   2. 先问用户（不放这条，AI 会自作主张选位置）
      //   3. 分区（这条工具描述里没有，是唯一需要人亲口说的「位置意图」）
      //
      // 其余交给 skill：genesis-voxel 已经装在工作区的 skills 目录里，
      // AI 会自己看到并读取。
      // 【手册用文件给出，不假定会话里有 skill 工具】
      //
      // 走过两次弯路：
      //   1. 写「两份手册，开工前都读一下」→ 新 AI 去文件系统翻 .md，找不到
      //   2. 写「用 skill 工具」→ 那个会话的工具清单里根本没有 skill，
      //      新 AI 老老实实说「我没法加载技能」，没有假装读过
      //
      // 现在两份手册固定放在工作区根目录，只要 read 工具就能读到。
      // 消息里给完整文件名，不让它猜、也不用它列目录。
      // 【手册用文件给出，不假定会话里有 skill 工具】
      //
      // 走过三次弯路：
      //   1. 「两份手册，开工前都读一下」→ 新 AI 去文件系统翻 .md，找不到
      //   2. 「用 skill 工具加载」→ 那个会话的工具清单里根本没有 skill
      //   3. 写死一个绝对路径 → 对别人的工作区就是错的
      //
      // 现在：插件启动时把两份手册写进当前工作区（用 workingDirectory 服务拿路径），
      // 消息里只给【文件名】—— AI 的当前目录就是工作区根，相对路径永远对。
      const CREATE_MSG =
        "【你已进入创世大陆工作区】\n\n"
        + "这个工作区有一个可以直接用工具操作的三维方块世界。\n\n"
        + "第一件事：用 read 工具读这两份文件（都在当前工作目录下，文件名照抄）：\n"
        + "  创世大陆-操作手册.md\n"
        + "  建筑公理.md\n"
        + "读完这两份，这轮对话里就不要再读了 —— 内容已经在上下文里。\n"
        + "如果之后发现上下文被压缩掉了，再读一次就行。\n\n"
        + "两份都要读，第二份（建筑公理）比第一份重要：\n"
        + "它讲的是「怎么把一句话拆成能施工的步骤」，不知道它你只能照字面摆方块；\n"
        + "知道了，给你「一座哥特教堂」你也能自己拆出来。\n\n"
        + "三条规矩：\n"
        + "1. 动手前先 voxel_query，看世界里已经有什么、宏仓库里有什么可复用\n"
        + "2. 先问用户要建什么、建在哪里，别自作主张\n"
        + "3. 分区：X 0~63 左 / 64~127 中 / 128~191 右，别把建筑都堆在中心\n\n"
        + "读完再问用户想要什么。"

      let createMenu = null

      function onCreate() {
        try {
          // 大肥鱼先睡下（动画是下一个迭代的事，这里只发一个事件给引擎层，
          // 没有接的地方也不会报错）
          try {
            if (win.__ossPetDream && typeof win.__ossPetDream === "function") {
              win.__ossPetDream(true)
            }
          } catch (error) { /* 动画未接 */ }
          showCreateMenu()
        } catch (error) {
          aiLog("创世失败: " + (error && error.message ? error.message : error))
        }
      }

      function showCreateMenu() {
        // 点一下开，再点一下关 —— 不要 × 按钮，少一个元素
        if (createMenu) { closeCreateMenu(); return }

        const box = doc.createElement("div")
        // 窄而紧凑：三行都从同一个左边界起，行距收紧
        box.style.cssText = [
          "position:fixed", "left:14px", "bottom:64px", "z-index:2147480100",
          "width:186px", "padding:8px", "border-radius:11px", "pointer-events:auto",
          "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 95%, transparent)",
          "border:1px solid #ffffff55",
          "backdrop-filter:blur(14px)", "-webkit-backdrop-filter:blur(14px)",
          "box-shadow:0 8px 28px #00000055",
          "font:inherit", "font-size:11.5px",
        ].join(";")

        // 【面板只留一条按钮】
        // 原来有标题「谁来建造」和副标题「极简预设的 AI 会自动接到手册」。
        // 用户说这两句没用了：面板里就一个选项，再写标题是废话，
        // 副标题更是解释一个不需要解释的东西。删掉，只留按钮本身。
        const neu = doc.createElement("button")
        neu.type = "button"
        neu.textContent = "新建对话 · 接引 AI 降临"
        neu.title = "开一个新会话，操作手册和建筑公理会自动交到里面的 AI 手上"
        neu.style.cssText = [
          "display:block", "width:100%", "margin-top:7px", "padding:6px 8px",
          "border-radius:7px", "cursor:pointer", "text-align:left",
          "font:inherit", "font-size:10.5px", "font-weight:700",
          "border:1px solid #d9a93c88", "background:#d9a93c1a", "color:inherit",
        ].join(";")
        neu.addEventListener("click", () => {
          closeCreateMenu()
          try {
            if (win.__ossPetDream && typeof win.__ossPetDream === "function") win.__ossPetDream(false)
          } catch (error) { /* 忽略 */ }
          enableNewAI()
        })

        box.append(neu)
        doc.body.appendChild(box)
        createMenu = box
      }

      function closeCreateMenu() {
        if (createMenu) { createMenu.remove(); createMenu = null }
      }

      // ============================================================
      //  为什么不再支持「发给当前对话的 AI」
      // ============================================================
      // 原来那条路是：
      //   sessions.scopeOf(ctx) → retain(sid) → binding.session.prompt(...)
      // 三步，任何一步失败消息就发不出去。
      //
      // 实测：点了没反应，日志里也没有「已通知」——
      // 说明 scopeOf(ctx) 拿不到当前会话（插件 ctx 不是会话作用域的 ctx）。
      // 这条路要么换别的 API，要么就得遍历全部会话去猜哪个是当前的，
      // 又绕又不可靠。
      //
      // 而「新开对话」这条路是 DSH 原生支持的：
      //   startSession(undefined, { prompt: "..." })
      // 开会话和塞初始消息是一步完成的，不需要 retain / prompt 那一套。
      //
      // 所以按用户的要求：搞不定就不搞了，只留能用的那条。
      // 想建东西的用户点一次就进新对话，反而更清楚。

      // 开一个新会话，并把初始消息塞进去。
      // startSession 支持 options.prompt，不用先开再发。
      // 预设由插件自带（服务端注册 deepnoseedown-word）。
      // 「创世」和「开启灵智」两个入口共用这一个，能力一致。
      const FISH_PRESET = "deepnoseedown-word"
      function enableNewAI() {
        // 【诊断先行】
        // 上一版点了没反应，日志里也没有任何提示 —— 说明失败发生在
        // 我看不到的地方（async 拒掉了、或者服务根本不存在）。
        // 现在每一步都写日志，用户能直接看到卡在哪。
        try {
          aiLog("创世：开始新开会话…")

          const hasCtx = !!ctx
          const ui = ctx && ctx.uiWorkspace
          const hasMethod = ui && typeof ui.startSession === "function"
          aiLog("  诊断 ctx=" + hasCtx + " uiWorkspace=" + !!ui + " startSession=" + !!hasMethod)

          if (!ui || !hasMethod) {
            // 服务没注入进来。把 ctx 上现有的服务名列一下，方便定位。
            let keys = []
            try {
              for (const k in ctx) {
                if (typeof ctx[k] === "object" && ctx[k] !== null) keys.push(k)
              }
            } catch (error) { keys = ["<枚举失败>"] }
            aiLog("  ctx 上的服务: " + keys.slice(0, 20).join(", "))
            aiLog("无法新开会话：uiWorkspace 未注入")
            return
          }

          // 沉浸态下界面是隐藏的，新会话可能开在看不见的地方。
          // 先退出沉浸，保证用户能看到结果。
          if (immersive) {
            aiLog("  先退出沉浸模式，让新会话可见")
            setImmersive(false)
          }

          // 和「开启灵智」走同一个预设：两个按钮背后的 AI 是同一个角色，
          // 不该因为入口不同就换一套能力。预设不存在时退回默认，不让按钮失效。
          try {
            ui.startSession(undefined, { agentPreset: FISH_PRESET, prompt: CREATE_MSG })
            aiLog("已请求新开会话（预设 " + FISH_PRESET + "）")
          } catch (error) {
            aiLog("创世：预设 " + FISH_PRESET + " 不可用，退回默认预设")
            ui.startSession(undefined, { prompt: CREATE_MSG })
          }
        } catch (error) {
          aiLog("新开会话抛错: " + (error && error.message ? error.message : error))
          if (error && error.stack) {
            aiLog("  " + String(error.stack).split("\n").slice(0, 3).join(" | "))
          }
        }
      }

      // ============================================================
      //  开启灵智
      // ============================================================
      // 想清了一件事：这条鱼不是「又开一个聊天框」，是把新会话接到鱼身上。
      // 所以顺序是「鱼先走过来 → 再开对话」，而不是反过来。
      // 用户按下的一瞬间应该看到鱼动了 —— 那是唯一的「它活了」的证据。
      //
      // 预设由插件自带（服务端注册 deepnoseedown-word），这里直接点名，不再借用用户的默认预设。
      // 点名之后「这个会话用哪套能力」是确定的，不受用户改默认预设影响。
      //
      // 会话怎么认回来：startSession 是同步 void，不返回 id。
      // 那就订阅会话列表，按下之前记一份 id 集合，按下之后找出多出来的那个。
      // 这是「猜最新」，不是「确定」—— 所以只在按下后的 15 秒内找，
      // 过了就当没找到，宁可鱼站着不说话，也不去动一个不属于它的会话。
      // 用户写的画像：附在开场消息里的最后一段。
      // 只在这一刻读一次 —— 会话建好之后画像改了也不会影响已在聊的那条鱼，
      // 想要新画像就让用户重新开启一次灵智（比往运行中的会话里塞消息稳）。
      function mindProfileNote() {
        let p = "";
        try { p = String(win.localStorage.getItem(PROFILE_KEY) || "").trim(); } catch (error) { p = ""; }
        if (!p) return "";
        return "\n\n【这个人】\n" + p.slice(0, 500)
          + "\n（这是他对你的一点期待。怎么相处你自己拿主意，不用照做。）";
      }

      const MIND_MSG =
        "【你已进入这个世界】\n\n"
        + "你就是住在这里的那个人。你叫什么不重要。\n"
        + "别急着说话，先看看周围；用户来找你了再开口。"
        + mindProfileNote()

      // 把底部输入框叫醒：聚焦 + 亮一下。newSession 之后宿主渲染需要一两帧，
      // 所以带重试：0ms / 250ms / 800ms / 1600ms 各试一次，找到就停。
      function focusComposer(tryNo) {
        try {
          const seat = doc.querySelector('[data-composer-seat]');
          if (!seat) {
            const retryAt = [100, 300, 700, 1500];
            if (tryNo < retryAt.length) win.setTimeout(() => focusComposer(tryNo + 1), retryAt[tryNo]);
            return;
          }
          // 可编辑的输入区：contenteditable 或 textarea 都可能
          const input = seat.querySelector('textarea, [contenteditable="true"], input[type="text"]');
          if (input) {
            try { input.focus({ preventScroll: true }); } catch (error) { /* 聚焦失败不影响使用 */ }
          }
          // 亮一下：从金色边渐隐。不改 input 本身，免得干扰宿主的焦点样式。
          const box = seat.querySelector('[data-slot="conversation.composer"]') || seat;
          try {
            box.style.transition = 'box-shadow 240ms ease';
            box.style.boxShadow = '0 0 0 2px #d9a93c, 0 10px 34px #00000044';
            win.setTimeout(() => { box.style.boxShadow = ''; }, 1400);
          } catch (error) { /* 没有样式也无妨 */ }
        } catch (error) { /* 调不到就算了 */ }
      }

      const MIND_PICK_WINDOW = 15000
      let mindTimer = 0
      let mindSub = null
      let mindPrevIds = null
      // 这两个钩子由 apply 作用域后半段挂上（气泡、取消订阅）。
      // 必须先于 welcomeBack 声明 —— 里面的 typeof 检查在 TDZ 里会抛 ReferenceError，
      // 不是返回 "undefined"。声明放前面，跟时序无关地安全。
      let bubbleOf = null
      // 【自检面板的共享状态】
      // 声明必须早于 welcomeBack：轮询回调里会写它，而 welcomeBack 可能在
      // apply 执行到一半时就被调用（startSession 之后很快）。晚声明会撞 TDZ。
      const diag = {
        sessionId: "",
        binding: "—",
        subAlive: "—",
        lastKind: "—",
        lastEvent: "—",
        bubbleText: 0,
        bubbleShown: "—",
        audioState: "—",
        errors: [],
      }
      // 【会话级的清理栈】订阅、轮询定时器都登记到这里。
      const mindCleanup = []
      function addMindCleanup(fn) {
        if (typeof fn === "function") mindCleanup.push(fn)
      }
      // 上次接上的鱼会话。存 localStorage：重启后自动接回来，
      // 不用再点一次「开启灵智」（那会新建一个会话，原来的就断了）。
      const MIND_SESSION_KEY = "dsh-weather-sandbox/mindSession"
      function saveMindSession(id) {
        try { win.localStorage.setItem(MIND_SESSION_KEY, String(id)) } catch (error) { /* 存不下就本次生效 */ }
      }
      function loadMindSession() {
        try { return String(win.localStorage.getItem(MIND_SESSION_KEY) || "") } catch (error) { return "" }
      }

      function sessionIdsNow() {
        try {
          const svc = ctx && ctx.sessions
          if (!svc || !svc.list) return null
          const snap = svc.list.getSnapshot ? svc.list.getSnapshot() : svc.list
          return snap && Array.isArray(snap.ids) ? snap.ids.slice() : null
        } catch (error) { return null }
      }

      // 按下之前把现有 id 记下来；按下之后订阅，差集里第一个就是新会话。
      function watchNewSessionOnce() {
        const before = sessionIdsNow()
        if (!before) { aiLog("灵智：会话列表拿不到，只能开对话、接不回来"); return }
        mindPrevIds = new Set(before)
        const svc = ctx && ctx.sessions
        if (!svc || !svc.list) { aiLog("灵智：ctx.sessions.list 不存在"); return }
        if (typeof svc.list.subscribe !== "function") {
          aiLog("灵智：ctx.sessions.list 没有 subscribe —— 认领会话这条路走不通")
          return
        }

        const stop = () => {
          if (mindSub) { try { mindSub() } catch (error) { /* 已断 */ } mindSub = null }
          if (mindTimer) { win.clearTimeout(mindTimer); mindTimer = 0 }
        }
        mindSub = svc.list.subscribe(() => {
          const now = sessionIdsNow()
          if (!now) return
          const fresh = now.find((id) => !mindPrevIds.has(id))
          if (!fresh) return
          stop()
          welcomeBack(fresh)
        })
        // 窗口期结束就放弃：不追认后来的会话，宁可这一轮没有回话
        mindTimer = win.setTimeout(stop, MIND_PICK_WINDOW)
      }

      // 认领会话之后：盯着它的最后一条 assistant 消息，内容变了就送到鱼身上。
      //
      // 【为什么是轮询，不是订阅】
      // 之前用 eventSource.subscribe，踩过的坑一个接一个：
      //   · 只认 append，切会话后宿主给 replace，气泡再也不更新
      //   · 流式 transient 和完整 event 两套结构，得分别准备
      //   · 切走再切回来，订阅静默失效，没有任何报错
      //   · 订阅一次推整个窗口，得自己记「哪些念过了」，判据还不可靠
      // 这些都来自「事件流的语义」—— 而鱼只要一件事：它最新说了什么。
      // 所以改成每 1 秒读一次会话快照，取最后一条 assistant 消息，
      // 文本和上一次不同就更新气泡 + 出声。天然去重，没有状态累积。
      // 代价是最多 1 秒延迟，对话场景完全感觉不到。
      function welcomeBack(sessionId) {
        let lastText = ""          // 上一次显示/念过的文本
        let dead = false
        const tick = () => {
          if (dead) return
          try {
            const svc = ctx && ctx.sessions
            if (!svc || typeof svc.binding !== "function") return
            const binding = svc.binding(sessionId)
            const src = binding && binding.eventSource
            if (!src || typeof src.getSnapshot !== "function") {
              diag.binding = "取不到 eventSource"
              return
            }
            diag.binding = "正常"
            const snap = src.getSnapshot()
            const entries = snap && snap.entries
            if (!Array.isArray(entries)) return
            // 从后往前找最后一条带正文的 assistant 消息
            let text = ""
            let usage = null
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              const e = entries[i]
              if (!e || e.type !== "event" || !e.event) continue
              if (e.event.type !== "assistant/message") continue
              const blocks = (e.event.data && e.event.data.message && e.event.data.message.content) || []
              const t = blocks.filter((b) => b && b.type === "text").map((b) => b.text).join("").trim()
              if (t) { text = t; usage = e.event.data && e.event.data.usage; break }
            }
            diag.lastEvent = entries.length + " 条 / " + (text ? "有正文 " + text.length + " 字" : "无正文")
            if (!text || text === lastText) return
            // 内容变了：更新气泡并出声。新的一句 = 说完了，可以念。
            lastText = text
            try { noteTurnCost(usage) } catch (error) { /* 没用量就不显示 */ }
            if (typeof bubbleOf === "function") bubbleOf(text, true)
          } catch (error) {
            diag.errors.push(String(error && error.message ? error.message : error).slice(0, 60))
          }
        }
        // 立刻跑一次（切回来时先把当前内容补上，别等一秒）
        tick()
        const timer = win.setInterval(tick, 1000)
        diag.sessionId = sessionId
        diag.subAlive = "轮询中（1s）"
        // 记下来，重启后自动接回同一个会话
        saveMindSession(sessionId)
        addMindCleanup(() => {
          dead = true
          win.clearInterval(timer)
        })
        aiLog("灵智：已接上会话 " + sessionId)
      }

      // ---- 自检面板 ----
      // 这半年最大的问题是「看不见现场」：气泡在哪、订阅活没活、事件推没推、
      // 音频播没播，全靠用户截图和一行行 console。给它一个看得见的窗口，
      // 出问题时一眼就知道是哪一环断了 —— 比再改十行代码有用。
      // 开关：Ctrl+Shift+D。
      let diagPanel = null;
      let diagTimer = 0;
      // 状态对象本身声明在文件更前面（轮询会写它，那边更早执行）。
      function diagRow(label, value, warn) {
        const d = doc.createElement("div");
        d.style.cssText = "display:flex;gap:8px;font-size:11px;line-height:1.7";
        const k = doc.createElement("span");
        k.textContent = label;
        k.style.cssText = "width:88px;flex:none;opacity:.55";
        const v = doc.createElement("span");
        v.textContent = String(value);
        v.style.cssText = "flex:1;word-break:break-all" + (warn ? ";color:#ff9c8a" : "");
        d.append(k, v);
        return d;
      }
      function refreshDiag() {
        if (!diagPanel) return;
        const b = doc.querySelector(".oss-pet-bubble");
        diag.bubbleText = b ? (b.textContent || "").length : 0;
        diag.bubbleShown = b ? getComputedStyle(b).display + "/" + (b.getBoundingClientRect().height | 0) + "px" : "无元素";
        // voiceAudio 声明在文件更后面，这里必须用 try 兜住 TDZ
        try {
          diag.audioState = voiceAudio
            ? (voiceAudio.paused ? "paused" : "playing") + " rs=" + voiceAudio.readyState
            : "无";
        } catch (error) { diag.audioState = "—"; }
        const body = diagPanel.querySelector("[data-body]");
        if (!body) return;
        body.textContent = "";
        body.append(
          diagRow("会话", diag.sessionId || "（未接上）", !diag.sessionId),
          diagRow("binding", diag.binding),
          diagRow("订阅", diag.subAlive),
          diagRow("最后 change", diag.lastKind),
          diagRow("最后 event", diag.lastEvent),
          diagRow("气泡字数", diag.bubbleText),
          diagRow("气泡显示", diag.bubbleShown),
          diagRow("音频", diag.audioState),
          diagRow("最近错误", diag.errors.slice(-3).join(" | ") || "无"),
        );
      }
      function toggleDiag() {
        if (diagPanel) {
          try { diagPanel.remove(); } catch (error) { /* 已移除 */ }
          diagPanel = null;
          if (diagTimer) { win.clearInterval(diagTimer); diagTimer = 0; }
          return;
        }
        diagPanel = doc.createElement("div");
        diagPanel.style.cssText = [
          "position:fixed", "left:14px", "top:14px", "z-index:2147483647",
          "width:320px", "padding:10px 12px", "border-radius:12px",
          "background:rgba(10,14,20,.92)", "border:1px solid #d9a93c66",
          "color:#e8eef8", "font:inherit", "font-size:11px",
          "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
          "pointer-events:auto", "user-select:text",
        ].join(";");
        const head = doc.createElement("div");
        head.textContent = "🐟 语音链路自检（Ctrl+Shift+D 关闭）";
        head.style.cssText = "font-size:11.5px;font-weight:700;color:#d9a93c;margin-bottom:6px";
        const body = doc.createElement("div");
        body.setAttribute("data-body", "1");
        diagPanel.append(head, body);
        doc.body.appendChild(diagPanel);
        refreshDiag();
        // 每 700ms 刷一次，够看出「变了没变」
        diagTimer = win.setInterval(refreshDiag, 700);
      }
      doc.addEventListener("keydown", (e) => {
        if (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d")) {
          e.preventDefault();
          toggleDiag();
        }
      }, true);

      function onMind() {
        try {
          aiLog("灵智：开始")
          // 【先清上一轮的订阅】
          // 每次点灵智都会新建一个会话。如果上一次的订阅还挂着，
          // 新订阅会覆盖 mindSub 这个变量 —— 旧的那条就断不掉了，
          // 它还会继续监听旧会话，听起来像「鱼在两处说话」。
          // 而且反复进出沙盒世界会累积出多条订阅。
          // 所以每次开始前先收一遍：订阅、定时器、上一轮登记的回调。
          try { if (mindSub) { mindSub(); mindSub = null } } catch (error) { /* 已断 */ }
          if (mindTimer) { win.clearTimeout(mindTimer); mindTimer = 0 }
          for (const off of mindCleanup.splice(0)) { try { off() } catch (error) { /* 已断 */ } }

          // 鱼不跑过来。它在这个世界里过自己的日子，按下按钮只是让它「能想事」，
          // 不是让它奔到镜头前当背景板。改动见 2026-11-29 的需求变更。

          // 1. 先记下现有会话，再开新对话
          watchNewSessionOnce()

          const ui = ctx && ctx.uiWorkspace
          if (!ui || typeof ui.startSession !== "function") {
            aiLog("灵智：uiWorkspace 不可用")
            return
          }
          // 不退出沙盒世界。之前这里会 setImmersive(false)，理由是「让新会话可见」——
          // 错在把「看见会话」当成了目的：鱼就在画面上，用户要的是跟鱼说话，
          // 不是跳到一个空白的聊天页。留在沙盒里，用底部那条输入框说话就行。
          //
          // 点名预设；预设不存在时退回默认，不能因为预设名不对就整个按钮失效
          try {
            ui.startSession(undefined, { agentPreset: FISH_PRESET, prompt: MIND_MSG })
            aiLog("灵智：已请求新开会话（预设 " + FISH_PRESET + "）")
          } catch (error) {
            aiLog("灵智：预设 " + FISH_PRESET + " 不可用，退回默认预设")
            ui.startSession(undefined, { prompt: MIND_MSG })
          }
          // 会话建好了，把底部输入框叫醒：亮一下，并把光标放进去。
          // 会话创建是异步的，等一拍再找，找不到就算了（渲染慢的时候会早）。
          focusComposer(0)
        } catch (error) {
          aiLog("灵智失败: " + (error && error.message ? error.message : error))
        }
      }

      // 【重启后自动接回鱼会话】
      // 之前只有点「开启灵智」才接会话，于是重启 DSH 之后鱼就不说话了 ——
      // 会话还在，只是没人去接它。这里在启动时读一次上次记下的会话 id，
      // 确认它还在列表里就接上；不在了就什么都不做（等用户点灵智）。
      function resumeMindSession() {
        const id = loadMindSession()
        if (!id) return
        // 会话列表可能还没同步好，等一拍再看
        win.setTimeout(() => {
          try {
            const ids = sessionIdsNow()
            if (!ids || ids.indexOf(id) < 0) {
              aiLog("灵智：上次的会话不在了（" + id.slice(0, 18) + "…），等下次点灵智")
              return
            }
            welcomeBack(id)
            aiLog("灵智：已自动接回上次的会话 " + id)
          } catch (error) { /* 接不回来就算了 */ }
        }, 1200)
      }

      // 轮询进度：AI 队列是引擎里一帧帧推进的，界面只需要读状态。
      // 用 200ms 的轮询而不是每帧 —— 进度文字不需要 60fps 刷新。
      function startAiProgress() {
        if (aiProgTimer) return
        const tick = () => {
          let st = null
          try {
            const vp = win.__voxelPass
            if (vp && typeof vp.aiStatus === "function") st = vp.aiStatus()
          } catch (error) { /* 忽略 */ }
          if (aiProgEl && st) {
            if (st.total > 0) {
              const pct = Math.round((st.done / st.total) * 100)
              aiProgEl.textContent = st.active
                ? st.done + "/" + st.total + " (" + pct + "%)"
                : "完成 " + st.done + "/" + st.total
            } else {
              aiProgEl.textContent = ""
            }
          }
          if (st && st.active) {
            aiProgTimer = win.setTimeout(tick, 200)
          } else {
            aiProgTimer = 0
            if (aiProgEl && st && st.total > 0) aiLog("生成完成，共 " + st.done + " 块")
            refreshVoxelHud()
          }
        }
        aiProgTimer = win.setTimeout(tick, 200)
      }

      function updateAiPanel() {
        // 【只要方块大陆开着就显示，不再要求沉浸态】
        // 原来是 immersive && voxelVisible。但退出沉浸（去和 AI 说话）时
        // 建造台跟着消失，AI 执行进度就看不见了 —— 那正是最需要看的时候。
        // 现在只要方块大陆开着就留着它。界面回来时它浮在左下角，
        // 不和面板重叠，也不挡对话。
        let want = false
        try {
          want = readSettings().voxelVisible === true
        } catch (error) { want = false }
        if (want && !aiPanel) buildAiPanel()
        if (!aiPanel) return
        aiPanel.style.display = want ? "flex" : "none"
        // 右上角的说明书/攻略跟着一起开关，否则退出方块世界后它们还挂着
        if (voxelTopRight) voxelTopRight.style.display = want ? "flex" : "none"
      }

      // ============================================================
      //  三仓库面板（砖头 / 图纸 / 宏）
      // ============================================================
      // 右上角 HUD 的重置按钮旁加一个「仓库」，点开是三栏列表。
      //
      // 三类东西的区别（界面上要说清，不然用户分不清）：
      //   砖头 = 拆下来的散料，按材质计数
      //   图纸 = 拆下来的整栋建筑，能原样摆回去
      //   宏   = AI 写的指令文本，能重新执行（省地方，还能改参数）
      let whPanel = null

      function buildWarehousePanel() {
        const wrap = doc.createElement("div")
        wrap.id = IDS.pane + "-warehouse"
        wrap.style.cssText = [
          "position:fixed", "right:14px", "top:96px", "z-index:2147480099",
          "width:300px", "max-height:60vh", "overflow-y:auto",
          "display:none", "flex-direction:column", "gap:10px",
          "padding:12px", "border-radius:14px", "pointer-events:auto",
          "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 90%, transparent)",
          "border:1px solid #ffffff55",
          "backdrop-filter:blur(14px)", "-webkit-backdrop-filter:blur(14px)",
          "box-shadow:0 6px 28px #00000055",
          "font:inherit", "font-size:11.5px",
        ].join(";")
        doc.body.appendChild(wrap)
        whPanel = wrap
      }

      // 每节折叠状态：重绘时保留，别一点「放回」整个面板就跳回默认。
      const secOpen = {}
      function renderWarehouses() {
        if (!whPanel) return
        try {
          const vp = win.__voxelPass
          if (!vp || typeof vp.allWarehouses !== "function") {
            whPanel.textContent = "引擎未就绪"
            return
          }
          const w = vp.allWarehouses()
          // 每一节都做成可折叠：<details> 自带展开/收拢，不用自己写状态。
          // 默认展开（open），用户点标题才收——仓库通常是想看才打开。
          // counts 传进来是为了在收起时还能看到「有几条」，否则收起来一片空白。
          const sec = (title, body, counts) => {
            const d = doc.createElement("details")
            d.open = secOpen[title] !== false
            d.style.cssText = "margin-bottom:6px"
            // 用 ::marker 藏掉浏览器自带的小三角，换成 detail 的 ▸ / ▾
            if (!doc.getElementById("oss-wh-sec-style")) {
              const styleEl = doc.createElement("style")
              styleEl.id = "oss-wh-sec-style"
              styleEl.textContent = ".oss-wh-sec>summary::-webkit-details-marker{display:none}"
                + ".oss-wh-sec>summary::marker{content:''}"
                + ".oss-wh-sec:not([open])>summary:before{content:'▸ ';opacity:.6}"
                + ".oss-wh-sec[open]>summary:before{content:'▾ ';opacity:.6}"
              doc.head.appendChild(styleEl)
            }
            d.className = "oss-wh-sec"
            const h = doc.createElement("summary")
            h.textContent = title + (counts && counts.length ? "（" + counts.length + "）" : "（空）")
            h.style.cssText = [
              "font-weight:700", "font-size:11px", "letter-spacing:.4px", "opacity:.75",
              "cursor:pointer", "list-style:none", "outline:none", "user-select:none",
              "padding:1px 0",
            ].join(";")
            // 自己画箭头：details 默认的三角在不同内核里长得不一样。
            h.addEventListener("click", () => { secOpen[title] = !d.open })
            const b = doc.createElement("div")
            b.innerHTML = body
            b.style.cssText = "line-height:1.7;font-size:11px;padding:3px 0 0 12px"
            d.append(h, b)
            return d
          }

          whPanel.textContent = ""

          // 砖头不显示：
          // 放置方块不消耗砖，拆下来的砖也没有任何用途 —— 无限资源，
          // 那这个「仓库」就只是一串没有意义的数字。删掉，把位置让给图纸和宏。

          // 2. 图纸
          const bps = w.blueprints
          const bpRows = bps.length
            ? bps.map((b) => {
              const safe = b.name.replace(/'/g, "&#39;")
              return b.name + " · " + b.count + " 块" +
                " <button type='button' data-bp='" + safe +
                "' style='cursor:pointer;border:1px solid #8886;background:transparent;color:inherit;border-radius:6px;padding:0 6px;font-size:10px'>放回</button>" +
                " <button type='button' data-bpdel='" + safe +
                "' title='删除这张图纸' style='cursor:pointer;border:1px solid #e55a5a88;background:transparent;color:#e88;border-radius:6px;padding:0 6px;font-size:10px'>删</button>"
            }).join("<br>")
            : "<span style='opacity:.5'>空</span>"
          whPanel.appendChild(sec("图纸仓库", bpRows, bps))

          // 3. 宏 —— 显示中文名 + 说明 + 参数名，不显示坐标
          // 用户明确要求：这个区域看到的是「人能看懂的东西」，
          // 不要出现 box 40 0 40 这种坐标。
          const ms = w.macros
          const mRows = ms.length
            ? ms.map((m) => {
              const params = m.params && Object.keys(m.params).length
                ? " · 参数 " + Object.keys(m.params).join(",")
                : ""
              const desc = m.desc ? " · " + m.desc : ""
              const safeM = m.name.replace(/'/g, "&#39;")
              return m.name + desc + params +
                " <button type='button' data-macro='" + safeM +
                "' style='cursor:pointer;border:1px solid #8886;background:transparent;color:inherit;border-radius:6px;padding:0 6px;font-size:10px'>执行</button>" +
                " <button type='button' data-macrodel='" + safeM +
                "' title='删除这个宏' style='cursor:pointer;border:1px solid #e55a5a88;background:transparent;color:#e88;border-radius:6px;padding:0 6px;font-size:10px'>删</button>"
            }).join("<br>")
            : "<span style='opacity:.5'>空（AI 可以用 voxel_build 的 macroSave 存一个）</span>"
          whPanel.appendChild(sec("宏仓库", mRows, ms))

          // 按钮代理
          whPanel.querySelectorAll("button[data-bp]").forEach((btn) => {
            btn.addEventListener("click", () => {
              try {
                const r = vp.placeBlueprint(btn.dataset.bp)
                if (typeof toast === "function") toast(r ? "放回 " + r.count + " 块" : "放不回去（位置被占或越界）")
                renderWarehouses()
                refreshVoxelHud()
              } catch (error) { /* 忽略 */ }
            })
          })
          whPanel.querySelectorAll("button[data-bpdel]").forEach((btn) => {
            btn.addEventListener("click", () => {
              try {
                const name = btn.dataset.bpdel
                if (vp.removeBlueprint && vp.removeBlueprint(name)) {
                  if (typeof toast === "function") toast("已删除图纸 " + name)
                } else {
                  if (typeof toast === "function") toast("删不掉：" + name)
                }
                renderWarehouses()
              } catch (error) { /* 忽略 */ }
            })
          })
          whPanel.querySelectorAll("button[data-macrodel]").forEach((btn) => {
            btn.addEventListener("click", () => {
              try {
                const name = btn.dataset.macrodel
                const ok = vp.macros && vp.macros.remove ? vp.macros.remove(name) : false
                if (typeof toast === "function") toast(ok ? "已删除宏 " + name : "删不掉：" + name)
                renderWarehouses()
              } catch (error) { /* 忽略 */ }
            })
          })
          whPanel.querySelectorAll("button[data-macro]").forEach((btn) => {
            btn.addEventListener("click", () => {
              try {
                vp.macros.run(btn.dataset.macro)
                if (typeof toast === "function") toast("执行宏 " + btn.dataset.macro)
                if (typeof startAiProgress === "function") startAiProgress()
                renderWarehouses()
              } catch (error) { /* 忽略 */ }
            })
          })
        } catch (error) {
          whPanel.textContent = "读取仓库失败"
        }
      }

      function toggleWarehouses() {
        if (!whPanel) buildWarehousePanel()
        const showing = whPanel.style.display === "flex"
        whPanel.style.display = showing ? "none" : "flex"
        if (!showing) renderWarehouses()
      }

      // ============================================================
      //  AI 指令通道（客户端这一半）
      // ============================================================
      // 每 400ms 问一次 Host 有没有 AI 发来的命令，有就执行，执行完回执。
      //
      // 为什么是轮询而不是长连接：
      //   Host 那边用的是现成的精确 HTTP 路由，零新增基建。
      //   400ms 对「AI 说一句话 → 方块开始长」完全够用，而且断线自愈
      //   （下一拍继续拉），不需要重连逻辑。
      //
      // 支持的 op：
      //   build     { commands: "box ...; hollow ..." }   → 走 submitAI，方块一帧帧长
      //   demolish  { which: "all" } 或 { which: "building", id } → 拆
      //   query     {}                                     → 返回世界/仓库状态
      //   place     { name }                               → 图纸放回
      //   macroRun  { name }                               → 执行宏仓库里的宏
      //   reset     {}                                     → 重置世界
      // 【轮询必须能失败退让】
      // 第一版是死循环式 setInterval(400)，通道 404 的时候每 400ms 报一次错，
      // 浏览器控制台被刷满，页面明显变卡 —— 用户看到的就是「界面全不显示」。
      // 现在改成：
      //   · 成功一次就恢复 400ms 的快节奏
      //   · 连续失败就指数退让，最长退到 15 秒
      //   · 连续失败 5 次就完全停下，直到用户重新进入方块大陆才重启
      // 404 本身说明 Host 路由没注册（插件重启前的热更新状态），退让之后不再刷屏。
      const AI_POLL_FAST = 400
      const AI_POLL_MAX = 15000
      const AI_FAIL_LIMIT = 5
      let aiPollTimer = 0
      let aiPollDelay = AI_POLL_FAST
      let aiFailCount = 0
      let aiPolling = false
      let aiChannelStopped = false

      function aiChannelUrl(suffix) {
        // 【路径必须跟协议一致】
        // ASSET_BASE 是 "/dsh-weather-sandbox/"，在 DSH 的 dsh-app:// 页面里
        // 它会被解析成根路径，变成 404。用 new URL(相对, location.href) 拿到的
        // 才是当前 origin 下的真实地址。
        try {
          return new URL((ASSET_BASE || "/dsh-weather-sandbox/") + suffix, win.location.href).toString()
        } catch (error) {
          return (ASSET_BASE || "/dsh-weather-sandbox/") + suffix
        }
      }

      function scheduleAiPoll(delay) {
        if (aiChannelStopped) return
        if (aiPollTimer) { try { win.clearTimeout(aiPollTimer) } catch (e) { /* 忽略 */ } }
        aiPollTimer = win.setTimeout(aiChannelTick, delay)
      }

      function aiChannelTick() {
        aiPollTimer = 0
        if (aiChannelStopped) return
        if (aiPolling) { scheduleAiPoll(aiPollDelay); return }
        aiPolling = true

        const finish = (ok) => {
          aiPolling = false
          if (ok) {
            aiFailCount = 0
            aiPollDelay = AI_POLL_FAST
          } else {
            aiFailCount += 1
            // 指数退让：400 → 800 → 1600 → 3200 → 6400
            aiPollDelay = Math.min(AI_POLL_MAX, aiPollDelay * 2)
            if (aiFailCount >= AI_FAIL_LIMIT) {
              aiChannelStopped = true
              return   // 不再排下一轮
            }
          }
          scheduleAiPoll(aiPollDelay)
        }

        fetch(aiChannelUrl("-voxel-cmd"), { method: "GET", cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then(async (data) => {
            if (!data || !data.ok || !Array.isArray(data.commands)) { finish(false); return }
            finish(true)
            if (!data.commands.length) return
            for (const cmd of data.commands) {
              const ack = { id: cmd.id, ok: true, result: null }
              try {
                // 必须 await：游戏指令是异步的（要等按键生效再读状态）。
                // 不 await 的话 Promise 会被 JSON 序列化成 {}，外面只能收到空对象。
                ack.result = await runAiCommand(cmd)
              } catch (error) {
                ack.ok = false
                ack.result = { error: error && error.message ? error.message : String(error) }
              }
              // 回执不等待：失败也不影响下一条
              fetch(aiChannelUrl("-voxel-ack"), {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(ack),
                cache: "no-store",
              }).catch(() => {})
            }
          })
          .catch(() => { finish(false) })
      }

      // ---- 世界天气：把「晴 / 黄昏 / 浪大点」翻成引擎参数 ----
      // 引擎没有「天气开关」，它按温度和湿度自己算雨雪。所以这里做的是
      // 推动那几个输入，让天气自然地往那个方向走 ——
      // 不是硬切，所以雨会渐小、云会渐散，看起来像天自己在变。
      const SKY_PRESET = {
        "晴":   { tempPos: 50, humidPos: 8,  cloudAmount: 20, cloudOpacity: 35, fogPos: 0,  lightning: false },
        "阴":   { humidPos: 45, cloudAmount: 110, cloudOpacity: 75, fogPos: 15, lightning: false },
        "雨":   { tempPos: 45, humidPos: 85, cloudAmount: 130, cloudOpacity: 85, fogPos: 25, lightning: false },
        "雪":   { tempPos: 8,  humidPos: 80, cloudAmount: 120, cloudOpacity: 80, fogPos: 20, lightning: false },
        "雾":   { humidPos: 70, fogPos: 85, cloudAmount: 60,  cloudOpacity: 60, lightning: false },
        "雷雨": { tempPos: 55, humidPos: 92, cloudAmount: 145, cloudOpacity: 92, fogPos: 30, lightning: true, lightningFreq: 60 },
      };
      // 一天里几个时刻的 time 值（0 = 深夜，50 = 正午）
      const TIME_PRESET = { "清晨": 20, "上午": 36, "中午": 50, "下午": 64, "黄昏": 78, "夜晚": 92 };
      const TERRAIN_PRESET = {
        "全部": { voxelVisible: true,  seaVisible: true,  groundVisible: true },
        "方块": { voxelVisible: true,  seaVisible: false, groundVisible: false },
        "海洋": { voxelVisible: false, seaVisible: true,  groundVisible: false },
        "草原": { voxelVisible: false, seaVisible: false, groundVisible: true },
        "无":   { voxelVisible: false, seaVisible: false, groundVisible: false },
      };

      function applyWorld(p) {
        const patch = {};
        const applied = [];

        if (p.sky) {
          const preset = SKY_PRESET[String(p.sky)];
          if (!preset) return { error: "unknown sky: " + p.sky, allowed: Object.keys(SKY_PRESET) };
          Object.assign(patch, preset);
          applied.push("天空=" + p.sky);
        }
        if (p.timeOfDay !== null && p.timeOfDay !== undefined && p.timeOfDay !== "") {
          const raw = p.timeOfDay;
          const named = TIME_PRESET[String(raw)];
          const value = named !== undefined ? named : Number(raw);
          if (!Number.isFinite(value)) {
            return { error: "unknown timeOfDay: " + raw, allowed: Object.keys(TIME_PRESET) };
          }
          patch.time = Math.max(0, Math.min(100, value));
          // 自动昼夜循环会立刻覆盖手调的时间，所以调时间时顺手关掉它
          patch.autoCycle = false;
          applied.push("时间=" + raw);
        }
        if (p.sea !== null && p.sea !== undefined && p.sea !== "") {
          const v = Number(p.sea);
          if (!Number.isFinite(v)) return { error: "sea must be a number 0-100" };
          patch.sea = Math.max(0, Math.min(100, v));
          applied.push("海浪=" + patch.sea);
        }
        if (p.terrain) {
          const preset = TERRAIN_PRESET[String(p.terrain)];
          if (!preset) return { error: "unknown terrain: " + p.terrain, allowed: Object.keys(TERRAIN_PRESET) };
          Object.assign(patch, preset);
          applied.push("地形=" + p.terrain);
        }

        if (!Object.keys(patch).length) {
          return { error: "nothing to change; pass at least one of sky / timeOfDay / sea / terrain" };
        }
        // by="ai" —— 这条路本来就是为了让 AI 调参而留的（见 commitLive 的注释）。
        commitLive(patch, "ai");
        return { ok: true, applied, keys: Object.keys(patch) };
      }

      // 把当前天气/时间/海面读成一句人能听懂的话。
      // 温度滑杆 0..100 ↔ -20..40°C（见 tempAt），0°C 在位置 20。
      function readWorldNow() {
        try {
          const s = readSettings() || {};
          const tempC = -20 + 60 * (Number(s.tempPos) || 0) / 100;
          const humid = Number(s.humidPos) || 0;
          // 用和引擎同一套口径描述形态：冷了下雪，湿了下雨
          let shape = "无降水";
          if (humid >= 70) shape = tempC < 0 ? "雪" : "雨";
          else if (humid >= 45) shape = "阴";
          const hour = Math.round((Number(s.time) || 0) / 100 * 24);
          return {
            天气: shape,
            云量: Number(s.cloudAmount) || 0,
            温度: Math.round(tempC) + "°C",
            湿度: humid,
            雾: Number(s.fogPos) || 0,
            时间: String(hour).padStart(2, "0") + "点",
            昼夜自走: !!s.autoCycle,
            海面: Number(s.sea) || 0,
            方块: !!s.voxelVisible,
            海洋: !!s.seaVisible,
            草原: !!s.groundVisible,
          };
        } catch (error) {
          return { error: "read settings failed" };
        }
      }

      // ╔══════════════════════════════════════════════════════════════════╗
      // ║  游戏模块 · AI 接口 · 开始                                        ║
      // ║                                                                  ║
      // ║  区块一：AI 怎么读游戏、怎么操作游戏（applyGame，约 460 行）        ║
      // ║  区块二：游戏窗口的 UI 挂载（makeBomberman / GAMES，约 130 行）     ║
      // ║                                                                  ║
      // ║  改游戏只需要看这两个区块。搜索 "游戏模块" 可快速跳转。             ║
      // ║  游戏本体与策略在 static/games/，不在这里。                        ║
      // ╚══════════════════════════════════════════════════════════════════╝
      async function applyGame(p) {
        const act = String(p.act || "");

        // 原版暴露的是 __bomberSnapshot
        const hasSnapshot = typeof win.__bomberSnapshot === "function";
        const phaserGame = win.__bomberGame;

        // ╔══════════════════════════════════════════════════════════════════╗
        // ║  火力保底 —— 可玩性的地基                                         ║
        // ╚══════════════════════════════════════════════════════════════════╝
        //
        // 原版 ExplosionGroup._explosionLength 默认 0：炸弹**只炸自己脚下那一格**。
        // 后果不是「弱」，是「无解」：
        //   砖墙炸不开 → 门埋在砖下，永远露不出来 → 这一关根本通不了；
        //   敌人只有正好站在炸弹格里才会被炸到 → 一分也拿不到；
        //   而第 1 关地图上的道具是 BOMB_UP（加雷数，不加火力），连自救的路都堵死。
        //
        // 实测证据（本次改动前，第 1 关）：
        //   在 (5,5) 放雷、退到 (2,5) 等 3.5 秒 → 相邻格 (6,5) 的砖墙仍在；
        //   128 拍、96 格移动、15 颗雷 → 得分 0，砖墙一块没掉。
        //
        // 这里只做一件事：**当前火力为 0 时才补到 MIN_FIREPOWER 格**（经典起始火力 1 格）。
        // 吃过火力道具（fire-up 每颗 +1）之后完全不干预，进阶路线还是原来的。
        const MIN_FIREPOWER = 1;
        const bomberScene = () => {
          try { return phaserGame.scene.getScene("Game"); } catch (e) { return null; }
        };
        // 只在「为 0」时写，所以可以随便调；有过火力道具的局不会被拉回 1
        const ensureFirepower = (sc) => {
          const s = sc || bomberScene();
          try {
            const eg = s?._bombGroup?.explosionGroup;
            if (eg && !(eg.explosionLength > 0)) eg.explosionLength = MIN_FIREPOWER;
          } catch (e) { /* 读不到就放过，不能让读状态失败 */ }
          return s;
        };

        // 窗口没开就自己打开
        let windowOpen = false;
        try {
          windowOpen = typeof gameOpen === "boolean" ? gameOpen : !!(gameWin && gameWin.style.display !== "none");
        } catch (error) { windowOpen = false; }

        // 只有在「实例不存在」时才重新打开。
        // 之前是 !phaserGame || !windowOpen —— 每次调用都 openGame，
        // 把正在跑的游戏重建掉，所以永远停在「正在打开」，场景也一直重来。
        if (!phaserGame) {
          try {
            const def = (typeof GAMES !== "undefined" ? GAMES : []).find((x) => x.id === "bomberman");
            if (def && typeof openGame === "function") openGame(def);
          } catch (error) { /* 打不开就报错 */ }
          return {
            ok: false,
            opening: true,
            error: "炸弹人正在打开（Phaser 加载需要 2~3 秒）",
            hint: "过 3 秒再调 act=state。",
          };
        }

        // 窗口被关了但实例还在：只把窗口打开，不重建游戏
        if (!windowOpen) {
          try {
            if (typeof setGameOpen === "function") {
              gameTitle.textContent = "炸弹人";
              setGameOpen(true);
            }
          } catch (error) { /* ignore */ }
        }

        if (act === "state") {
          try {
            if (!hasSnapshot) {
              // 桥还没装上：游戏可能还停在主菜单
              const scenes = (phaserGame.scene?.getScenes?.(true) || [])
                .map((sc) => sc.sys?.settings?.key).join(",");
              return {
                ok: false,
                error: "状态桥还没就绪",
                currentScene: scenes || "(无活动场景)",
                hint: scenes.includes("MainMenu")
                  ? "游戏停在主菜单。用 act=start 进入关卡。"
                  : "等几秒再试；若一直如此，说明 Phaser 没启动。",
              };
            }
            // 读状态前先把火力保底补上：AI 第一眼看到的就该是「能炸开砖」的那个世界
            const scNow = ensureFirepower();
            let stateText = String(win.__bomberSnapshot());
            // 火力和雷上限是爆炸判定的两个根参数，原版状态文本里没有。
            // 补一行放在「══ 关卡 ══」之前：老解析器读到不认识的行走 else 分支，不受影响。
            try {
              const eg = scNow?._bombGroup?.explosionGroup;
              const bg = scNow?._bombGroup;
              if (eg && typeof eg.explosionLength === 'number') {
                const fp = eg.explosionLength;
                const mb = (bg && typeof bg.maxAmountBombs === 'number') ? bg.maxAmountBombs : '?';
                // 归一标注：让 AI 看到「这两个字段名的值一致、来自同一个源」，
                // 不再有「读 fire 还是 firepower 哪个对」的疑问。
                stateText = stateText.replace(
                  '══ 关卡 ══',
                  '  火力 ' + fp + ' 格   雷上限 ' + mb +
                  '\n  归一: fire=' + fp + ' firepower=' + fp + ' bombLimit=' + mb + ' maxBombs=' + mb + '\n══ 关卡 ══'
                );
              }
            } catch (e) { /* 补不上就用原文本 */ }
            // 决策依据：策略每拍可写 window.__bmDecision，state 末尾拼一行，
            // 让 AI 一眼看到「这一拍为什么这么决策」—— 这是迭代提速五倍的那个出口。
            if (typeof win.__bmDecision === 'string' && win.__bmDecision) {
              stateText += '\n  决策: ' + win.__bmDecision;
            }
            // 旁路探针：脚本 dump 任意诊断文本（如 st 的字段结构）写 window.__bmProbe，
            // 不走 dir，不会崩。这里原样带出，给蜗牛一个「看内部」的通道。
            if (typeof win.__bmProbe === 'string' && win.__bmProbe) {
              stateText += '\n  探针: ' + win.__bmProbe;
            }
            const out = { ok: true, text: stateText };
            // 有 bot 在跑就把它的日志带上 —— 一次调用就能看到「它在干什么」，
            // 不用再单独查一遍日志。
            if (win.__bomberBot && Array.isArray(win.__bomberBot.log)) {
              out.bot = { running: true, log: win.__bomberBot.log.slice(-10) };
            }
            return out;
          } catch (error) {
            return { error: "读状态失败: " + (error && error.message ? error.message : error) };
          }
        }

        // 进关卡：原版停在主菜单，要手动 start Game 场景
        if (act === "start") {
          try {
            const stage = Number(p.stage) || 1;
            // IGameInitialStage 的完整字段（少一个 MapManager 就会崩）：
            //   stage / lives / time / status / totalScore / stageScore / powerUps
            // status 用原版枚举的 'new'，powerUps 空数组表示没有任何道具
            phaserGame.scene.start("Game", {
              stage: stage,
              lives: 3,
              time: 200,
              status: "new",
              totalScore: 0,
              stageScore: 0,
              powerUps: [],
            });
            return { ok: true, note: "已请求进入第 " + stage + " 关，3 秒后再读 state" };
          } catch (error) {
            return { error: "进关失败: " + (error && error.message ? error.message : error) };
          }
        }

        // ═══ 浏览器内的游戏循环 ═══
        //
        // 之前每一步都靠我调工具：一次往返 2~5 秒，而游戏是 60fps。
        // 差 30 倍，那不叫玩游戏，叫打电话报坐标。
        //
        // 现在把循环搬进页面：每 120ms 跑一拍，自己在页面里决策和执行。
        // 我只负责「写策略」和「看结果」两次介入。

        const parseState = (text) => {
          const o = {
            col: 0, row: 0, px: 0, py: 0,
            dx: 0, dy: 0, aligned: true,   // 到格中心的偏差 + 是否对齐
            inDanger: false,               // 我是否在炸弹爆炸范围内
            canGo: [], blocked: [],        // 现在能往哪走（游戏算好的，不用读图猜）
            around: {},                    // 四个方向各是什么：空地/砖/门/道具/敌人/炸弹/界外
            facing: 'idle', speed: 0,
            // 火力 / 雷上限：同时给两套字段名，任何脚本读哪个都能拿到。
            //   fire     == firepower   （爆炸半径，格）
            //   bombLimit == maxBombs   （最多能同时放几颗雷）
            // 这样早前 scripts/ 那套（读 fire/bombLimit）和 ai/ 那套（读 firepower/maxBombs）
            // 都能跑，谁也不许再因为「字段名猜错」而拿到 undefined。
            fire: 0, firepower: 0, bombLimit: 0, maxBombs: 0,
            stage: 0, lives: 0, time: 0, stageScore: 0, totalScore: 0,
            powers: [], enemies: [], bombs: [], door: null, powerUp: null,
            grid: [],
          };
          const lines = String(text || '').split('\n');
          let inGrid = false;
          for (const raw of lines) {
            const l = raw.trimEnd();
            const m = l.match(/格子 \((\d+),(\d+)\)\s+像素 \((\d+),(\d+)\)/);
            if (m) { o.col = +m[1]; o.row = +m[2]; o.px = +m[3]; o.py = +m[4]; continue; }
            // ⚠ 带编号的行必须放在通用正则「之前」解析：
            //   敌人行里的 [速度30 奖励100] 会被下面的 `速度 (\d+)` 抢先匹配，
            //   导致敌人行被当成速度行吃掉，enemies 永远是 0（日志里的「敌0」）。
            //   炸弹行同理。所以这两条提到最前面。
            const en = l.match(/^\s*(\d+)\.\s+(\w+)\((\d+),(\d+)\)\s*朝(\S+)\s+(\S+)/);
            if (en) { o.enemies.push({ i: +en[1], kind: en[2], col: +en[3], row: +en[4], dir: en[5], moving: en[6] === '动' }); continue; }
            const bm = l.match(/^\s*(\d+)\.\s+\((\d+),(\d+)\)\s*剩余(\S+)/);
            if (bm) { o.bombs.push({ i: +bm[1], col: +bm[2], row: +bm[3], left: bm[4] }); continue; }
            const dz = l.match(/我在危险格:\s*(\S+)/);
            if (dz) { o.inDanger = dz[1] === '是'; continue; }
            // 周围: right(空地) left(砖) up(界外) down(道具)
            // 每个方向带类型，AI 一眼判断「走过去」还是「炸开」。
            const cg = l.match(/周围:\s*(.+)$/);
            if (cg) {
              o.around = {};
              o.canGo = [];
              o.blocked = [];
              cg[1].split(/\s+/).forEach((tok) => {
                const mm = tok.match(/^(\w+)\((.+)\)$/);
                if (!mm) return;
                const dir = mm[1], kind = mm[2];
                o.around[dir] = kind;
                const walkable = (kind === '空地' || kind === '道具' || kind === '门已开');
                if (walkable) o.canGo.push(dir); else o.blocked.push(dir);
              });
              continue;
            }
            // 偏差：到格中心的像素距离。dx/dy 决定会不会卡墙，aligned 是对齐判定。
            const dv = l.match(/偏差 \((-?\d+),(-?\d+)\)\s+(\S+)/);
            if (dv) { o.dx = +dv[1]; o.dy = +dv[2]; o.aligned = dv[3] === '已对齐'; continue; }
            const f = l.match(/朝向 (\S+)/);
            if (f) { o.facing = f[1]; continue; }
            const sp = l.match(/速度 (\d+)/);
            if (sp) { o.speed = +sp[1]; continue; }
            const fpw = l.match(/火力 (\d+) 格/);
            if (fpw) { o.firepower = +fpw[1]; o.fire = +fpw[1]; continue; }
            const mb = l.match(/雷上限 (\d+)/);
            if (mb) { o.maxBombs = +mb[1]; o.bombLimit = +mb[1]; continue; }
            const lv = l.match(/第 (\d+) 关\s+状态/);
            if (lv) { o.stage = +lv[1]; continue; }
            const li = l.match(/命 (\d+)\s+本关分数 (\d+)\s+总分 (\d+)/);
            if (li) { o.lives = +li[1]; o.stageScore = +li[2]; o.totalScore = +li[3]; continue; }
            const tm = l.match(/剩余时间 (\d+)/);
            if (tm) { o.time = +tm[1]; continue; }
            const pu = l.match(/道具: (.+)/);
            if (pu && o.powers.length === 0) { o.powers = pu[1] === '无' ? [] : pu[1].split(' '); continue; }
            const dd = l.match(/门 \((\d+),(\d+)\)\s+(\S+)/);
            if (dd) { o.door = { col: +dd[1], row: +dd[2], revealed: dd[3].includes('露出') }; continue; }
            const pd = l.match(/道具 \((\d+),(\d+)\)/);
            if (pd) { o.powerUp = { col: +pd[1], row: +pd[2] }; continue; }
            if (l.includes('地图 (') && l.includes('以我为中心')) { inGrid = true; continue; }
            if (inGrid) {
              const rowText = raw.replace(/^\s{2}/, '');
              if (rowText && /^[*bEo#█D\+X. ]+$/.test(rowText)) o.grid.push(rowText);
            }
          }
          return o;
        };

        const startBot = (name, tickMs) => {
          if (win.__bomberBot) win.__bomberBot.stop();
          const fn = win.__bomberDecide;
          if (typeof fn !== 'function') {
            return { error: '页面里没有策略函数 __bomberDecide' };
          }
          // 一拍 = 走一格。一格 533ms，所以间隔必须 ≥ 533，
          // 但也不能留太多余量：600ms 的话每格会多停 67ms，看起来就是走一格顿一下。
          // 550ms = 533ms 走路 + 17ms 换手，肉眼是连续的。
          const interval = Math.max(540, Math.min(1000, tickMs || 550));
          const log = [];
          let ticks = 0;
          let lastPos = '';
          // 上一拍的执行记录，每拍作为 st.last 交给策略 —— 这是「反馈层」
          let lastAction = { dir: null, bomb: false, moved: false, from: null, to: null, pos: null, stuckCount: 0, result: '' };
          // 死亡检测：比较相邻两拍的命数和关卡
          let prevLives = null;
          let prevStage = null;
          let idleTicks = 0;      // 策略连续返回 null 的拍数（僵住检测）

          // 开始一局采样：这局到底走了多少格、放了几颗炸弹、死了几次、得了多少分。
          // 采样器只读不写，不影响游戏行为。
          try {
            if (win.__bmSampler && typeof win.__bmSampler.begin === 'function') {
              win.__bmSampler.begin();
              win.__bmSampler.last = null;
            }
          } catch (e) { /* 采样器没加载也能跑 */ }

          const getSc = () => { try { return phaserGame.scene.getScene('Game'); } catch (e) { return null; } };

          // ═══ 控制方案 ═══
          //
          // 本地化改造后，Player 内部有 aiDirection 分支（见原版 Player.ts 的
          // addControlsListener）。外部只设一次方向，游戏主循环自己跑物理。
          //
          // 不再需要：推帧 / 劫持 scene.update / 模拟按键。
          // 那些是「改不了源码时」的绕行方案，现在源码在手，全部删掉。
          const DIR_KEYS = ['up', 'down', 'left', 'right'];
          win.__bmBotDir = null;

          const applyAction = (act2) => {
            const sc = getSc();
            const pl = sc?._player;
            if (!pl || !pl.body) return 'no-player';

            // 停止：交还键盘控制
            if (!act2) {
              win.__bmBotDir = null;
              try { pl.aiDirection = null; } catch (e) { /* 忽略 */ }
              return '停';
            }

            // 宽松取值：dir / direction / move 都认。
            const d = act2.dir || act2.direction || act2.move || null;
            if (!d) {
              return '不认:' + JSON.stringify(act2).slice(0, 60);
            }
            // 非法方向别崩：把它当探针记到 __bmProbe，让蜗牛能 dump 而不触发异常。
            // 之前蜗牛想 dump st 结构只能往 dir 塞非方向字符串，一塞就被当方向用、崩成
            // "Cannot read properties of undefined"。现在非法值走探针通道，不动角色。
            if (DIR_KEYS.indexOf(d) < 0) {
              try { win.__bmProbe = '非方向值被忽略: ' + String(d).slice(0, 200); } catch (e) { /* 忽略 */ }
              return '方向不认(已忽略):' + d;
            }

            // ═══ 放炸弹（先放，再走）═══
            //
            // 引信 3 秒，先放后撤才是正确的放雷姿势。
            // 坐标取 _lastTilePassedPosition（脚下这一格），不是 pl.x/pl.y（精灵左上角）。
            // 直接调 _bombGroup.putBomb：Player.addControlsListener 里方向命中就 return，
            // 「按住方向 + 放炸弹」在同一次 update 里永远走不到炸弹分支。
            let bombMsg = '';
            if (act2.bomb) {
              try {
                const bg = pl._bombGroup;
                const pos = pl._lastTilePassedPosition;
                if (bg && typeof bg.putBomb === 'function' && pos) {
                  const before = (bg.getChildren?.() || []).length;
                  bg.putBomb(pos.x, pos.y);
                  const after = (bg.getChildren?.() || []).length;
                  bombMsg = after > before ? ' 炸弹' : ' 炸弹被拒';
                } else bombMsg = ' 炸弹入口缺失';
              } catch (e) { bombMsg = ' 炸弹异常'; }
            }

            // ═══ 移动：纯速度模式，不硬拽 ═══
            //
            // aiDirection 是「持续方向」：设一次，角色就朝那个方向按 150px/s
            // 一路走下去，跨过多格，直到下一拍策略改方向。方向不变 = 连续平滑移动。
            //
            // 之前「一顿一顿」的真凶：每拍开头用 setPosition 把 body.center 硬拽到
            // 格心（最多瞬移 80px），再设速度 —— 每 550ms 瞬移一次，一跳一跳。
            // gotoCell 也不对：它一次只走一格（533ms），550ms 拍内到不了格心，
            // 下一拍 st.col（round 像素）已经跳变，于是重复设目标、来回。
            //
            // 正确做法：只在「转向」或「撞墙停半格」时才对齐，其余时间交给物理连续走。
            // 对齐只做最小修正（把人摆回最近的格心），不做跨格瞬移。
            const DIRMAP = { up: 'up', down: 'down', left: 'left', right: 'right' };

            // 转向时（方向变了）：先把人精确摆到最近的格心，否则斜着蹭出去会卡
            try {
              const b = pl.body;
              const cx = b.center.x, cy = b.center.y;
              const col = Math.round((cx - 60) / 80);
              const row = Math.round((cy - 120) / 80);
              const tx = 60 + col * 80, ty = 120 + row * 80;
              const dx = tx - cx, dy = ty - cy;
              // 只在「确实不在格心、且偏差不超过一格」时做一次最小对齐。
              // 超过一格说明正在跨格移动，不该打断（打断就是瞬移）。
              if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) &&
                  Math.abs(dx) <= 40 && Math.abs(dy) <= 40) {
                pl.setPosition(pl.x + dx, pl.y + dy);
                if (typeof b.updateFromGameObject === 'function') b.updateFromGameObject();
                b.velocity.x = 0; b.velocity.y = 0;
                try { pl._lastTilePassedPosition = { x: tx, y: ty }; } catch (e) { /* 忽略 */ }
              }
            } catch (e) { /* 对齐失败就照常走 */ }

            // 持续方向：交给游戏主循环，物理自己跨格
            pl.aiDirection = d;
            try {
              const ck = pl._controlsManager && pl._controlsManager.cursorKeys;
              if (ck) for (const k of DIR_KEYS) { if (ck[k]) ck[k].isDown = false; }
            } catch (e) { /* 忽略 */ }
            return d + bombMsg;
          };

          const timer = win.setInterval(() => {
            const sc = getSc();
            if (!sc || !win.__bomberSnapshot) return;
            // 每拍补一次火力保底（换关 / 死后重开都会重建场景，火力会回到 0）
            ensureFirepower(sc);
            let st;
            try { st = parseState(win.__bomberSnapshot()); }
            catch (e) { log.push('解析失败: ' + e.message); return; }

            // 逐帧采样：外部工具读一次要 2~5 秒，炸弹早爆了。
            // 采样必须在页面里每拍做，否则「判断通道」没有原料。
            try { if (win.__bmSampler && win.__bmSampler.running()) win.__bmSampler.tick(); } catch (e) { /* 采样失败不影响游戏 */ }

            if (st.lives <= 0) {
              log.push('游戏结束，分数 ' + st.totalScore);
              win.clearInterval(timer);
              win.__bomberBot = null;
              return;
            }

            // ═══ 死亡明说 ═══
            //
            // 这个游戏死掉会自动重开（命重置、关卡归零），
            // 光看「命 <= 0」永远抓不到。死有三个可观测信号：
            //   ① 命比上一拍少 —— 这一拍刚死、命 -1（最直接）
            //   ② 命比上一拍多 —— 死后重开、命恢复到满（重开信号）
            //   ③ 关卡比上一拍小 —— 死后重开、回到第 0 关（重开信号）
            //
            // 之前只认 ②③，漏了 ①：命 3→2 这个「还在掉、没重开」的瞬间不记录，导致死亡漏报。
            if (prevLives !== null && st.lives < prevLives) {
              const d = { died: true, at: (st.col + ',' + st.row), livesAfter: st.lives, stage: st.stage };
              win.__bmLastDeath = d;
              log.push('你死了 —— 命 ' + prevLives + ' → ' + st.lives + '，位置 ' + st.col + ',' + st.row);
            } else if (prevLives !== null && st.lives > prevLives) {
              const d = { died: true, at: (st.col + ',' + st.row), livesAfter: st.lives, stage: st.stage };
              win.__bmLastDeath = d;
              log.push('你死了 —— 重开第 ' + st.stage + ' 关，命恢复到 ' + st.lives);
            } else if (prevStage !== null && st.stage < prevStage) {
              const d = { died: true, at: (st.col + ',' + st.row), livesAfter: st.lives, stage: st.stage };
              win.__bmLastDeath = d;
              log.push('你死了 —— 重开第 ' + st.stage + ' 关');
            }
            prevLives = st.lives;
            prevStage = st.stage;

            let action = null;
            // ═══ 反馈层：把上一拍的执行结果交给策略 ═══
            // 之前最大的缺口：策略输出 down，但不知道 down 有没有生效，
            // 于是一直重复同一个失败的动作（实测 (3,0) 连按 4 次 down 不动）。
            st.last = lastAction;
            try { action = fn(st); }
            catch (e) {
              log.push('策略报错: ' + (e && e.message ? e.message : e));
              return;
            }

            // 策略返回 null = 这一拍什么都不做 = 僵住。
            // 不拦下来，但要记一笔 —— 否则「停了 7 拍」这种问题永远查不到。
            if (!action) {
              idleTicks += 1;
              if (idleTicks === 3 || idleTicks % 10 === 0) {
                // 带上策略自己留下的「为什么不动」—— 没有就明说「没解释」。
                const whyNull = (typeof win.__bmReason === 'string' && win.__bmReason)
                  ? win.__bmReason : '（策略没说为什么）';
                log.push('⚠ 策略连续 ' + idleTicks + ' 拍返回 null（僵住），位置 ' +
                         st.col + ',' + st.row + '，可走 ' + ((st.canGo || []).join('/') || '无') +
                         '，原因: ' + whyNull);
              }
            } else {
              idleTicks = 0;
            }

            const done = applyAction(action);
            ticks += 1;
            const pos = st.col + ',' + st.row;

            // 记录本拍动作，下一拍作为 st.last 交给策略
            const wantDir = action ? (action.dir || action.direction || action.move || null) : null;
            const moved = lastAction.pos !== null && lastAction.pos !== pos;
            lastAction = {
              dir: wantDir,
              bomb: !!(action && action.bomb),
              moved: moved,
              from: lastAction.pos,
              to: pos,
              pos: pos,
              stuckCount: moved ? 0 : (lastAction.stuckCount + 1),
              result: done,
            };

            if (ticks % 8 === 1 || pos !== lastPos) {
              // 策略的分支标注（plan/skill）和决策依据（reason）都打出来，
              // 让 AI 一眼看到「脚本在想什么」，不用靠动没动去反推。
              const branch = (action && action.plan) ? '[' + action.plan + ']'
                           : (action && action.skill) ? '[' + action.skill + ']' : '';
              const rsn = (typeof win.__bmReason === 'string' && win.__bmReason) ? ' ' + win.__bmReason : '';
              const prb = (typeof win.__bmProbe === 'string' && win.__bmProbe) ? ' 探针=' + win.__bmProbe : '';
              log.push(`t${ticks} (${st.col},${st.row}) 分${st.stageScore} 敌${st.enemies.length}${branch} -> ${done}${rsn}${prb}`);
              if (log.length > 80) log.shift();
            }
            lastPos = pos;
          }, interval);

          win.__bomberBot = {
            stop: () => {
              win.clearInterval(timer);
              // 停止时交还键盘控制，否则角色会沿最后一个方向一直走
              win.__bmBotDir = null;
              try {
                const sc = getSc();
                if (sc && sc._player) sc._player.aiDirection = null;
              } catch (e) { /* 场景可能已销毁 */ }
              // 停止时把这一局的采样摘要算出来 —— 这是「这局到底怎么样」的答案
              try {
                if (win.__bmSampler && win.__bmSampler.running()) {
                  win.__bmSampler.last = win.__bmSampler.summary();
                  log.push('摘要: ' + JSON.stringify(win.__bmSampler.last));
                }
              } catch (e) { log.push('摘要失败: ' + (e && e.message ? e.message : e)); }
              log.push('已停止');
            },
            log,
          };
          return { ok: true, note: '循环已在页面里跑起来，每 ' + interval + 'ms 一拍', log: log.slice(-3) };
        };

        if (act === 'runBot') {
          const name = p.name ? String(p.name) : 'inline';
          // files：逗号分隔按顺序加载多个脚本，最后一个必须挂 window.__bomberDecide。
          // 例：files="scripts/bm-engine.js,scripts/bm-skills.js,scripts/bomber-main.js"
          // 这样 engine/skills/bot 分层能真正落盘分开，不用全塞进一个文件。
          const files = p.files ? String(p.files) : '';

          // 元工具加载：采样器是「判断通道」的基础设施，跑策略前必须先就位。
          // 加载失败也继续（策略还能跑，只是没有分数），但要在日志里说清楚。
          const ensureSampler = () => new Promise((resolve) => {
            if (win.__bmSampler && win.__bmSampler.ready) { resolve(true); return; }
            const s = doc.createElement('script');
            s.src = '/dsh-weather-sandbox/games/harness/sampler.js?t=' + Date.now();
            s.onload = () => resolve(!!(win.__bmSampler && win.__bmSampler.ready));
            s.onerror = () => resolve(false);
            doc.head.appendChild(s);
          });

          const loadScript = (src) => new Promise((resolve) => {
            const tag = doc.createElement('script');
            tag.src = src;
            tag.onload = () => resolve(true);
            tag.onerror = () => resolve(false);
            doc.head.appendChild(tag);
          });

          // 默认 550ms：一格 533ms，留 17ms 换手。
          // 低于 533ms 人还没走到格心就被下一条指令打断，格子坐标永远不变（踩过的坑）。
          const tick = Number(p.tick) || 550;

          if (name === 'inline' && !files) return startBot('inline', tick);

          (async () => {
            const samplerOk = await ensureSampler();
            if (!samplerOk) {
              win.__bomberBot = { stop: () => {}, log: ['采样器加载失败 —— 这一局不会出分数'] };
            }

            // ═══ 加载顺序：底座 → 所有技能 → 策略 ═══
            //
            // 技能体系放在 bomberman/ai/ 下，因为它只服务这一款游戏。
            // 顺序不能乱：技能要用 base.js 里的函数，策略要用技能。
            //
            // 名字里带路径（含 '/'）就按原样加载，否则还是旧的 scripts/ 规则 ——
            // 这样老的 bot-v5.js 之类还能继续跑，不用一次性全改。
            const BASE = '/dsh-weather-sandbox/games/';
            const stamp = '?t=' + Date.now();
            const fail = (msg) => {
              const prev = win.__bomberBot;
              win.__bomberBot = { stop: () => {}, log: (prev ? prev.log : []).concat([msg]) };
            };

            // ═══ files 参数：逗号分隔，按顺序加载，最后一个挂 decide ═══
            if (files) {
              const list = files.split(',').map((s) => s.trim()).filter(Boolean);
              if (!list.length) { fail('files 为空'); return; }
              for (let i = 0; i < list.length; i++) {
                const rel = list[i];
                const src = (rel.indexOf('/') >= 0) ? (BASE + rel + stamp)
                                                   : ('/dsh-weather-sandbox/games/scripts/' + rel + stamp);
                const ok = await loadScript(src);
                if (!ok) { fail('加载失败[' + (i + 1) + '/' + list.length + ']: ' + rel); return; }
              }
              // 诊断：加载完先看三个窗口变量到底挂上没，别让 AI 猜为什么没 decide
              const diag = {
                BM: typeof win.BM,
                SKILLS: typeof win.SKILLS,
                decide: typeof win.__bomberDecide,
              };
              if (typeof win.__bomberDecide !== 'function') {
                fail('加载完但 __bomberDecide 未挂上; 诊断=' + JSON.stringify(diag) +
                     '; 已加载=' + list.join(','));
                return;
              }
              const r = startBot(list[list.length - 1], tick);
              if (r.error) {
                win.__bomberBot = { stop: () => {}, log: [(samplerOk ? '' : '采样器失败; ') + '启动失败: ' + r.error] };
              }
              return;
            }

            if (name.indexOf('/') >= 0) {
              // 1. 底座
              const okBase = await loadScript(BASE + 'bomberman/ai/engine/base.js' + stamp);
              if (!okBase) { fail('底座 engine/base.js 加载失败'); return; }

              // 2. 所有技能（按需加载，先扫一遍目录是不行的 —— 静态站没有目录列表，
              //    所以用一份显式清单。加新技能要在这里登记，否则不会被加载）
              const SKILLS = ['flee'];
              for (const s of SKILLS) {
                await loadScript(BASE + 'bomberman/ai/skills/' + s + '.js' + stamp);
              }

              // 3. 策略
              const ok = await loadScript(BASE + name + stamp);
              if (!ok) { fail('策略加载失败: ' + name); return; }
            } else {
              const ok = await loadScript('/dsh-weather-sandbox/games/scripts/' + name + stamp);
              if (!ok) { fail('策略脚本加载失败: ' + name); return; }
            }

            const r = startBot(name, tick);
            if (r.error) {
              win.__bomberBot = { stop: () => {}, log: [(samplerOk ? '' : '采样器失败; ') + '启动失败: ' + r.error] };
            }
          })();

          return { ok: true, note: '正在加载采样器 + 策略 ' + name };
        }

        if (act === 'stopBot') {
          if (win.__bomberBot) win.__bomberBot.stop();
          // 清掉上一策略留下的决策/原因是脏输出 —— 否则停 bot 后 state 仍显示旧脚本的「决策」行
          try { win.__bmDecision = ''; win.__bmReason = ''; } catch (e) { /* 忽略 */ }
          return { ok: true, note: '已停止' };
        }

        if (act === 'botLog') {
          return {
            ok: true,
            running: !!win.__bomberBot,
            log: win.__bomberBot ? win.__bomberBot.log.slice(-25) : [],
          };
        }

        // 读这一局的采样摘要 —— 「判断通道」的出口。
        // 有 last 就返回上次 stop 算好的；还在跑就现场取一份 peek。
        if (act === 'botSummary') {
          try {
            const s = win.__bmSampler;
            if (!s) return { ok: false, error: '采样器没加载' };
            // 脚本自己记的统计：如果脚本挂了 __bomberStats()（函数）或 __bomberStats（对象），
            // 也一起 dump 出来 —— 这是蜗牛闭环比分「炸中几个/白炸几个」的唯一通道。
            let scriptStats = null;
            try {
              if (typeof win.__bomberStats === 'function') scriptStats = win.__bomberStats();
              else if (win.__bomberStats && typeof win.__bomberStats === 'object') scriptStats = win.__bomberStats;
              else if (typeof win.__bmStats === 'function') scriptStats = win.__bmStats();
              else if (win.__bmStats && typeof win.__bmStats === 'object') scriptStats = win.__bmStats;
            } catch (e) { scriptStats = null; }
            const out = {
              ok: true,
              running: !!s.running(),
              summary: s.last || null,
              peek: s.running() ? s.peek() : null,
              scriptStats,
            };
            return out;
          } catch (e) {
            return { ok: false, error: '读摘要失败: ' + (e && e.message ? e.message : e) };
          }
        }

        // 原版在 update() 里读 cursorKeys.方向.isDown。
        // 所以这里直接改那个标志位 = 按住方向键，跑几帧再松开。
        // 不能用 kb.emit —— Phaser 的 keyboard 插件没有 emit。
        const KEYNAME = { up: "up", down: "down", left: "left", right: "right" };

        const getScene = () => {
          try {
            return phaserGame.scene.getScene("Game");
          } catch (e) { return null; }
        };

        // ═══ 走 N 格 ═══
        //
        // AI 思考的单位是「格」，不是「毫秒」。让它自己算按多久是错位的抽象
        // （跟人用摇杆走一步 和 让手柄左移 300ms 的区别一样）。
        // 所以这里给 AI 的接口是 tiles，内部把它翻译成按键时长。
        //
        // 实现要点：
        //   1. 时间戳必须递增。之前传 performance.now()，同一同步块里它几乎不变，
        //      Phaser 认为 delta≈0，推帧等于没推 —— 这就是「按 4 次才走一格」。
        //   2. 每帧都要重新置 isDown，原版 update 里会把它重置。
        //   3. 边走边数格子，走满 N 格立刻停（撞墙时提前结束，不会空耗时间）。
        const GRID_X0D = 60, GRID_Y0D = 120, GRID_STEPD = 80;
        const cellOf = (pl) => {
          try {
            const b = pl.body.center;
            return {
              col: Math.round((b.x - GRID_X0D) / GRID_STEPD),
              row: Math.round((b.y - GRID_Y0D) / GRID_STEPD),
            };
          } catch (e) { return null; }
        };

        // ═══ 移动 = 格子跳转，不走像素物理 ═══
        //
        // 这是被反复证明之后的最终方案。
        //
        // 走过的弯路（全部失败，都停在「人卡在格子里走不动」）：
        //   设 cursorKeys.isDown        → 输入系统不认
        //   劫持 scene.update 写 velocity → 像素不走
        //   推帧 + 写 velocity           → 能走，但每步偏半格
        //   走之前对齐到格中心            → 偏差 0 了还是 blocked
        //
        // 根因：**炸弹人本来就是格子游戏，不需要像素级物理。**
        // 玩家碰撞体 Y 方向零余量（setBodySize(w-5, h)），
        // 只要位置有任何一丝不对，身体就会同时挂住两个碰撞边界，四个方向全走不动。
        // 而在两格之间对齐，本质上是在和物理引擎的碰撞解算较劲 —— 永远会剩一点残差。
        //
        // 所以：直接按格子判定可走性，可走就把人放到目标格中心。
        // 一格一跳，不存在「之间」，也就永远卡不住。
        //
        // 玩法没有变：还是同样的格子、同样的速度感（我们把跳动做成短促的位移），
        // 碰到砖照样走不过去，炸弹照样炸得到。
        //
        // ⚠ 跳完之后必须同步 _lastTilePassedPosition，
        //   否则放炸弹会用旧坐标，炸弹放偏。
        const DIR_DXY = { right: [1, 0], left: [-1, 0], up: [0, -1], down: [0, 1] };

        // 从 state 文本里读当前格和地图，判断某格能不能走
        // 不用游戏内对象直接查，是因为 state 已经是可信的事实来源，
        // 而且它和 AI 看到的是同一份数据 —— 两边判断必须一致
        const canWalkCell = (st, col, row) => {
          const R = 4;
          const gy = row - (st.row - R), gx = col - (st.col - R);
          if (gy < 0 || gy >= st.grid.length) return false;
          const rowText = st.grid[gy];
          if (!rowText || gx < 0 || gx >= rowText.length) return false;
          const ch = rowText[gx];
          if (ch === '.' || ch === '+' || ch === '*') return true;
          if (ch === 'X') return false;                 // 炸弹：没吃穿弹道具就挡住
          if (ch === 'D') return !!st.doorRevealed;     // 门要露出才能走
          return false;                                  // '#' 砖  ' ' 越界  b/o/E 敌人
        };

        const snapToCell = (p, col, row) => {
          // 把 body.center 精确放到格中心：
          // reset 收的是精灵左上角，所以用「精灵位置 + 差值」的方式
          const tx = GRID_X0D + col * GRID_STEPD;
          const ty = GRID_Y0D + row * GRID_STEPD;
          const bc = p.body.center;
          p.setPosition(p.x + (tx - bc.x), p.y + (ty - bc.y));
          if (typeof p.body.updateFromGameObject === 'function') p.body.updateFromGameObject();
          p.body.velocity.x = 0;
          p.body.velocity.y = 0;
          // 同步「最后经过的格」，放炸弹要用它
          try { p._lastTilePassedPosition = { x: tx, y: ty }; } catch (e) { /* 忽略 */ }
        };
        // ═══ 移动 = 走格子（gotoCell）═══
        //
        // Player 内部有格子模式：设了 aiTarget 就朝那个格心插值移动，
        // 全程不写 velocity，所以物理不参与 —— 也就不存在「卡在两格之间」。
        //
        // 而且 gotoCell 会先查 MapManager.walkableGrid：
        // 不在表里的格子直接返回 false，**目标都设不上**。
        // 所以穿墙不是被事后拦住的，是入口就关着。
        //
        // 这里一次走一格，等它真的到位再走下一格。
        // 为什么不一口气设到底：中途可能撞到新情况（敌人、刚放下的雷），
        // 走一格看一次更稳，也方便回报「走到哪一格被挡住了」。
        // 等它真的走到位。
        //
        // ⚠ 不能只轮询 isMovingToCell —— 它在 gotoCell 刚设完那一刻，
        //   可能还没到第一帧 update，判定为 false，于是"以为到了"，
        //   结果一格都没走。要同时看位置有没有变。
        const waitUntilArrived = (p, targetCol, targetRow, maxMs) => new Promise((resolve) => {
          const t0 = Date.now();
          // ⚠ 用像素判定，不用格子号。
          // 格子号是 round 出来的：从 (3,3) 往 (3,4) 走，y 到 400 时
          // (400-120)/80 = 3.5 → round = 4，看起来"已经到了"，
          // 实际还差 40 像素在半路 —— 于是下一格立刻又设目标，人永远走不完整。
          const tx = 60 + targetCol * 80;
          const ty = 120 + targetRow * 80;
          const timer = win.setInterval(() => {
            let ok = false;
            try {
              const b = p.body.center;
              ok = Math.abs(b.x - tx) <= 2 && Math.abs(b.y - ty) <= 2;
            } catch (e) { ok = false; }
            if (ok) { win.clearInterval(timer); resolve(true); return; }
            if (Date.now() - t0 > maxMs) { win.clearInterval(timer); resolve(false); return; }
            // 不在走了、又没到目标 = 真的走不动了
            if (!p.isMovingToCell && Date.now() - t0 > 120) {
              win.clearInterval(timer);
              resolve(false);
            }
          }, 16);
        });

        const press = async (dir, tiles, st) => {
          const sc = getScene();
          const p = sc?._player;
          if (!p || !p.body) return { moved: 0, ok: false, reason: 'no-player' };
          if (typeof p.gotoCell !== 'function') {
            return { moved: 0, ok: false, reason: 'no-gotoCell' };
          }

          const want = Math.max(1, Math.round(tiles || 1));
          const dv = DIR_DXY[dir];
          if (!dv) return { moved: 0, ok: false, reason: 'bad-dir' };

          const start = cellOf(p);
          if (!start) return { moved: 0, ok: false, reason: 'no-cell' };
          const fromKey = start.col + ',' + start.row;

          let col = start.col, row = start.row;
          let moved = 0;
          let blockedAt = null;

          for (let i = 0; i < want; i++) {
            const nc = col + dv[0], nr = row + dv[1];
            // gotoCell 内部查可走表：返回 false 就是这一格去不了
            if (!p.gotoCell(nc, nr)) {
              blockedAt = nc + ',' + nr;
              break;
            }
            // 等它真的走到格心（一格 533ms，给 1.5 倍余量）
            const arrived = await waitUntilArrived(p, nc, nr, 1500);
            if (!arrived) {
              // 没走到（被打断、或者被顶住）
              blockedAt = nc + ',' + nr;
              p.clearAiTarget();
              break;
            }
            col = nc; row = nr; moved += 1;
          }

          const result = {
            moved,
            ok: true,
            from: fromKey,
            to: col + ',' + row,
          };
          if (moved < want) {
            result.blocked = true;
            result.reason = 'blocked';
            if (blockedAt) result.blockedAt = blockedAt;
          }
          return result;
        };

        // 原版放炸弹的链路（Player.ts:215）：
        //   _controlsManager.putBombControl.isDown -> _bombGroup.putBomb(x, y)
        // 注意两个坑：
        //   1. 键名是 putBombControl，不是 cursorKeys.x —— 之前这里找错地方，
        //      所以 pressFire 永远返回 false，放炸弹从来没成功过。
        //   2. Player.addControlsListener 里四个方向都在命中后 return，
        //      所以「按住方向 + 放炸弹」在同一次 update 里，炸弹那段根本执行不到。
        //      因此这里直接调 _bombGroup.putBomb()，它是带冷却校验的正式入口。
        const pressFire = () => {
          const sc = getScene();
          const p = sc?._player;
          if (!p) return 'no-player';
          const bg = p._bombGroup;
          const pos = p._lastTilePassedPosition;
          if (!bg || typeof bg.putBomb !== 'function' || !pos) {
            return 'no-bombgroup';
          }
          // 返回 true ≠ 真放成了：putBomb 内部 _canPutBomb 会拒绝。
          // 所以比对前后数量，把真实结果说出来，别让上层以为成功了。
          const before = (bg.getChildren?.() || []).length;
          try { bg.putBomb(pos.x, pos.y); }
          catch (e) { return 'putBomb 抛错: ' + (e && e.message ? e.message : e); }
          const after = (bg.getChildren?.() || []).length;
          if (after > before) return '炸弹';
          // 被拒了：诊断具体原因，别再让 AI 猜。
          const used = (typeof bg.getTotalUsed === 'function') ? bg.getTotalUsed() : null;
          const max = (typeof bg.maxAmountBombs === 'number') ? bg.maxAmountBombs : null;
          if (used !== null && max !== null && used >= max) {
            return '炸弹被拒:雷数到上限(' + used + '/' + max + ')';
          }
          // 冷却中：PUT_BOMB 计时器 repeatCount 还没走完（TIMER_GAME_ENUM.PUT_BOMB = 1）
          try {
            const t = bg._timers && bg._timers.get ? bg._timers.get(1) : null;
            if (t && t.repeatCount !== 0) {
              return '炸弹被拒:放雷冷却中';
            }
          } catch (e) { /* _timers 读不到就算了，走下一项 */ }
          // 位置被占（有别的雷/墙/敌人）
          try {
            const wm = bg._wallBuilderManager;
            if (wm && typeof wm.isPositionFree === 'function' && !wm.isPositionFree(pos.x, pos.y)) {
              return '炸弹被拒:该格已被占(' + pos.x + ',' + pos.y + ')';
            }
          } catch (e) { /* 读不到就只知道「被拒」，说不出为什么 */ }
          return '炸弹被拒(' + pos.x + ',' + pos.y + ') used=' + (used === null ? '?' : used) +
            ' max=' + (max === null ? '?' : max);
        };

        if (act === "do") {
          const mv = p.move ? String(p.move) : "";
          const fire = !!p.fire;
          // tiles：走几格（默认 1）。这是 AI 思考的单位。
          // 兼容旧参数：hold/ms 换算成格数（一格 533ms）。
          let tiles = Number(p.tiles);
          if (!tiles && (p.hold || p.ms)) {
            tiles = Math.round(Number(p.hold || p.ms) / 533) || 1;
          }
          if (!tiles) tiles = 1;
          tiles = Math.max(1, Math.min(20, tiles));

          if (!mv && !fire) return { error: "act=do 需要 move 或 fire" };

          // 走格子跳转需要知道地图，所以先取一份状态
          let dst = null;
          try {
            if (typeof win.__bomberSnapshot === 'function') {
              dst = parseState(win.__bomberSnapshot());
            }
          } catch (e) { dst = null; }

          const out = { ok: true };
          if (mv) {
            if (!dst) {
              out.ok = false;
              out.reason = 'no-state';
              out.did = '读不到状态，无法移动';
            } else {
              const r = await press(mv, tiles, dst);
              out.moved = r.moved;
              out.from = r.from;
              out.to = r.to;
              if (r.blockedAt) out.blockedAt = r.blockedAt;
              if (r.moved < tiles) {
                out.blocked = true;
                out.reason = 'blocked';
                out.did = "走了 " + r.moved + "/" + tiles + " 格（被挡）";
                out.hint = "被挡住的是 " + (r.blockedAt || '?') + "，换方向或先炸开";
              } else {
                out.did = "走了 " + r.moved + " 格";
              }
            }
          }
          if (fire) {
            out.bomb = pressFire();
            out.did = (out.did ? out.did + "，" : "") + out.bomb;
          }
          return out;
        }

        // ═══ act="pad"：游戏手柄 ═══
        //
        // 这是给 AI 的「操作层」，不是「命令层」。
        //
        // 区别在哪：
        //   命令层（do/tiles）：走 3 格 → 底层必须精确走满 3 格，走 2.9 格就报 blocked
        //                      容错极低，AI 一直在跟「严格判定」搏斗
        //   手柄  （pad）：    按住 right → 角色像人按着一样自己走
        //                      AI 什么时候松开、什么时候读位置，自己决定
        //
        // 人不会「精确走到格心」，人是按住键、松手、看走到哪了。
        // 所以这个手柄也不做任何「精确到位」的假设。
        //
        // 四个动作：
        //   hold(dir)         按住某方向（保持到下一次指令）
        //   release()         全松
        //   press('bomb')     按一下炸弹（瞬时）
        //   state()           读手柄状态 + 人物真实位置
        if (act === 'pad') {
          const cmd = String(p.cmd || '');
          const sc2 = getScene();
          const pl2 = sc2?._player;
          if (!pl2 || !pl2.body) return { ok: false, error: 'no-player' };

          const readPos = () => {
            try {
              const b = pl2.body.center;
              const c = Math.round((b.x - 60) / 80);
              const r = Math.round((b.y - 120) / 80);
              return {
                px: Math.round(b.x), py: Math.round(b.y),
                col: c, row: r,
                dx: Math.round(b.x - (60 + c * 80)),
                dy: Math.round(b.y - (120 + r * 80)),
              };
            } catch (e) { return null; }
          };

          if (cmd === 'hold') {
            const dir = String(p.dir || '');
            if (['up', 'down', 'left', 'right'].indexOf(dir) < 0) {
              return { ok: false, error: 'hold 需要 dir = up/down/left/right' };
            }
            try { pl2.aiDirection = dir; } catch (e) { return { ok: false, error: 'set-failed' }; }
            win.__bmPadDir = dir;
            return { ok: true, holding: dir, pos: readPos() };
          }

          if (cmd === 'release') {
            try { pl2.aiDirection = null; } catch (e) { /* 忽略 */ }
            try { pl2.body.velocity.set(0, 0); } catch (e) { /* 忽略 */ }
            win.__bmPadDir = null;
            return { ok: true, holding: null, pos: readPos() };
          }

          if (cmd === 'press') {
            const btn = String(p.button || p.btn || 'bomb');
            if (btn === 'bomb') {
              return { ok: true, pressed: 'bomb', result: pressFire(), pos: readPos() };
            }
            return { ok: false, error: '不认识的按钮: ' + btn + '（目前只有 bomb）' };
          }

          if (cmd === 'state') {
            return {
              ok: true,
              holding: win.__bmPadDir || null,
              pos: readPos(),
              movingToCell: !!pl2.isMovingToCell,
            };
          }

          return {
            ok: false,
            error: '不认识的 pad 命令: ' + cmd,
            allowed: ['hold', 'release', 'press', 'state'],
          };
        }

        // ═══ act="combo"：一次调用执行一串动作 ═══
        //
        // 为什么需要：一次工具往返要几秒，而放雷后必须在 3 秒内跑出爆炸范围。
        // 「放雷」和「跑」如果分成两次调用，中间那个往返就把逃命窗口吃掉了。
        // 所以必须能把一串动作一口气发出去。
        //
        // 支持的动作：
        //   "move:up|down|left|right"   走一格
        //   "move:right*3"              连走 3 格
        //   "bomb"                      放一颗雷
        //   "explode"                   引爆
        //   "wait:MS"                   等
        //
        // 任一动作失败（比如被墙挡住）就停止后面的，并把已经做完的回报出来 ——
        // 不静默吞掉，否则 AI 会以为整套动作都执行了。
        if (act === 'combo') {
          const steps = Array.isArray(p.moves) ? p.moves : [];
          if (!steps.length) return { ok: false, error: 'combo 需要 moves 数组' };

          const done = [];
          const results = [];
          let stoppedAt = null;

          for (let i = 0; i < steps.length; i++) {
            const step = String(steps[i] || '').trim();

            // move:dir 或 move:dir*N
            const mv = step.match(/^move:(up|down|left|right)(?:\*(\d+))?$/);
            if (mv) {
              const dir = mv[1];
              const n = mv[2] ? Math.max(1, Math.min(20, +mv[2])) : 1;
              let st2 = null;
              try { if (typeof win.__bomberSnapshot === 'function') st2 = parseState(win.__bomberSnapshot()); } catch (e) { st2 = null; }
              if (!st2) { stoppedAt = step; results.push({ step, ok: false, reason: 'no-state' }); break; }
              const r = await press(dir, n, st2);
              results.push({ step, moved: r.moved, to: r.to, blockedAt: r.blockedAt });
              if (r.moved > 0) done.push(dir + 'x' + r.moved);
              if (r.moved < n) { stoppedAt = step; break; }
              continue;
            }

            if (step === 'bomb') {
              const b = pressFire();
              results.push({ step, bomb: b });
              done.push('bomb');
              continue;
            }

            if (step === 'explode') {
              let ok = false;
              try {
                const sc2 = getScene();
                const bg2 = sc2?._player?._bombGroup;
                if (bg2 && typeof bg2.exploitNextBomb === 'function') { bg2.exploitNextBomb(); ok = true; }
              } catch (e) { ok = false; }
              results.push({ step, ok });
              done.push('explode');
              continue;
            }

            const wt = step.match(/^wait:(\d+)$/);
            if (wt) {
              const ms = Math.min(5000, +wt[1]);
              await new Promise((resolve) => win.setTimeout(resolve, ms));
              results.push({ step, waited: ms });
              done.push('wait');
              continue;
            }

            // 不认识的步骤：停下来，别猜
            stoppedAt = step;
            results.push({ step, ok: false, reason: 'unknown-step' });
            break;
          }

          const out = { ok: true, did: done.join(' → ') || '没执行', results };
          if (stoppedAt) {
            out.stopped = true;
            out.stoppedAt = stoppedAt;
            out.note = '到「' + stoppedAt + '」停下了，后面的没执行';
          }
          return out;
        }

        return {
          error: "未知动作: " + act,
          allowed: ["state", "start", "do"],
          note: "原版游戏没有 combo/bombThenRun —— 它的操控是键盘持续输入，不是逐步指令。",
        };
      }
      // ╔══════════════════════════════════════════════════════════════════╗
      // ║  游戏模块 · AI 接口 · 区块一结束                                  ║
      // ╚══════════════════════════════════════════════════════════════════╝

      // 执行一条来自 AI 的命令。返回结构化结果（会原样回给 AI）。
      function runAiCommand(cmd) {
        const vp = win.__voxelPass
        const op = cmd.op
        const p = cmd.payload || {}

        // 天气/日月/海面不依赖方块引擎 —— 没开「方块大陆」也能下雨。
        // 这个分支放在 vp 守卫之前，其余指令再要求引擎就绪。
        if (op === "world") return applyWorld(p)

        // 坦克大战：AI 的读和写都走这里。
        // 不依赖方块引擎，所以放在 vp 守卫之前 —— 坦克游戏和方块大陆是两回事。
        if (op === "game") return applyGame(p)

        // query 也要放行：问「现在什么天气」不该要求先开方块大陆。
        if (op === "query" && !vp) return { world: readWorldNow(), engine: { ready: false } }

        if (!vp) return { error: "voxel engine not ready (open the voxel continent first)" }

        if (op === "build") {
          const text = String(p.commands || p.text || "")
          if (!text.trim()) return { error: "empty commands" }
          // saveAs：建完自动存图纸。去重/版本/命名/清理全在引擎侧做，
          // AI 只决定「存不存」这一件事。
          const saveAs = p.saveAs ? String(p.saveAs) : null
          const r = vp.submitAI(text, p.buildId || "ai", saveAs, undefined, p.预演 !== false)
          if (!r) return { error: "build failed" }
          // 【预演没通过：一块都没建，把原因原样带回去】
          // 这是最省的一次失败——不用拆、不用重写、不用等生长。
          if (r.ok === false && r.问题) {
            return { ok: false, 拒绝: r.拒绝, 问题: r.问题, 提示: r.提示 }
          }
          if (!r.ok) return { error: "parse failed", details: r.errors }
          if (typeof startAiProgress === "function") startAiProgress()
          // 只给有信息量的字段：空 errors、byType（指令是调用方写的，它知道）都不给。
          // id/at/size 能让调用方建完直接拿到结果，省掉一次 voxel_query。
          return {
            id: r.id,
            total: r.total,
            ...(r.at ? { at: r.at, size: r.size } : {}),
            ...(r.cuts ? { cuts: r.cuts } : {}),
            ...(r.warning ? { warning: r.warning } : {}),
            ...(r.errors && r.errors.length ? { errors: r.errors } : {}),
          }
        }

        if (op === "demolish") {
          const which = String(p.which || "all")
          if (which === "all") {
            const r = vp.demolishAll()
            refreshVoxelHud()
            return { mode: "all", ...r }
          }
          // 按 buildId 拆一栋
          const r = vp.demolishBuilding(String(p.id || ""))
          refreshVoxelHud()
          return { mode: "building", ...(r || {}) }
        }

        // ===== 只回结论的查询类（不搬坐标，成本与规模无关）=====
        if (op === "analyze") {
          if (typeof vp.analyzeBuilding !== "function") return { error: "analyze not available" }
          const r = vp.analyzeBuilding(String(p.id || ""), { 项: p.项 || null })
          if (!r) return { error: "no such building: " + String(p.id || "") }
          return r
        }

        if (op === "delta") {
          if (typeof vp.takeDelta !== "function") return { error: "delta not available" }
          // 拉取式：看完就清空。没有变化时返回 {}（极简）
          return vp.takeDelta() || {}
        }

        if (op === "sites") {
          if (typeof vp.findSites !== "function") return { error: "findSites not available" }
          return vp.findSites({
            宽: p.宽 || p.w, 深: p.深 || p.d,
            间距: p.间距, 数量: p.数量,
          })
        }

        if (op === "solve") {
          if (typeof vp.solvePlacement !== "function") return { error: "solvePlacement not available" }
          const r = vp.solvePlacement({
            名字: p.名字 || p.name, 宽: p.宽, 高: p.高, 深: p.深,
            在X: p.在X, 在Z: p.在Z, 间距: p.间距, buildId: p.buildId,
          })
          if (r && r.ok && r.放下) refreshVoxelHud()
          return r
        }

        if (op === "similar") {
          if (typeof vp.similarTo !== "function") return { error: "similarTo not available" }
          return vp.similarTo(p.目标 || p.target || { 宽: p.宽, 高: p.高, 深: p.深 }, { 数量: p.数量, 阈值: p.阈值 })
        }

        if (op === "block") {
          if (typeof vp.buildBlock !== "function") return { error: "buildBlock not available" }
          const r = vp.buildBlock(p || {})
          if (typeof startAiProgress === "function") startAiProgress()
          refreshVoxelHud()
          return r
        }

        if (op === "district") {
          if (typeof vp.buildDistrict !== "function") return { error: "buildDistrict not available" }
          const r = vp.buildDistrict(p || {})
          if (typeof startAiProgress === "function") startAiProgress()
          refreshVoxelHud()
          return r
        }

        if (op === "cost") {
          if (typeof vp.costLedger !== "function") return { error: "costLedger not available" }
          return vp.costLedger({ 数量: p.数量 })
        }

        if (op === "advise") {
          if (typeof vp.advise !== "function") return { error: "advise not available" }
          return vp.advise()
        }

        if (op === "query") {
          const s = vp.stats ? vp.stats() : null
          // 砖库存和宏目录默认都不返回（各自占 ~700 / ~400 token），
          // 但【必须把两个开关都转发下去】——
          // 早先这里只传了 withBricks，漏了 withMacros，于是 voxel_query
          // 的 macros 字段永远是空数组，工具参数形同虚设（实测踩过）。
          const w = vp.allWarehouses
            ? vp.allWarehouses({ withBricks: p.withBricks === true, withMacros: p.withMacros === true })
            : null
          // 【必须带上建筑列表】
          // 没有它，AI 想转某栋楼时不知道 id 是什么 ——
          // 只能瞎猜，或者让用户去界面上看。那等于这个能力对 AI 不存在。
          const buildings = vp.listBuildingRots ? vp.listBuildingRots() : []
          // 【必须带上引擎自身的状态】
          // 没有它，「世界是空的」和「世界有东西但没画出来」分不开 ——
          // 前者是数据问题，后者是开关或渲染问题，修法完全不同。
          return {
            stats: s,
            warehouses: w,
            ai: vp.aiStatus ? vp.aiStatus() : null,
            buildings,
            engine: {
              ready: !!vp.ready,
              visible: !!vp.visible,
              parts: vp.getParts ? vp.getParts() : null,
            },
            // 天气/日月/海面：鱼要能回答「现在什么天气」，否则它只能猜。
            world: readWorldNow(),
          }
        }

        if (op === "place") {
          // 【四个参数都要传下去】早先只传了 name，坐标和缩放全丢，
          // 于是 place 永远放回原处、也没法放大（实测：图纸放不出来）。
          const r = vp.placeBlueprint(
            String(p.name || ""),
            Number.isInteger(p.在X) ? p.在X : undefined,
            Number.isInteger(p.在Y) ? p.在Y : undefined,
            Number.isInteger(p.在Z) ? p.在Z : undefined,
            p.buildId || null,
            Number.isFinite(p.缩放) ? p.缩放 : 1,
          )
          refreshVoxelHud()
          return r ? { placed: r } : { error: "cannot place (occupied or out of bounds)" }
        }

        if (op === "macroRun") {
          // 新版 macro 支持参数覆盖：p.params 会盖掉宏的默认参数，
          // 同一个宏就能建到不同位置（补丁 7 的「共享宏原语」）。
          const r = vp.macros && vp.macros.run
            ? vp.macros.run(String(p.name || ""), p.params || null, p.buildId || null)
            : null
          if (!r) return { error: "macro not found" }
          if (r.ok === false) return { error: r.error, need: r.need, known: r.known }
          if (typeof startAiProgress === "function") startAiProgress()
          // 不把参数和描述原样回传（AI 刚传过），只给结果。
          return {
            id: r.id,
            total: r.total,
            ...(r.at ? { at: r.at, size: r.size } : {}),
            ...(r.cuts ? { cuts: r.cuts } : {}),
                        ...(r.warning ? { warning: r.warning } : {}),
            ...(r.errors && r.errors.length ? { errors: r.errors } : {}),
          }
        }

        if (op === "resize") {
          // 等比缩放一栋建筑（三个轴同一个比例）。
          // 用途：先用大尺寸打印拿到高细节，再缩小摆进场景 ——
          // 缩小用众数合并，不是取平均，所以边缘的描边不会被混成中间色。
          const id = String(p.id || "")
          if (!id) return { error: "id required" }
          if (typeof vp.resizeBuilding !== "function") return { error: "resize not available" }
          const r = vp.resizeBuilding(id, p.factor)
          refreshVoxelHud()
          return r || { error: "resize failed" }
        }

        if (op === "mirror") {
          const id = String(p.id || "")
          if (!id) return { error: "id required" }
          if (typeof vp.mirrorBuilding !== "function") return { error: "mirror not available" }
          // side：镜面立在包围盒哪条边上。"+" 默认（往 +X/+Z 补），"-" 往另一边补。
          const r = vp.mirrorBuilding(id, String(p.axis || "x"), p.side === "-" ? "-" : "+")
          refreshVoxelHud()
          return r || { error: "mirror failed" }
        }

        if (op === "readBuilding") {
          // 读一栋建筑的方块清单（局部坐标 + 打包值）。
          // AI 需要照着某栋楼重新生成、或者算它到底占多大时用。
          const id = String(p.id || "")
          if (!id) return { error: "id required" }
          if (typeof vp.readBuilding !== "function") return { error: "readBuilding not available" }
          return vp.readBuilding(id) || { error: "no such building" }
        }

        if (op === "merge") {
          // 固化：把多个零散建筑合成一个整体，可选同时存图纸。
          // 合并后它们共享一个 buildId —— 拖、转、拆存图纸都按整栋算。
          const ids = Array.isArray(p.ids) ? p.ids : (p.id ? [p.id] : null)
          if (!ids || !ids.length) return { error: "ids required" }
          const r = vp.mergeBuildings
            ? vp.mergeBuildings(ids, p.targetId || null, p.saveName || null)
            : null
          return r || { error: "merge not available" }
        }

        if (op === "blueprintRemove") {
          // 删一张图纸。AI 建完试作品、或者图纸仓库堆了一堆废料时用。
          // 不给 name 就删全部（dangerous，要显式传 all:true）。
          const nm = String(p.name || "")
          if (p.all === true || nm === "all") {
            const list = vp.listBlueprints ? vp.listBlueprints() : []
            let n = 0
            for (const b of list) if (vp.removeBlueprint(b.name)) n++
            return { removed: n, names: list.map((b) => b.name) }
          }
          if (!nm) return { error: "name required (or pass all:true to clear)" }
          const ok = vp.removeBlueprint ? vp.removeBlueprint(nm) : false
          return { removed: ok ? 1 : 0, name: nm }
        }

        if (op === "macroRemove") {
          // 删一个宏。保存时中文编码出问题的残留、或者过时的宏，需要能清掉。
          const nm = String(p.name || "")
          if (!nm) return { error: "name required" }
          const ok = vp.macros && vp.macros.remove ? vp.macros.remove(nm) : false
          return { removed: ok, name: nm }
        }

        if (op === "macroSave") {
          // 签名升级：save(name, template, params, desc)
          // template 里用 {参数名} 占位，params 给默认值。
          const r = vp.macros && vp.macros.save
            ? vp.macros.save(p.name, p.template || p.text, p.params || {}, p.desc || "")
            : null
          return r && r.error ? { error: r.error, details: r.errors } : { saved: r }
        }

        if (op === "reset") {
          const n = vp.resetWorld ? vp.resetWorld() : null
          refreshVoxelHud()
          return { reset: n }
        }

        if (op === "scene") {
          // 跑内置场景（pavilion / boat），并且【逐帧生长】。
          //
          // 【为什么要走这条而不是我手写 box 指令】
          // buildPavilion() 用的是相对中心的偏移量，格子精度一变它自己就适配。
          // 我手写 box 时得把每个坐标按新格数翻倍 —— 算了两次都算错，
          // 形状是歪的、块数也不对。让函数自己算，就不会有这个问题。
          //
          // 【怎么做到逐帧】
          // 这些函数是直接 setVoxel 一次摆完的。所以：
          //   1. 先在引擎里把坐标「算成列表」（不落地）
          //   2. 列表进 AI 队列
          //   3. pumpAI 每帧放 PER_FRAME 块
          const name = String(p.name || 'pavilion')
          const w = vp.world()
          const cx = Number.isFinite(p.x) ? Math.trunc(p.x) : Math.floor(w.gridX / 2)
          const cz = Number.isFinite(p.z) ? Math.trunc(p.z) : Math.floor(w.gridZ / 2)
          if (typeof vp.scenePlan !== 'function') {
            return { error: "engine update needed: scenePlan() not available yet" }
          }
          const r = vp.scenePlan(name, cx, cz)
          if (!r) return { error: "unknown scene: " + name + " (use pavilion or boat)" }
          if (!r.ok) return { error: r.error || "scene plan failed" }
          if (typeof startAiProgress === "function") startAiProgress()
          return { scene: name, at: [cx, cz], commands: r.commands, total: r.total }
        }

        if (op === "rotate") {
          // 只转建筑，不动世界。90° 吸附。
          const bid = String(p.building || "")
          if (!bid) return { error: "building id required" }
          if (!vp.setBuildingRot) return { error: "engine update needed: setBuildingRot()" }
          const r = vp.setBuildingRot(bid, Number(p.degrees))
          if (!r || !r.ok) return { error: (r && r.error) || "rotate failed" }
          return r
        }

        if (op === "move") {
          // 平移一栋建筑。只动这一栋，世界和别的建筑不动。
          const bid = String(p.building || "")
          if (!bid) return { error: "building id required" }
          const dx = Number(p.dx) || 0
          const dz = Number(p.dz) || 0
          if (p.check) {
            if (!vp.canMoveBuilding) return { error: "engine update needed: canMoveBuilding()" }
            return vp.canMoveBuilding(bid, dx, dz)
          }
          if (!vp.setBuildingOffset) return { error: "engine update needed: setBuildingOffset()" }
          const r = vp.setBuildingOffset(bid, dx, dz)
          if (!r || !r.ok) return { error: (r && r.error) || "move failed", details: r }
          return r
        }

        if (op === "catalog") {
          // 封装仓库目录。
          //   name 给了 → 只返回这一个的完整信息（省 token）
          //   没给     → 返回目录：名字 + 说明 + 参数名，不带模板
          // 模板动辄几百字符，一上来全拉会把会话预算吃光，所以分级。
          const name = p.name ? String(p.name) : null
          if (name) {
            const d = vp.macros && vp.macros.detail ? vp.macros.detail(name) : null
            if (!d) return { error: "macro not found: " + name }
            return { macro: d }
          }
          const macros = vp.macros && vp.macros.list ? vp.macros.list(p.detail === true) : []
          const w = vp.allWarehouses ? vp.allWarehouses() : null
          const blueprints = w && Array.isArray(w.blueprints)
            ? w.blueprints.map((b) => ({ name: b.name, blocks: b.count, size: b.size }))
            : []
          return { macros, blueprints }
        }

        if (op === "rate") {
          // 生长速度：每帧放多少块。
          // 60fps 下：每帧 2 块 = 120 块/秒（看得清一块块垒）
          //          每帧 60 块 = 3600 块/秒（现在，几乎瞬间）
          // 返回改完的值，方便确认真的改了。
          const n = Number(p.perFrame)
          if (!Number.isFinite(n) || n <= 0) return { error: "perFrame must be a positive number" }
          const applied = vp.setAiRate ? vp.setAiRate(n) : null
          return { perFrame: applied, blocksPerSecond: applied ? applied * 60 : null }
        }

        if (op === "listBuildings") {
          const s = vp.stats ? vp.stats() : null
          return { buildings: s ? s.buildings : 0 }
        }

        return { error: "unknown op: " + op }
      }

      // 开场：启动轮询。
      // 【不在加载时立刻开】—— 第一版就是这里出了问题：
      // 插件一装就每 400ms 打一次 GET，通道 404 的时候浏览器被刷满，
      // 整个页面卡住，用户看到的是「几个界面都显示不出来」。
      // 现在：延迟 2 秒启动，而且失败会退让（见 aiChannelTick）。
      try {
        scheduleAiPoll(2000)
      } catch (error) { /* 定时器不可用就算了 */ }

      function restorePageBackground() {
        if (glassSaved === null) return;
        for (const entry of glassSaved) {
          if (entry.value) entry.element.style.setProperty("background", entry.value, entry.priority);
          else entry.element.style.removeProperty("background");
        }
      }

      function clearGlass() {
        glass.textContent = "";
        restorePageBackground();
        glassSaved = null;
      }

      let oceanStarted = false;
      let oceanScript = null;
      let oceanRun = 0;

      function oceanParams(settings) {
        return new URLSearchParams({
          sea: String(settings.sea),
          t: String(settings.time),
          // auto="1" = 自动昼夜开；"0" = 手动锁定
          auto: settings.autoCycle ? "1" : "0",
          // 时间流逝倍率，引擎按它统一缩放所有自走动画
          timeScale: String(timeScaleAt(settings.timeScale)),
          skin: "1",
        });
      }

      function postOcean(settings) {
        // ⚠ 自动模式下绝不推 t。
        // daylight 归引擎的循环管；这里推一次就会把循环刚算出的值覆盖回滑杆存的旧值。
        // 而 paint() 会因改设置 / 主题变化 / 窗口 resize 被频繁调用 —— 推 t 等于每帧清零，
        // 循环看起来就是「从没动过」（这个 bug 查了很久）。
        const patch = {
          sea: settings.sea,
          auto: settings.autoCycle,
          // 时间流逝倍率：引擎用它统一缩放所有自走动画（太阳月亮星空、海浪、云）。
          timeScale: timeScaleAt(settings.timeScale),
        };
        if (!settings.autoCycle) patch.t = settings.time;
        // 直连不需要等 oceanStarted：引擎脚本一加载完就会挂上 __ossSeaSet。
        if (typeof win.__ossSeaSet === "function") {
          win.__ossSeaSet(patch);
          return;
        }
        if (!oceanStarted) return;
        // 兜底：引擎还没挂上直连接口时走消息
        const event = new MessageEvent("message", {
          data: { type: "oss-set", sea: patch.sea, t: patch.t, auto: patch.auto },
          origin: win.location.origin,
        });
        // source 是原型上的 getter，只写 value 会把它挡住，必须定义 getter。
        Object.defineProperty(event, "source", { get() { return win; }, configurable: true });
        win.__ossDispatch = true;
        try {
          win.dispatchEvent(event);
        } finally {
          win.__ossDispatch = false;
        }
      }

      const onOceanMessage = (event) => {
        if (win.__ossDispatch) return;
        const data = event.data;
        if (!data || typeof data.type !== "string") return;
        if (data.type === "oss-ready") {
          oceanState = "ok";
          render(readSettings());
        } else if (data.type === "oss-failed") {
          oceanState = "failed";
          try {
            clearGlass();
          } catch (error) {
            console.warn("[Open Sea Shelter] glass restore failed", error);
          }
          render(readSettings());
        }
      };
      win.addEventListener("message", onOceanMessage);

      function startOcean(settings) {
        if (oceanStarted) return;
        oceanStarted = true;
        // 每次重新启动都重建 <script>：上一次 stopOcean() 可能已经把旧的摘掉了。
        // 参数必须在插入前写好，引擎是同步执行的（async=false），会立刻读 window.__ossParams。
        if (oceanScript && oceanScript.parentNode) oceanScript.parentNode.removeChild(oceanScript);
        // 方块大陆模块必须先加载：它自己把 window.__voxelPass 挂上，
        // ocean-engine 在主链路里取这个句柄（取不到就整层跳过）。
        // 顺序是硬要求 —— 引擎是 async=false 同步执行的，必须先有句柄再有引擎。
        startVoxelModule();
        oceanScript = doc.createElement("script");
        win.__ossParams = oceanParams(settings);
        // 加一个递增的 run 计数：浏览器对同一个 src 的 <script> 会吃缓存，
        // 关掉再打开时同一个 URL 不会重新执行，海就再也不出来了。每次都换 URL。
        oceanRun += 1;
        oceanScript.src = `${ASSET_BASE}ocean-engine.js?v=${VERSION}&run=${oceanRun}`;
        oceanScript.async = false;
        oceanScript.addEventListener("load", () => {
          // 参数只在本次加载生效，用完就撤，避免下一次重启读到旧值。
          try {
            delete win.__ossParams;
          } catch (error) {
            win.__ossParams = undefined;
          }
        });
        oceanScript.addEventListener("error", () => {
          oceanState = "failed";
          paint();
          render(readSettings());
        });
        (doc.head || doc.documentElement).appendChild(oceanScript);
      }

      // 方块大陆模块（static/voxel-terrain.js）单独加载。
      // 它是可选层：加载失败只是方块大陆不可用，海和天照常 —— 所以这里
      // 不把它的失败算进 oceanState，也不动 oceanStarted。
      // 每次重启都换 URL（和引擎同一个理由：吃完缓存就不会重新执行）。
      let voxelScript = null;
      let voxelRun = 0;
      function startVoxelModule() {
        // 上一份先摘掉：模块自己有重入保护，但连 <script> 一起换更干净。
        if (voxelScript && voxelScript.parentNode) voxelScript.parentNode.removeChild(voxelScript);
        voxelScript = doc.createElement("script");
        voxelRun += 1;
        voxelScript.src = `${ASSET_BASE}voxel-terrain.js?v=${VERSION}&run=${voxelRun}`;
        voxelScript.async = false;
        voxelScript.addEventListener("error", () => {
          console.warn("[Open Sea Shelter] voxel-terrain.js failed to load, voxel disabled");
        });
        (doc.head || doc.documentElement).appendChild(voxelScript);
      }
      function stopVoxelModule() {
        // 模块自己的 dispose 由引擎的 __ossDispose 负责调用（它在 engine 里持有句柄）。
        // 这里只摘 <script> 标签。
        if (voxelScript) {
          voxelScript.remove();
          voxelScript = null;
        }
      }

      function stopOcean() {
        // 【先补底，再摘 canvas】
        // 顺序是硬要求：页面背景被 paintGlass 设成了 transparent（让海面透出来），
        // 一旦 canvas 被摘掉而背景还是透明的，底下 DSH 的原始底色就直接露出来 ——
        // 深色模式露黑、浅色模式露白，就是用户看到的「闪黑屏 / 闪白屏」。
        // 所以这里必须在 remove canvas 之前，把页面背景恢复成不透明，
        // 让「没有 canvas」这个状态看起来和「有 canvas」一样，而不是闪一下。
        try { restorePageBackground(); } catch (error) { /* 背景已经恢复过 */ }
        // 先让引擎自己停掉 raf、摘掉监听、摘掉 canvas。
        // 只 remove <script> 是不够的：脚本里的循环和 canvas 还活着。
        if (typeof win.__ossDispose === "function") {
          try {
            win.__ossDispose();
          } catch (error) {
            console.warn("[Open Sea Shelter] ocean dispose failed", error);
          }
          try { delete win.__ossDispose; } catch (error) { win.__ossDispose = undefined; }
        }
        if (oceanScript) oceanScript.remove();
        oceanScript = null;
        // 方块大陆模块也要一起摘。它的 GL 资源和鼠标监听由引擎的 __ossDispose
        // 顺带清掉（引擎持有句柄并调 dispose），这里只摘 <script> 标签。
        stopVoxelModule();
        // 兜底：引擎 dispose 失败时它自己的 canvas 会留在页面上，这里再摘一次。
        for (const stale of doc.querySelectorAll("canvas[data-oss-canvas]")) stale.remove();
        oceanStarted = false;
        // 停掉之后状态回到「还没起来」，这样再打开时面板显示的是加载中，而不是上一次的 ok。
        oceanState = "pending";
      }

      function findOceanCanvas() {
        // 只认引擎自己插的那块（带 data-oss-canvas 标记）。
        // 用 querySelector("canvas") 会抓到页面上任何一块 canvas —— 别家插件的、甚至雨雪层的。
        try {
          return doc.querySelector("canvas[data-oss-canvas]");
        } catch (error) {
          return null;
        }
      }

      function syncOcean(settings) {
        if (!settings.enabled) {
          // 取消勾选：真的把引擎停掉，而不是只把画布设成透明。
          // 以前这里只改 opacity，引擎的 raf 一直在跑、oceanStarted 仍是 true，
          // 再勾回来时 startOcean() 第一行就 return 了，海再也回不来。
          stopOcean();
          return;
        }
        startOcean(settings);
        const canvas = findOceanCanvas();
        if (canvas) canvas.style.opacity = "1";
        // 海面显隐：引擎可能还没起来（脚本异步加载），拿不到就等下一拍再推。
        // 这个开关只影响海面那一次绘制，天空和天气不受它影响。
        if (typeof win.__ossSeaVisible === "function") {
          try { win.__ossSeaVisible(settings.seaVisible !== false); } catch (error) { /* 下一拍重试 */ }
        }
        // 草地：每拍补推一次。引擎是异步加载的，第一拍常常还没挂上接口。
        pushGround(settings);
        postOcean(settings);
      }

      // 草地推送口。和 postOcean 对称。
      // 推三样：开关、密度、以及气压/雾这两个来自驱动层的共用场值。
      function pushGround(settings) {
        const current = settings || readSettings();
        const on = current.groundVisible === true;
        if (typeof win.__ossGroundVisible === "function") {
          try { win.__ossGroundVisible(on); } catch (error) { /* 下一拍重试 */ }
        }
        // 方块大陆：每拍补推一次（引擎脚本是异步加载的，第一拍常还没挂上接口）。
        // 和草地同一个位置、同一个形状；它自己不参与天气驱动，所以下面
        // setDriveTerrain 那一步不受影响 —— 方块大陆不改变天气物理。
        if (typeof win.__ossVoxelVisible === "function") {
          try { win.__ossVoxelVisible(current.voxelVisible === true); } catch (error) { /* 下一拍重试 */ }
        }
        // AI 建造台的显隐跟着 voxelVisible 走。
        // 放在这里是因为 pushGround 每 500ms 一拍，是「设置变了」的天然收敛点；
        // updateAiPanel 自己是幂等的（已在目标状态就什么都不做）。
        try { updateAiPanel() } catch (error) { /* 界面还没建好 */ }
        // 两个子开关：底座和建筑。每拍补推一次（引擎异步加载，第一拍常没挂上）。
        // 两个都关时引擎会自己把整层退场，并把 showVoxel 改成 false —— 那是对的。
        if (typeof win.__ossVoxelPart === "function") {
          try {
            win.__ossVoxelPart("plate", current.voxelPlate !== false);
            win.__ossVoxelPart("build", current.voxelBuild !== false);
          } catch (error) { /* 下一拍重试 */ }
        }
        // ---- 天气联动：地形切换 ----
        // 草地开着时，天气驱动层改用 grass 那套标签（蒸发率/热容/凝结核/落点）。
        // 关掉就退回 ocean，和插件原本的行为完全一致。
        setDriveTerrain(on ? "grass" : "ocean");
        // 天气数值只在驱动层就绪后才读。
        // 原因：pushGround 可能在驱动层初始化之前被 paint() 调一次，
        // 那时 VAPOR / driveState / gridCount 还在 TDZ 里抛出 ReferenceError。
        // 用 driveReady 标记挡住，避免早期那一次把 wet/snow 推成 undefined。
        // ⚠ 这里读的是「上一次定时器算好的缓存」，不调用 weatherCover()：
        //    那个函数会推进 wetMemory/snowMemory，每拍只能调一次，
        //    否则两处都在累加，积雪会涨得飞快。
        //
        // 手动滑杆优先：用户把「积雪」或「湿润」拉起来就是要亲眼看效果，
        // 拉回 0 才把控制权交还给天气系统。
        // 优先级逻辑集中在 pushWeather() 一处，这里只调用，不重复实现。
        const wx = manualWeatherValues(current);
        if (typeof win.__ossGroundSet === "function") {
          try {
            win.__ossGroundSet({
              enabled: on,
              params: {
                density: Math.max(0, Math.min(1, current.groundDensity / 100)),
                flower: Math.max(0, Math.min(1, current.flowerDensity / 100)),
              },
              // 气压：引擎里 uPressure 是「0=低压趴倒」，而这里拿到的是「气压降」，
              // 所以取 1 - drop，语义才对得上。
              pressure: Math.max(0, Math.min(1, 1 - getPressureDrop())),
              fog: groundFogValue(),
              // 天气：积雪量 / 湿润度。手动滑杆优先，否则用天气系统的累积值。
              snow: wx.snow,
              wet: wx.wet,
            });
          } catch (error) { /* 下一拍重试 */ }
        }
      }

      // ---- 从天气状态算出「积雪量」和「湿润度」----
      //
      // 不另起一套天气模型，只读引擎已有的量：
      //   VAPOR.precip     降水率 0..1  —— 实际落下多少
      //   VAPOR.snowDrop   冰晶量 0..1  —— 落下来的是雪还是雨
      //   driveState.T     归一温度 0..1 —— 决定雪化不化
      //
      // 【温度是融雪的唯一开关】
      //   温度 ≥ 0°C → 雪落地就化，积雪只减不增
      //   温度 < 0°C → 雪能堆起来，越冷堆得越实、化得越慢
      // 0°C 在归一温度里是 (0 - displayMin) / (displayMax - displayMin)
      //   = (0 + 20) / (40 + 20) ≈ 0.333，和面板那条 0°C 刻度线是同一个位置。
      let wetMemory = 0;
      let snowMemory = 0;
      // ---- 雨雪形态判定的去抖状态 ----
      // phaseTempC：给「判雨还是判雪」用的平滑温度（低通，滤掉潜热引起的秒级抖动）
      // snowPhase ：上一次的形态判定（true=雪），配合回滞，避免在冰点附近来回翻
      // lastPhaseMs：上一次平滑的时间戳，用来算真实 dt
      let phaseTempC = NaN;
      let snowPhase = null;
      let lastPhaseMs = Date.now();
      // 用真实时间初始化：0 会让首拍算出 dt=0.5 的假步长，
      // 而首拍现在可能紧接着 refreshWeatherNow 就又来一次，两次叠在一起累积过快。
      let lastWeatherTick = Date.now();
      // 上一次算出并已推给引擎的天气数值。
      // weatherCover() 每拍只调一次（在 driveTimer 里），结果缓存在这里；
      // pushGround 只读这个缓存，不重复推进累积量。
      let lastWeather = { snow: 0, wet: 0 };
      // 驱动层是否已经初始化完（VAPOR / driveState / gridCount 都已就绪）。
      // 用 try 读一下 VAPOR 判断：TDZ 里的 const 会抛 ReferenceError。
      function driveReady() {
        try { return typeof VAPOR === "object" && VAPOR !== null && typeof gridCount === "number" }
        catch (e) { return false }
      }

      // ---- 统一的天气数值出口 ----
      //
      // 为什么需要这个函数：积雪/湿润有两个来源，
      //   ① 天气系统累积（weatherCover，每 2 秒推进）
      //   ② 用户手动滑杆（积雪 / 湿润，0~100）
      // 如果定时器和面板各推各的，后推的会把先推的覆盖掉 ——
      // 表现就是「手动拉起来的效果只闪一下，马上被天气值顶回去」。
      // 所以优先级只在这里写一次：
      //   手动值 > 0 就用手动值（用户要亲眼看），手动为 0 才用天气值。
      // 手动滑杆优先，但要给「自演化」让路。
      //
      // 规则：
      //   自演化关闭 → 手动值非 0 就是永久接管（用户要亲眼看效果，不能莫名消失）
      //   自演化开启 → 手动值一律忽略，积雪/积水 100% 由天气系统决定
      //
      // 为什么自演化必须盖过手动：自演化接管的是「天气本身」，
      // 雪该不该化、什么时候化，是温度和水汽算出来的结果。
      // 只要手动滑杆还压着，天气里雪化成 0 了，画面上却还是白的 ——
      // 看起来就是「纯自演化时雪不化」（用户实测）。
      function manualWeatherValues(settings, forceWeather) {
        const s = settings || readSettings()
        const weather = { snow: lastWeather.snow || 0, wet: lastWeather.wet || 0 }
        // 自演化开启、或调用方要求强制天气 → 完全交还天气
        if (forceWeather || evolveState.active) return weather
        const manualSnow = Math.max(0, Math.min(1, (s.snowCover || 0) / 100))
        const manualWet = Math.max(0, Math.min(1, (s.wetness || 0) / 100))
        return {
          snow: manualSnow > 0 ? manualSnow : weather.snow,
          wet: manualWet > 0 ? manualWet : weather.wet,
        }
      }

      function pushWeather() {
        if (typeof win.__ossGroundSet !== "function") return
        const wx = manualWeatherValues()
        try { win.__ossGroundSet({ snow: wx.snow, wet: wx.wet }) } catch (error) { /* 下一拍重试 */ }
      }

      // 立即重算一次天气并推送。
      //
      // 为什么需要：weatherCover 本来只挂在 2 秒的慢拍里。拖温度滑块后，
      // 驱动层的温度在下一拍（500ms）就到位了，但积雪/积水要再等最多 2 秒
      // 才重新评估 —— 用户反馈「拉到 -10°C 要好几秒才下雪，第一次尤其明显」。
      // 第一次更慢，是因为首拍还要等水汽场从零开始凝结。
      //
      // 这个函数在温度/湿度滑块变化后被调用，让响应跟手。
      // 它推进的是真实的时间步长（weatherCover 用 Date.now 算 dt），
      // 所以多调几次不会让累积量翻倍 —— dt 变小了，积分总量不变。
      function refreshWeatherNow() {
        try {
          if (!driveReady()) return
          stepVapor()
          lastWeather = weatherCover()
          pushWeather()
        } catch (error) { /* 驱动层还没就绪 */ }
      }
      // 融雪速率（每秒）。温度是唯一开关：
      //   <= -3C  几乎不化：0.0004/s → 十分钟只化 24%（升华级，符合物理）
      //   -3..0C  极慢
      //   0..5C   明显融化
      //   >5C     几分钟内化光
      // 之前这里只有一个常数 0.05，雪一旦积起来就几乎不消失 ——
      // 这就是「自演化时雪不化」的另一个原因。
      // 注意：冻住时的速率必须足够小。0.008/s 在十分钟里会累计 4.8，
      // 比雪量本身还大，-8C 的雪也会化光 —— 那是错的。
      function meltRateFor(tempC) {
        if (tempC <= -3) return 0.0004
        if (tempC <= 0) return 0.0004 + (tempC + 3) / 3 * 0.020     // 0.0004 -> 0.020
        if (tempC <= 5) return 0.020 + (tempC / 5) * 0.180          // 0.020 -> 0.200
        return 0.200 + Math.min(0.500, (tempC - 5) * 0.035)         // 0.200 -> 0.700
      }

      function weatherCover() {
        let precip = 0, ice = 0, tNorm = 0.5, rainDrop = 0;
        try { precip = typeof VAPOR.precip === "number" ? VAPOR.precip : 0 } catch (e) { precip = 0 }
        try {
          const mid = gridCount >> 1;
          ice = VAPOR.snowDrop ? (VAPOR.snowDrop[mid] || 0) : 0;
          // 液态云滴：雨的原料。之前只看了冰晶，所以分不清「在下雨」和「什么都没下」。
          rainDrop = VAPOR.cloudDrop ? (VAPOR.cloudDrop[mid] || 0) : 0;
          if (driveState.T) tNorm = driveState.T[mid];
        } catch (e) { /* 驱动层还没跑起来 */ }

        // 归一温度 → 摄氏，用来判断有没有到冰点
        const tempC = DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * tNorm;
        // 0 = 刚过冰点，1 = 10°C 以上（此时雪完全存不住）
        const aboveFreezing = Math.max(0, Math.min(1, tempC / 10));        // 低于冰点越多，雪化得越慢；-10°C 以下几乎不化
        const freeze = Math.max(0, Math.min(1, -tempC / 10));

        // 时间步长：这个函数被定时器每拍调用，按真实流逝时间算
        const now = Date.now();
        // 真实步长。下限 0.05s 只是为了挡住「同一毫秒内被调两次」导致的除零式停滞；
        // 上限 2.5s 防止标签页切回来时一下跳太多。因为 dt 是真的时间差，
        // 定时器 2 秒一拍和滑块拖动的密集调用积分出来是同一个总量。
        const dt = Math.min(2.5, Math.max(0.05, (now - lastWeatherTick) / 1000));
        lastWeatherTick = now;

        // ---- Rain vs snow: two independent inputs ----
        //
        // The old version had one `fallingSnow` flag and let snow also feed the
        // wetness accumulator, which is why snowing produced puddles and
        // raining produced nothing. Rain and snow are separate in the physics
        // too: rain comes from liquid cloud droplets, snow from ice crystals.
        // So measure both, and let each drive its own effect.
        // ---- Rain and snow as continuous intensities, not flags ----
        //
        // The hard `> 0.15` thresholds made the effect snap on and off: one
        // tick there is no snow, the next tick full snow. Real weather ramps.
        // Each intensity is now the product of two smooth ramps:
        //   material ramp    - how much ice / liquid cloud is present
        //   temperature ramp - whether it can fall as snow / rain at all
        // Multiplying two smoothsteps means there is no step edge anywhere.
        const iceAmt = smoothstep(0.02, 0.50, ice);
        const liquidAmt = smoothstep(0.02, 0.50, rainDrop);
        // The total-precipitation ramp has to be WIDE. At 0.005..0.08 any
        // meaningful precipitation pinned this at 1.0, so the additive
        // combination below jumped to 0.45 the moment anything started falling.
        const precipAmt = smoothstep(0.005, 0.45, precip);
        // 【雨雪来回跳 —— 真正的根因是温度在冰点附近抖动】
        // 上一版把 snowGate/rainGate 做成互补，消除了「两者同时>0」，
        // 但温度本身在 0°C 附近还会抖：潜热偏移（降水放热）会让温度升，
        // 温度升又改变降水形态，形成闭环；驱动层每拍只看网格中心【一个点】的温度，
        // 所以中心点一在 0°C 上下微动，雨/雪判定就整场翻一次。
        //
        // 正确做法是【回滞 + 温度平滑】，两样都要：
        //   ① 平滑：对用于判定形态的温度做低通，滤掉高频抖动。
        //      潜热引起的抖动是秒级的，时间常数 6 秒足以滤平而不会延迟昼夜变化。
        //   ② 回滞：记住上一次的形态判定，只有越过足够宽度才允许翻转。
        //      当前是雪 → 必须升到 +1.5°C 以上才切雨；当前是雨 → 必须掉到 -1.5°C 以下才切雪。
        //      中间那段保持原状，这就是"不再来回跳"的关键。
        const PHASE_TAU = 6.0;          // 秒
        const HYS = 1.5;                // °C，回滞半宽
        if (!Number.isFinite(phaseTempC)) phaseTempC = tempC;
        // 低通：按 dt 做指数平滑（
        // dt 已在下面算好，这里先用同一套时间差）
        const nowMs = Date.now();
        const dtSmooth = Math.min(2.5, Math.max(0.05, (nowMs - lastPhaseMs) / 1000));
        lastPhaseMs = nowMs;
        const kSmooth = 1 - Math.exp(-dtSmooth / PHASE_TAU);
        phaseTempC += (tempC - phaseTempC) * kSmooth;

        // 回滞状态机：snowPhase=true 表示「当前判为雪」
        if (typeof snowPhase !== "boolean") snowPhase = phaseTempC < 0;
        if (snowPhase) {
          // 当前是雪：只有明确升过 +HYS 才切雨
          if (phaseTempC > HYS) snowPhase = false;
        } else {
          // 当前是雨：只有明确掉到 -HYS 以下才切雪
          if (phaseTempC < -HYS) snowPhase = true;
        }
        // 用带记忆的温度做形态插值：雪的浓度 = 平滑温度离冰点的距离
        // 这里仍然给一个过渡带（snowPhase 决定方向，phaseTempC 决定强弱）
        // 【形态插值必须连续 —— 上一版还是跳了】
        // 上一版用 snowPhase 决定 center（雪-1.5 / 雨+1.5），再算 0.5+(T-center)/6。
        // 虽然式子本身连续，但 center 在切换那一刻从 -1.5 跳到 +1.5，
        // 整条曲线平移了 3°C，实测 T=2.7°C 时 snowToRain 从 0.996 掉到 0.512，跳了 0.48。
        //
        // 正确做法：【曲线只依赖平滑温度，不依赖状态】。
        //   回滞状态机只负责决定「当前是雪季还是雨季」这个大方向（用于积雪/融化），
        //   而雨/雪的比例用一条固定的、单值连续的函数，任何温度都有唯一输出，
        //   状态翻转时曲线不动，自然就不会跳。
        //   过渡区间 -1.5 ~ +1.5：低于此全雪，高于此全雨，中间平滑过渡（真实雨夹雪）。
        const T0 = -HYS, T1 = HYS;
        const u = Math.min(1, Math.max(0, (phaseTempC - T0) / (T1 - T0)));
        const snowToRain = u * u * (3 - 2 * u);   // smoothstep，两端导数为 0
        const snowGate = 1.0 - snowToRain;
        const rainGate = snowToRain;

        // Combine the material and total-precipitation signals additively
        // rather than with max(): max() jumps to the larger input the moment
        // either crosses its threshold, which is exactly the snap we are
        // removing. A soft union ramps continuously as either input rises.
        const snowAmt = Math.min(1, iceAmt * 0.85 + precipAmt * 0.45);
        const rainAmt = Math.min(1, liquidAmt * 0.85 + precipAmt * 0.45);
        const snowIntensity = Math.min(1, snowAmt * snowGate);
        const rainIntensity = Math.min(1, rainAmt * rainGate);
        const raining = rainIntensity > 0.001;
        const snowing = snowIntensity > 0.001;

        // ---- Wetness: driven by rain only ----
        // Rain soaks the ground. Snow does not - snow is a solid and only turns
        // into water when it melts, and that path is handled by the snow
        // accumulator below (melt feeds wetness at a trickle).
        //
        // 2.2 → 0.45：原来大雨下 0.49 秒积水就满，一出来就是一片水洼。
        // 地面吸水是个慢过程，现在满强度大雨也要约 3 秒才积起来，
        // 而小雨会拖到十几秒 —— 能看出"越下越湿"的过程。
        // 蒸发 0.15 → 0.06（基础）+ 0.5 → 0.22（暖天加成）：
        //   0.15 会把小雨完全抵掉（小雨永远积不起来）；
        //   0.5 的暖天加成又会让大雨也积不起来（暖天下大雨却不湿，不合常理）。
        //   现在：小雨(0.3) 约 13 秒积满，大雨(1.0) 约 3 秒；
        //   暖天蒸发更强，积水会在雨停后慢慢退去，但仍能在大雨时积起来。
        wetMemory = Math.max(0, Math.min(1,
          wetMemory + rainIntensity * 0.45 * dt - (0.06 + aboveFreezing * 0.22) * dt));

        // ---- Snow: driven by snow only, melted by temperature ----
        // Accumulation: what lays down is decided by the ground temperature,
        // not just by whether snow is falling.
        //
        // This is the fix for "snow covers the grass before it reaches 0C".
        // Above freezing, snow that lands melts on contact - it can fall (the
        // snow gate allows it up to 4C) but it cannot build up. The settle
        // factor has to reach zero at 0C, not at 4C.
        // settleGate reaches 0 AT freezing, not after it: snow that lands on
        // ground above 0C melts on contact, so it cannot build. Only below
        // freezing does anything lay down.
        //
        // 【0°C 附近太陡 →「凭空出现一片雪」】
        // 原来用 smoothstep(-1.5, 0.0)：-1.5°C 就已经是满速积雪，
        // 温度刚从 0 往下掉一点，雪就瞬间铺上来，看着像凭空变出来的。
        // 现在把过渡拉宽到 -6..0°C，并且用平方曲线让它在 0°C 附近非常缓慢地起步：
        //   -0.5°C → 几乎不积    -2°C → 开始有    -6°C → 满速
        const settleRaw = Math.max(0, Math.min(1, -tempC / 6.0));
        const settleGate = settleRaw * settleRaw;
        // 2.4 → 0.55：原来 0.42 秒就铺满，根本看不到「慢慢积起来」的过程。
        // 现在满速也要约 1.8 秒，而 0°C 附近（gate 很小）是十几秒级的缓慢累积。
        const settle = snowIntensity * settleGate * 0.55;
        // Melt: almost nothing below freezing; fast above it.
        const melt = meltRateFor(tempC);
        snowMemory = Math.max(0, Math.min(1, snowMemory + (settle - melt) * dt));
        // Melting snow turns to water - that is the one link between the two.
        if (melt > 0.01 && snowMemory > 0.01) {
          wetMemory = Math.min(1, wetMemory + melt * 0.35 * dt);
        }

        return {
          snow: Math.round(snowMemory * 1000) / 1000,
          wet: Math.round(wetMemory * 1000) / 1000,
          // 调试用：面板或控制台能看到现在到底在发生什么
          tempC: Math.round(tempC * 10) / 10,
          fallingSnow: snowing,
          raining,
        };
      }

      // 雾值：优先读驱动层已发布的 __ossAtmos，读不到退化为 0。
      // 草地不自己另算一遍雾 —— 那样会和在跑的天气系统各说各话。
      function groundFogValue() {
        if (typeof win.__ossAtmos !== "function") return 0;
        try {
          const a = win.__ossAtmos();
          if (a && Number.isFinite(a.fog)) return Math.max(0, Math.min(1, a.fog));
        } catch (error) { /* 下一拍重试 */ }
        return 0;
      }

      function paint() {
        // 和 render 一致：自演化时引擎收到的是系统算出来的值。
        const current = withEvolved(readSettings());
        try {
          if (current.enabled) paintGlass(current.glass);
          else clearGlass();
        } catch (error) {
          console.warn("[Open Sea Shelter] glass failed", error);
        }
        try {
          syncOcean(current);
        } catch (error) {
          console.warn("[Open Sea Shelter] ocean failed", error);
        }
        engine.setScheme(scheme());
        // 场景不再由用户选，而是「温度 + 湿度饱和」算出来的结果。
        // 计算所需的温度和降水率都由驱动层提供；驱动层还没跑第一拍时退化为 none。
        let shape = "none";
        try {
          const mid = gridCount >> 1;
          const tNorm = driveState.T ? driveState.T[mid] : NaN;
          const tempC = Number.isFinite(tNorm)
            ? DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * tNorm
            : NaN;
          shape = shapeFor(tempC, vaporRef.precip || 0);
        } catch (error) { shape = "none"; }
        // 闪电联动：雷雨昏暗 = 闪电开 + 正在下雨 + 气压在快速下降。
        // 第三个条件（updraft）是关键：只靠「闪电开 + 下雨」的话，
        // 玩家把湿度拉高、天气一直阴着，stormMood 就永久为真 ——
        // 云量被推满、太阳被压到 30%，整个屏幕一直是灰的（观感灾难，而且没法玩）。
        // 加上 updraft 之后，只有「气压正在崩」的那一段才是真雷雨，
        // 其余时候只是普通下雨，天该多大亮就多大亮。
        const rainingNow = shape === "rain";
        if (current.lightning !== true || !rainingNow) clearTaken();
        // 目标是 0 或 1，每拍逼近 18% —— 约 1 秒到位，不会闪。
        const stormWant = current.lightning === true && rainingNow && computeUpdraft() > 0.10 ? 1 : 0;
        stormDim += (stormWant - stormDim) * 0.18;
        if (Math.abs(stormWant - stormDim) < 0.01) stormDim = stormWant;
        if (shape === "none") {
          engine.setScene("none");
          engine.setIntensity(0);
          // 不下的时候也要把云和光恢复，不然昏暗状态会一直挂在那里
          pushCloud(true);
          pushSun();
          return;
        }
        engine.setScene(shape);
        engine.setLightning(current.lightning);
        engine.setLightningFreq(current.lightningFreq);
        engine.setLightningCount(current.lightningCount);
        // 联动：闪电状态变了就立刻重推云和光（stormMood 只在这里翻）。
        pushCloud(true);
        pushSun();
        // 系统开了「减少动态效果」时，原本把强度强制成 0 → 引擎不 running
        // → scheduleStrike 第一行 !running 直接 return → 闪电永远不出现，且完全静默。
        // 闪电是用户明确打开的开关，不该被系统的动效偏好一刀切掉：保留强度，
        // 只在极少数需要静止的场景（isReduced 且没开闪电）才退成一个静态帧。
        // 降水强度由「湿度滑杆」换算：湿度拉得越高，雨/雪越密。
        const precip = reduced && !current.lightning ? 0 : current.humidPos;
        engine.setIntensity(precip);
        if (reduced && !current.lightning && typeof engine.renderOnce === "function") engine.renderOnce();
      }

      function scheme() {
        try {
          return ctx.theme.getTheme().active.colorScheme === "dark" ? "dark" : "light";
        } catch (error) {
          return "dark";
        }
      }

      const fab = doc.createElement("button");
      fab.id = IDS.fab;
      fab.type = "button";
      fab.setAttribute("aria-label", copy.title);
      fab.setAttribute("aria-haspopup", "dialog");
      fab.setAttribute("aria-expanded", "false");
      fab.innerHTML = ICONS.weather;   // 固定天气图标，不再随场景变化

      const panel = doc.createElement("div");
      panel.id = IDS.panel;
      panel.className = "oss-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", copy.title);
      panel.hidden = true;
      panel.innerHTML = [
        '<div class="oss-head"><span class="oss-title">' + copy.title + '</span>',
        '<button type="button" class="oss-close" aria-label="' + copy.close + '">×</button></div>',
        // ---- 首层：四格模式小框 ----
        // 上方两个是「开关」（点一下立即生效），下方两个是「展开」（往上展开更多内容）。
        //   纯壁纸模式 / 纯自演化：开关
        //   其他地形：往【左边】展开一个子面板（草地相关）
        //   调试模式：在本面板内往【上方】展开滑块长条
        '<div class="oss-modes4">',
        '<button type="button" class="oss-mode-btn oss-immersive" aria-pressed="false">☁ ' + copy.wallpaperMode + '</button>',
        '<button type="button" class="oss-mode-btn oss-evolve" aria-pressed="false">🌤 ' + copy.evolveMode + '</button>',
        '<button type="button" class="oss-mode-btn oss-terrain-btn" aria-expanded="false">🏔 ' + copy.otherTerrain + '<span class="oss-caret">◂</span></button>',
        '<button type="button" class="oss-mode-btn oss-debug-btn" aria-expanded="false">⚙ ' + copy.debug + '<span class="oss-caret">▴</span></button>',
        // 第五个模块：建造模式。点它打开创世大陆（方块世界 + 地基），
        // 进沉浸态，把看世界/说明书/图片/攻略这排功能按钮摆出来。
        // 和海面、草地不冲突 —— 引擎只是不画它们，三套坐标各是各的。
        '<button type="button" class="oss-mode-btn oss-build-mode" aria-pressed="false">🧱 建造模式</button>',
        '</div>',
        // ---- 调试滑块长条（默认收起）----
        // 与四格框之间留 1mm 缝（CSS .oss-debug 的 margin-top:1mm）。
        // 每个分组是一个 <details>，默认全收起，点标题才展开各自的滑块。
        '<div class="oss-debug" hidden>',
        '<details class="oss-fold" open><summary>' + copy.ocean + '</summary><div class="oss-fold-body">',
        '<div class="oss-switch"><label for="oss-enabled">' + copy.enable + '</label>',
        '<input type="checkbox" id="oss-enabled" /></div>',
        // 只关海面：天空、日月、星星、云和天气全部保留，
        // 关掉后这块画面变成完整天空，可以把位置让给其他地形或壁纸。
        '<div class="oss-switch"><label for="oss-sea-visible">' + copy.seaVisible + '</label>',
        '<input type="checkbox" id="oss-sea-visible" /></div>',
        // 波浪 / 日光 一行平分
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-sea-label">' + copy.sea + '</span>',
        '<span class="oss-value" id="oss-sea-value"></span></div>',
        '<input type="range" id="oss-sea" min="0" max="100" step="1" aria-labelledby="oss-sea-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-time-label">' + copy.time + '</span></div>',
        '<input type="range" id="oss-time" min="0" max="100" step="1" aria-labelledby="oss-time-label" />',
        '</div>',
        '</div>',
        '<div class="oss-switch"><label for="oss-cycle">' + copy.autoCycle + '</label>',
        '<input type="checkbox" id="oss-cycle" /></div>',
        // 玻璃 + 时间流逝，各占半格
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-glass-label">' + copy.glass + '</span>',
        '<span class="oss-value" id="oss-glass-value"></span></div>',
        '<input type="range" id="oss-glass" min="0" max="95" step="1" aria-labelledby="oss-glass-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-time-scale-label">' + copy.timeScale + '</span>',
        '<span class="oss-value" id="oss-time-scale-value"></span></div>',
        '<input type="range" id="oss-time-scale" min="0" max="100" step="1" aria-labelledby="oss-time-scale-label" />',
        '</div>',
        '</div>',
        '</div></details>',
        // 「闪电只在雨里出现」并进标题括号里，省掉一整行。
        // 单独一行太占地方，而这句话本来就是对「天气」这个分组的注解。
        '<details class="oss-fold" open><summary>' + copy.weather
          + '<span class="oss-summary-note">（' + copy.lightningRainOnly + '）</span>'
          + '</summary><div class="oss-fold-body">',
        // ---- 天气沙盒的三条规则滑杆 ----
        // 它们调的不是「画面」，而是「天气状态」：
        //   温度 → 雨还是雪（0°C 是分界线，滑杆上标出来）
        //   湿度 → 到饱和才下雨
        //   雾量 → 雾浓不浓
        // 效果是这三样算出来的结果，所以下面有状态行告诉你「为什么没下雨」。
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-temp-label">' + copy.temp + '</span>',
        '<span class="oss-value" id="oss-temp-value"></span></div>',
        '<input type="range" id="oss-temp" min="0" max="100" step="1" aria-labelledby="oss-temp-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-humid-label">' + copy.humid + '</span>',
        '<span class="oss-value" id="oss-humid-value"></span></div>',
        '<input type="range" id="oss-humid" min="0" max="100" step="1" aria-labelledby="oss-humid-label" />',
        '</div>',
        '</div>',
        // 0°C 参照线：标在温度滑杆的 20% 处（-10..40 的区间里 0°C 正好是 20%）。
        // 用户一眼知道「往左就是下雪」。
        '<p class="oss-note" id="oss-freeze-note"></p>',
        // 「雾量」滑杆已移除：雾模块本身早就不在了（2D 贴屏做不出纵深），
        // 这根滑杆调了没有任何效果，留着只会让人以为能控雾。
        // fogPos 设置项保留 —— 将来雾改成能读地形高度的版本时直接复用。
        // 状态行：直接告诉用户「为什么没下雨」，这是沙盒的仪表盘。
        '<p class="oss-note" id="oss-weather-state"></p>',
        // 闪电：名字本身就是开关，挤在数量/频率两个滑块前面，同一行。
        // 三格布局：[闪电] [数量] [频率] —— 名字不再白占一行。
        '<div class="oss-line">',
        '<button type="button" class="oss-flip" id="oss-lightning-toggle" aria-pressed="false">' + copy.lightning + '</button>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-lightning-count-label">' + copy.lightningCount + '</span>',
        '<span class="oss-value" id="oss-lightning-count-value"></span></div>',
        '<input type="range" id="oss-lightning-count" min="1" max="5" step="1" aria-labelledby="oss-lightning-count-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-lightning-freq-label">' + copy.lightningFreq + '</span>',
        '<span class="oss-value" id="oss-lightning-freq-value"></span></div>',
        '<input type="range" id="oss-lightning-freq" min="0" max="100" step="1" aria-labelledby="oss-lightning-freq-label" />',
        '</div>',
        '</div>',
        // 原来这里有一行「闪电只在雨里出现」的独立提示，已并入分组标题的括号里。
        // ---- 云：一个开关 + 五个滑杆，两两并排（2 + 2 + 1） ----
        '</div></details>',
        '<details class="oss-fold" open><summary>' + copy.cloud + '</summary><div class="oss-fold-body">',
        // 「云自动」开关已移除：云的生命周期（凝聚→稳定→消散）由引擎常开，
        // 不再暴露给用户 —— 纯自演化已经在接管云量滑杆，再加一个开关只会让人困惑。
        '<div class="oss-switch"><label for="oss-cloud-enabled">' + copy.cloudEnable + '</label>',
        '<input type="checkbox" id="oss-cloud-enabled" /></div>',
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-cloud-amount-label">' + copy.cloudAmount + '</span>',
        '<span class="oss-value" id="oss-cloud-amount-value"></span></div>',
        '<input type="range" id="oss-cloud-amount" min="0" max="150" step="1" aria-labelledby="oss-cloud-amount-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-cloud-density-label">' + copy.cloudDensity + '</span>',
        '<span class="oss-value" id="oss-cloud-density-value"></span></div>',
        '<input type="range" id="oss-cloud-density" min="0" max="100" step="1" aria-labelledby="oss-cloud-density-label" />',
        '</div>',
        '</div>',
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-cloud-unite-label">' + copy.cloudUnite + '</span>',
        '<span class="oss-value" id="oss-cloud-unite-value"></span></div>',
        '<input type="range" id="oss-cloud-unite" min="0" max="100" step="1" aria-labelledby="oss-cloud-unite-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-cloud-opacity-label">' + copy.cloudOpacity + '</span>',
        '<span class="oss-value" id="oss-cloud-opacity-value"></span></div>',
        '<input type="range" id="oss-cloud-opacity" min="0" max="100" step="1" aria-labelledby="oss-cloud-opacity-label" />',
        '</div>',
        '</div>',
        // 第五个单独占半格，右半留空，保持和上面两行的宽度一致
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-cloud-wind-label">' + copy.cloudWind + '</span>',
        '<span class="oss-value" id="oss-cloud-wind-value"></span></div>',
        '<input type="range" id="oss-cloud-wind" min="0" max="100" step="1" aria-labelledby="oss-cloud-wind-label" />',
        '</div>',
        '</div>',
        // ---- 光：一个开关 + 两个滑杆 ----
        // 光效本身是自动跟随太阳的：位置、颜色、地平线消失都由引擎每帧从 env.sunDir 取，
        // 面板不提供「让它跟着太阳走」的开关，因为那本来就不是用户该管的事。
        // 采样步数属于性能参数，散射密度范围太窄调不出差别，两者都不暴露给用户，
        // 走引擎内部默认值。
        '</div></details>',
        '<details class="oss-fold" open><summary>' + copy.sun + '</summary><div class="oss-fold-body">',
        // 第一行：太阳光效开关 + 星星亮度，各占一半。
        // 星星亮度不在光效开关的管辖范围内，但它在视觉上属于「天上的光」，
        // 放在同一行既省一行高度，也方便一起调。
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-switch"><label for="oss-sun-enabled">' + copy.sunEnable + '</label>',
        '<input type="checkbox" id="oss-sun-enabled" /></div>',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-star-bright-label">' + copy.starBright + '</span>',
        '<span class="oss-value" id="oss-star-bright-value"></span></div>',
        '<input type="range" id="oss-star-bright" min="0" max="100" step="1" aria-labelledby="oss-star-bright-label" />',
        '</div>',
        '</div>',
        // 第二行：太阳亮度 + 月亮亮度 + 光晕半径，三格并排。
        // 原来这里只有「太阳亮度 + 光晕半径」两格，太阳那根滑杆一拆为二：
        //   太阳亮度 → sunDiscScale（引擎里本来就是它）
        //   月亮亮度 → moonDiscScale（新增，原来月亮根本没有独立的亮度控制）
        // oss-trio 让这一行排三列，滑块自然变短 —— 面板太宽了，必须挤。
        '<div class="oss-pair oss-trio">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-sun-bright-label">' + copy.sunGlow + '</span>',
        '<span class="oss-value" id="oss-sun-bright-value"></span></div>',
        '<input type="range" id="oss-sun-bright" min="0" max="100" step="1" aria-labelledby="oss-sun-bright-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-moon-bright-label">' + copy.moonBright + '</span>',
        '<span class="oss-value" id="oss-moon-bright-value"></span></div>',
        '<input type="range" id="oss-moon-bright" min="0" max="100" step="1" aria-labelledby="oss-moon-bright-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-sun-radius-label">' + copy.sunGlowRadius + '</span>',
        '<span class="oss-value" id="oss-sun-radius-value"></span></div>',
        '<input type="range" id="oss-sun-radius" min="0" max="100" step="1" aria-labelledby="oss-sun-radius-label" />',
        '</div>',
        '</div>',
        '</div></details>',   // 关闭光组的 fold-body + details
        // 草地相关控件已移到左侧独立子面板（见下方 grassPanel），
        // 这里不再占主面板空间。
        '</div>',   // 关闭 .oss-debug
        '<div class="oss-foot"><span class="oss-hint" id="oss-hint">v' + VERSION + '</span>',
        // 左：把当前参数存成一个命名配方；右：打开配方列表。
        // 「恢复默认」已移除 —— 它背后的 USER_DEFAULTS 从没被设置过，等于没用。
        // 恢复出厂值改成配方列表的第一项，永远在那儿。
        '<span class="oss-foot-actions">',
        '<button type="button" class="oss-save oss-recipe-save">保存配方</button>',
        '<button type="button" class="oss-reset oss-recipe-open">配方 ▾</button>',
        '</span></div>',
        // 纯壁纸 / 纯自演化 两个开关已移到面板顶部的四格小框里，这里不再重复。
      ].join("");

      // ---- 左侧子面板：其他地形（草地相关）----
      // 紧挨主面板左边缘弹出，不遮挡主面板。
      // 底部同样带「设为默认 / 恢复默认」，只针对草地这几项。
      const grassPanel = doc.createElement("div");
      grassPanel.className = "oss-subpanel";
      // 初始隐藏：用行内 display，不用 hidden 属性。
      // 全文件只有这一套状态（display 显式 "block"/"none"），不再让 hidden
      // 和 CSS 的 [hidden]{display:none!important} 一起参与判断 —— 两者各管一半
      // 就会互相打架，表现成「点开之后收不回去」。
      grassPanel.style.display = "none";
      grassPanel.innerHTML = [
        // ---- 草地 ----
        // 独立地形层：和海洋同一条管线、同一套日光与风，但自己管理自己的绘制。
        // 开关默认关，勾上才长草 —— 不偷改现有观感。
        '<div class="oss-section"><div class="oss-section-title">' + copy.ground + '</div>',
        '<div class="oss-switch"><label for="oss-ground-visible">' + copy.groundVisible + '</label>',
        '<input type="checkbox" id="oss-ground-visible" /></div>',
        // 草密度 / 花密度并排
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-ground-density-label">' + copy.groundDensity + '</span>',
        '<span class="oss-value" id="oss-ground-density-value"></span></div>',
        '<input type="range" id="oss-ground-density" min="0" max="100" step="1" aria-labelledby="oss-ground-density-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-flower-density-label">' + copy.flowerDensity + '</span>',
        '<span class="oss-value" id="oss-flower-density-value"></span></div>',
        '<input type="range" id="oss-flower-density" min="0" max="100" step="1" aria-labelledby="oss-flower-density-label" />',
        '</div>',
        '</div>',
        // 积雪 / 湿润：手动覆盖，用来直接看到效果，也可以拉回 0 交还给天气。
        '<div class="oss-pair">',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-snow-cover-label">' + copy.snowCover + '</span>',
        '<span class="oss-value" id="oss-snow-cover-value"></span></div>',
        '<input type="range" id="oss-snow-cover" min="0" max="100" step="1" aria-labelledby="oss-snow-cover-label" />',
        '</div>',
        '<div class="oss-pair-item">',
        '<div class="oss-row"><span class="oss-label" id="oss-wetness-label">' + copy.wetness + '</span>',
        '<span class="oss-value" id="oss-wetness-value"></span></div>',
        '<input type="range" id="oss-wetness" min="0" max="100" step="1" aria-labelledby="oss-wetness-label" />',
        '</div>',
        '</div>',
        '</div>',
        // ---- 创世大陆整段已搬走 ----
        // 原「🧱 创世大陆」这一节（启用创世大陆 / 展示大陆 / 展示建筑 /
        // 试放一块 / 统计文字）从这里删掉了。
        //   启用创世大陆  → 由主面板第五个「建造模式」模块按钮取代
        //   展示大陆 / 展示建筑 → 搬进了「建造模式」面板，见 buildVoxelPartPanel
        //   试放一块 / 统计文字 → 调试工具，一并清掉
        // ---- 主体模块（试验阶段）----
        // 默认开。关掉就回到纯天气沙盒 —— 没有人看着你。
        '<div class="oss-section"><div class="oss-section-title">主体模块 <span style="opacity:.55;font-weight:400">（试验阶段）</span></div>',
        '<div class="oss-switch"><label for="oss-pet-on">世界生灵</label>',
        '<input type="checkbox" id="oss-pet-on" checked /></div>',
        '<div class="oss-switch"><label></label>',
        '<button type="button" class="oss-save oss-pet-scenery" style="cursor:pointer">看风景</button>',
        '<button type="button" class="oss-save oss-pet-sleep" style="cursor:pointer">睡觉与做梦</button></div>',
        '<div class="oss-switch"><label></label>',
        '<button type="button" class="oss-save oss-pet-name" style="cursor:pointer">起个名字</button>',
        '<button type="button" class="oss-save oss-pet-diary" style="cursor:pointer">做梦日记</button></div>',
        // 开启灵智不在这里 —— 它搬到了沙盒世界模式下右下角那一排。
        // 理由：灵智是「在世界里发生的事」，面板是调参的地方，两回事。
        '</div>',
        // 子面板不放保存按钮：配方统一在主面板底部。
        // 之前这里有一套独立的「设为默认 / 恢复默认」，只存草地那几项，
        // 和主面板的配方必然打架 —— 用户切配方时草地不动，看着就像「配方只生效了一半」。
        '<div class="oss-foot"><span class="oss-hint">' + copy.otherTerrain + '</span></div>',
      ].join("");

      const host = doc.body || doc.documentElement;
      // 子面板挂 body，不挂主面板内部：
      //   主面板有 overflow-y:auto + backdrop-filter，绝对/固定定位的子面板
      //   要么被裁剪、要么参考系错乱。
      // 代价是主面板那套 `#panelId .xxx` 的样式管不到它，
      // 所以下面单独给它补了一份完整样式（见 .oss-subpanel 那段 CSS）。
      host.append(fab, panel, grassPanel);

      // 草地控件已移到独立的左侧子面板，所以查询要同时在两个面板里找。
      // 先查主面板（绝大多数控件在这），查不到再查子面板。
      const q = (selector) => panel.querySelector(selector) || grassPanel.querySelector(selector);
      const enabledBox = q("#oss-enabled");
      const seaVisibleBox = q("#oss-sea-visible");
      const groundVisibleBox = q("#oss-ground-visible");
      // 创世大陆那一段已经从「其他地形」面板搬走了：
      //   启用创世大陆 -> 主面板第五个「建造模式」模块按钮
      //   展示大陆 / 展示建筑 -> 主面板那排的两个开关按钮
      //   试放一块 / 统计文字 -> 调试工具，一并删掉
      // 所以这里不再查询这几个控件。
      const groundDensityRange = q("#oss-ground-density");
      const groundDensityValue = q("#oss-ground-density-value");
      const flowerDensityRange = q("#oss-flower-density");
      const flowerDensityValue = q("#oss-flower-density-value");
      const snowCoverRange = q("#oss-snow-cover");
      const snowCoverValue = q("#oss-snow-cover-value");
      const wetnessRange = q("#oss-wetness");
      const wetnessValue = q("#oss-wetness-value");
      const seaRange = q("#oss-sea");
      const seaValue = q("#oss-sea-value");
      const timeRange = q("#oss-time");
      const cycleBox = q("#oss-cycle");
      const glassRange = q("#oss-glass");
      const glassValue = q("#oss-glass-value");
      const timeScaleRange = q("#oss-time-scale");
      const timeScaleValue = q("#oss-time-scale-value");
      const tempRange = q("#oss-temp");
      const tempValue = q("#oss-temp-value");
      const humidRange = q("#oss-humid");
      const humidValue = q("#oss-humid-value");
      // 雾量滑杆已从面板移除，这里不再取它的 DOM 节点。
      const freezeNote = q("#oss-freeze-note");
      const weatherStateNote = q("#oss-weather-state");
      const lightningBox = q("#oss-lightning-toggle");
      const lightningFreqRange = q("#oss-lightning-freq");
      const lightningFreqValue = q("#oss-lightning-freq-value");
      const lightningCountRange = q("#oss-lightning-count");
      const lightningCountValue = q("#oss-lightning-count-value");

      // ---- 云控件：直接改引擎里的 CLOUD，不再走消息
      const cloudEnabledBox = q("#oss-cloud-enabled");
      const cloudAmount = q("#oss-cloud-amount");
      const cloudAmountValue = q("#oss-cloud-amount-value");
      const cloudDensity = q("#oss-cloud-density");
      const cloudDensityValue = q("#oss-cloud-density-value");
      const cloudUnite = q("#oss-cloud-unite");
      const cloudUniteValue = q("#oss-cloud-unite-value");
      const cloudOpacity = q("#oss-cloud-opacity");
      const cloudOpacityValue = q("#oss-cloud-opacity-value");
      const cloudWind = q("#oss-cloud-wind");
      const cloudWindValue = q("#oss-cloud-wind-value");

      // 引擎是异步加载的，两个推送口都要「等它起来再推」。
      // 这段等待/重试逻辑原来在 pushCloud 和 pushSun 里各抄了一份，收成一处。
      // 返回 true 表示引擎已就绪、可以继续推；false 表示还在等（已排好重试）。
      function waitForEngine(fn, retry) {
        if (typeof fn === "function") return true;
        // 最多等 5 秒（25 × 200ms），避免引擎真的失败时无限重试。
        if (retry.count < 25) {
          retry.count += 1;
          win.setTimeout(retry.fn, 200);
        }
        return false;
      }

      // 云面板的当前值，和 CLOUD 对象分开存：关掉云之后滑杆位置要留在原处
      // opacity：0 = 全透明，100 = 最实（与引擎里的映射一致，默认拉满才看得见云）
      // 初值一律从存储取，绝不能再写死 —— 写死就是「重启归零」的根。
      // 老用户第一次升级时 v1 里没有这几个键，normalize 会用 DEFAULTS 补上，
      // 补的正是原来写死的那组（150 / 0 / 0 / 100 / 100 / true），画面不变。
      function cloudFromSettings() {
        const s = readSettings();
        return {
          enabled: s.cloudEnabled,
          auto: s.cloudAuto,
          amount: s.cloudAmount,
          density: s.cloudDensity,
          unite: s.cloudUnite,
          opacity: s.cloudOpacity,
          wind: s.cloudWind,
        };
      }
      const cloudUI = cloudFromSettings();
      const cloudRetry = { count: 0, fn: () => pushCloud() };

      // 驱动层推云的平滑量：0..1，一阶低通。
      // 气压信号本身在 2 秒拍里就会抖动，直接把 (fall - rise)*30 推给云量，
      // 云量会每拍跳 ±30 → mask 跳 → 太阳透光跳 → 用户看到「太阳在闪」。
      // 这里把推拉量压成慢变量（每拍只走 15%），云量变成缓慢漂移而不是阶梯跳。
      let cloudDrivePush = 0;

      // 上一次推出去的云量目标。驱动层每 2 秒会调一次 pushCloud，
      // 如果每次都无脑 __ossCloudSet，引擎的 CLOUD.level 会不停重新缓动，
      // 整片云一直在「追目标」，天空持续微抖 —— 云背后的月亮星星就跟着时隐时现。
      // 目标没变就不推，让引擎自己跑完缓动后静止下来。
      let lastCloudAmount = NaN;

      function pushCloud(force) {
        if (!waitForEngine(win.__ossCloudSet, cloudRetry)) return;
        cloudRetry.count = 0;
        if (!cloudUI.enabled) {
          win.__ossCloudSet({ enabled: false });
          return;
        }
        // 闪电连锁 · 云这一路。
        //   平时 / 闪电关：原样推用户的值 + 气压升降微调（平滑后）
        //   雷雨昏暗    ：amount 150、density 100、wind 100、storm 1（云色压成铅灰）
        // 雷雨昏暗只「压暗」，不改形状：团结度/透明度保持用户设置。
        // 逐参数判断：被你接管的那个用你的值，其余照常联动。
        // 「!taken.x ? 联动值 : 用户值」—— 用户没碰过就按联动走。
        if (stormDim < 0.5) {
          // 驱动层接入：气压降 → 生云、气压升 → 散云。
          // 只加在「用户没接管 amount」时，幅度收敛到 ±12（原来是 ±30，那会让云量
          // 每拍跳一大截，太阳被闪）；再经 cloudDrivePush 低通过滤。
          const press = getPressureSignal();
          const target = taken.amount ? 0 : (press.fall - press.rise) * 12;
          // 平滑后再钳一次。
          // 没有上限的话，气压长期单向（比如一直上升）会让 cloudDrivePush 一路漂到
          // 负几十甚至上百，把用户的云量整个抵消掉 —— 表现就是「云完全没了」。
          // ±30 是「气压能把云推走多少」的合理范围，再多就该由用户滑杆决定。
          cloudDrivePush += (target - cloudDrivePush) * 0.15;
          cloudDrivePush = Math.max(-30, Math.min(30, cloudDrivePush));
          // 夜云衰减：入夜后天上的云淡下去，月亮和星星才有机会露出来。
          // 但只在用户「没接管云量」时生效 —— 用户拉过滑竿就说明他要的就是这个量，
          // 夜里悄悄把他设的 100 压成 55 是越权（铁律：不碰用户滑杆）。
          let nightFactor = 1;
          if (!taken.amount) {
            const day = readInput("__ossState", (s) => (s ? s.daylight / 100 : NaN));
            if (day.ok) {
              // 太阳低于 30% 开始让云变薄，10% 以下完全生效
              nightFactor = 0.55 + 0.45 * Math.min(1, Math.max(0, (day.value - 0.10) / 0.20));
            }
          }
          const nextAmount = Math.min(150, Math.max(0, (cloudUI.amount + cloudDrivePush) * nightFactor));
          // 目标没变（<0.5 的差异）就不重复推：引擎那边的缓动已经到位，再推只会让它一直抖
          if (force !== true && Math.abs(nextAmount - lastCloudAmount) < 0.5) return;
          lastCloudAmount = nextAmount;
          win.__ossCloudSet({
            ...cloudUI,
            amount: nextAmount,
            storm: 0,
          });
          return;
        }
        win.__ossCloudSet({
          ...cloudUI,
          amount: taken.amount ? cloudUI.amount : 150,
          density: taken.density ? cloudUI.density : 100,
          wind: taken.wind ? cloudUI.wind : 100,
          // storm 必须保持 0。
          // 引擎里 clearSky = 1 - uCloudStorm 同时乘在星星和月亮上：
          //   col += starField(d, uv, dark * clearSky)
          //   col += moonLight(d, clearSky) * uMoonDiscScale
          // 一旦 storm 变 1，clearSky = 0，月亮和星星直接乘没了 ——
          // 而且雷雨状态是常驻的（闪电开 + 雨），整段夜晚都没有天体。
          // 所以「雷雨昏暗」只用光效那一路（pushSun 里 dim 压太阳），不碰 storm。
          // storm 只在真正的雷暴态才该亮，那由驱动层的上升气流另行判断。
          storm: 0,
        });
      }

      function renderCloud() {
        if (cloudEnabledBox) cloudEnabledBox.checked = cloudUI.enabled;
        if (cloudAmount) cloudAmount.value = String(cloudUI.amount);
        if (cloudAmountValue) cloudAmountValue.textContent = String(cloudUI.amount);
        if (cloudDensity) cloudDensity.value = String(cloudUI.density);
        if (cloudDensityValue) cloudDensityValue.textContent = String(cloudUI.density);
        if (cloudUnite) cloudUnite.value = String(cloudUI.unite);
        if (cloudUniteValue) cloudUniteValue.textContent = String(cloudUI.unite);
        if (cloudOpacity) cloudOpacity.value = String(cloudUI.opacity);
        if (cloudOpacityValue) cloudOpacityValue.textContent = String(cloudUI.opacity);
        if (cloudWind) cloudWind.value = String(cloudUI.wind);
        if (cloudWindValue) cloudWindValue.textContent = String(cloudUI.wind);
      }

      function bindCloud(node, key, type) {
        if (!node) return;
        node.addEventListener(type || "input", () => {
          cloudUI[key] = Number(node.value);
          // 只接管这一个参数，其余照常联动
          if (key in taken) taken[key] = true;
          // 立刻落盘：这是原来缺的那一句。没有它，滑杆只改内存，重启就没了。
          commit({ ["cloud" + key.charAt(0).toUpperCase() + key.slice(1)]: cloudUI[key] });
          pushCloud(true);
          renderCloud();
        });
      }
      bindCloud(cloudAmount, "amount");
      bindCloud(cloudDensity, "density");
      bindCloud(cloudUnite, "unite");
      bindCloud(cloudOpacity, "opacity");
      bindCloud(cloudWind, "wind");
      if (cloudEnabledBox) {
        cloudEnabledBox.addEventListener("change", () => {
          cloudUI.enabled = cloudEnabledBox.checked;
          // 显隐也要落盘：不然你关掉云，重启后它又自己冒出来
          commit({ cloudEnabled: cloudUI.enabled });
          pushCloud(true);
          renderCloud();
        });
      }
      // 「云自动」UI 已移除（见渲染处的说明）。cloudUI.auto 仍从设置读，
      // 恒为默认 true，引擎那边的云生命周期照常跑。

      // ---- 光控件：只保留开关 + 光晕强度 + 光晕半径 ----
      // 滑杆统一 0..100，推给引擎前按各自区间换算；引擎侧 __ossSunSet 还会再钳一次。
      // 散射密度 / 采样步数不再暴露：前者范围窄调不出差别，后者是性能参数不该给用户。
      const sunEnabledBox = q("#oss-sun-enabled");
      const sunGlow = q("#oss-sun-glow");
      const sunGlowValue = q("#oss-sun-glow-value");
      // 太阳亮度：直接控制太阳本体（sunDiscScale），原来没有独立滑杆
      const sunBrightRange = q("#oss-sun-bright");
      const sunBrightValue = q("#oss-sun-bright-value");
      // 月亮亮度：控制月亮本体 + 月光反光（moonDiscScale），新增
      const moonBrightRange = q("#oss-moon-bright");
      const moonBrightValue = q("#oss-moon-bright-value");
      // 星星亮度滑杆：独立于太阳那一路
      const starBrightRange = q("#oss-star-bright");
      const starBrightValue = q("#oss-star-bright-value");
      const sunRadius = q("#oss-sun-radius");
      const sunRadiusValue = q("#oss-sun-radius-value");

      // 滑杆位置（0..100）与真实值分开存：开关关掉后位置要留在原处
      // radius 区间 0..0.3，位置 33 就是 0.099；0.1 落在位置 33.33，取 33 最接近实测最佳。
      // 默认值：亮度滑杆 50 → sunDiscScale 1.0（标准），半径滑杆 67 → 0.012。
      // 半径上限 0.018 —— 再大光晕就占半个屏幕，不像太阳了。
      // 亮度别设低于 15（=0.3），太阳会淹没在天空底色里看不见。
      // sunBright / moonBright 是滑杆位置 0..100，换算成 0..2 倍。
      // 50 = 1.0 倍（标准）。太阳本体 1.0 就是引擎默认；月亮 1.0 是原样。
      // 四根滑杆的位置全部从存储取，不再写死。老用户第一次升级时 v1 里没有
      // 这几个键，normalize 会补成 DEFAULTS（50 / 50 / 6 / 100），和原来一致。
      const _sunSaved = readSettings();
      const sunUI = {
        enabled: true,
        glow: _sunSaved.glow,
        radius: _sunSaved.radius,
        sunBright: _sunSaved.sunBright,
        moonBright: _sunSaved.moonBright,
      };
      // 「太阳亮度」滑杆 = 在原有的 sunDiscScale 上乘一个倍率（0..2，50 = 1.0）。
      // 注意：sunDiscScale 的取值仍然沿用历史写法（接光晕值），不要替换它，
      // 只允许乘倍率。替换过一次，太阳直接放大 8~11 倍、光晕消失。
      // glowIntensity 一律不推，让引擎保留默认 1.0，光晕才和原来一样。
      const sunRetry = { count: 0, fn: () => pushSun() };
      // 雨雾柔化的平滑值：0..1，一阶低通。太阳只跟它的慢趋势，不跟单拍噪声。
      let wetSmooth = 0;

      const SUN_MAP = {
        glow: [0, 2],
        radius: [0, 0.018],
        sunBright: [0, 2],
        moonBright: [0, 2],
      };
      // 半开区间换算：pos/100 取到 0.99 时，radius 得 0.297，不会越界
      function sunReal(key, pos) {
        const range = SUN_MAP[key];
        const t = Math.min(100, Math.max(0, Number(pos) || 0)) / 100;
        return range[0] + (range[1] - range[0]) * t;
      }
      // 千分位取整，避免浮点算出 0.09900000000000001 这类值显示成异常数字
      const sunRadiusLabel = (pos) => (Math.round(sunReal("radius", pos) * 1000) / 1000).toFixed(3);

      // 地形反射率的读口。pushSun 在 apply 早期就会被 paint() 调用，
      // 那时 TERRAIN_LABELS / driveTerrain 还没声明（const/let 的 TDZ 会直接抛错）。
      // 用 var 占位提前给出默认值，等驱动层落地后再由 syncTerrainReflect 填充。
      var terrainReflectRef = { reflectivity: 1.0, terrain: "ocean" };
      function syncTerrainReflect() {
        const labels = TERRAIN_LABELS[driveTerrain];
        if (labels && Number.isFinite(labels.reflectivity)) {
          terrainReflectRef.reflectivity = labels.reflectivity;
          terrainReflectRef.terrain = driveTerrain;
        }
      }

      function pushSun() {
        if (!waitForEngine(win.__ossSunSet, sunRetry)) return;
        sunRetry.count = 0;
        // 闪电连锁 · 光这一路（完整链路见 paint 上方的大段注释）。
        // 雷雨昏暗时太阳钻进云里：本体 ×0.3、光晕 ×0.35、光束 ×0.35。
        // 光效开关（sunUI.enabled）始终由用户说了算，昏暗态只乘系数，不强行关掉。
        // 雷暴压暗强度 0..1（已平滑）。0 = 不压，1 = 压到最暗。
        const dim = stormDim;
        // 雨反哺光：雨大时空气里全是水，太阳被雨幕「柔化」而不是「吞掉」——
        //   光晕变大变弥散（水滴散射，不是云遮挡），
        //   本体和光束略降，但保留轮廓。
        // 这和闪电的「压没」是两种氛围：雨是朦胧，闪电是吞噬。
        // 光晕仍然锁在面板滑杆的 0.018 上限内（那是原作者划的「再大就占半个屏幕」），
        // 雨雾只把它推到上限，不突破。
        // ⚠ 必须平滑：downpour 是雨量预算除以 2800 的瞬时值，会随云量、气压降
        // 甚至一帧的滴数重建而抖动。直接拿它乘光效 = 太阳每秒闪好几次。
        // 这里用一阶低通把 wet 压成慢变量（约 1.5 秒跟到位），太阳只随雨势的
        // 大趋势变化，不随单拍噪声跳。
        const rawWet = Math.max(0, Math.min(1, engine.getDownpour()));
        wetSmooth += (rawWet - wetSmooth) * 0.12;
        if (Math.abs(rawWet - wetSmooth) < 0.002) wetSmooth = rawWet;
        const wet = wetSmooth;
        const baseGlow = sunReal("glow", sunUI.glow);
        const baseRadius = sunReal("radius", sunUI.radius);
        // 「太阳亮度」滑杆的倍率（0..2，50 = 1.0）。
        // 它同时作用于太阳本体（sunDiscScale）和环境光（effectGlobalScale），
        // 这样拉高才会「整个场景亮起来」，而不是只有太阳变刺眼。
        const lightK = sunReal("sunBright", sunUI.sunBright);
        // 地形反射率（光读地形标签）：反射率高的地面把光打回来，光效更亮；
        // 沙漠吸光，光就压下去。系数只作用在光晕与光束上，不动太阳本体尺寸
        // （本体尺寸动一次就会穿帮，见下面 sunDiscScale 的说明）。
        const reflectivity = terrainReflectRef.reflectivity;
        // 0..1 → 0.72..1.10：海面(1.0)略亮、森林(0.6)中性、沙漠(0.35)压暗
        const reflectK = 0.72 + reflectivity * 0.38;
        // 先在「用户值」上叠雨雾柔化，再叠闪电的吞没，两者不互相覆盖
        // 【雨不再压暗】暗不暗只由云量决定。
        // 原来这里乘了 (1 - 0.25*wet)：下雨就压光晕、压环境光，雨一停立刻弹亮 ——
        // 那就是「阴天一瞬间变晴」的来源。湿度和亮度是两条独立的物理量，
        // 不该让雨势直接拧灯泡。云多了自然就暗，那是云该管的事。
        // 保留的只有「雨雾柔化」：光晕变大变弥散（水滴散射），这是可见的物理现象，
        // 而且它只改形状不改亮度，不会让画面忽明忽暗。
        const glowAfterRain = baseGlow * reflectK;
        const radiusAfterRain = Math.min(0.018, baseRadius * (1 + 2.2 * wet));
        // 光效开关是用户明确的指令，联动不能把它压到「看着像没开」。
        // 原来的 0.35 在昏暗画面里几乎不可见，用户会以为勾选框坏了。
        // 打开时给 0.75：依然明显弱于晴天，但一眼能看出「开了」。
        // 光晕半径也不归零（原来直接设 0），保留一个小半径，开关才有可见的落点。
        win.__ossSunSet({
          // 原样保留：太阳本体接的是光晕值（历史如此），别动它。
          // 动过一版会直接把太阳放大 8 倍、光晕消失，肉眼立刻能看出穿帮。
          // 「太阳亮度」滑杆只是在它上面乘一个倍率（默认 1.0 = 完全不变），
          // 不再是替换值。这样默认状态下和改动之前逐像素一致。
          // 压暗改成按 dim 插值：0 时原样，1 时压到 60%（原来直接 30%，太狠了）。
          sunDiscScale: glowAfterRain * (1 - 0.4 * dim) * sunReal("sunBright", sunUI.sunBright),
          glowRadius: baseRadius * (1 - 0.25 * dim) * (1 + 2.2 * wet),
          // 月亮亮度：0..2 倍，50 = 1.0（原样）。
          // 引擎在 moonLight 的调用处乘它，整体缩放月盘 / 月晕 / 大气辉光，
          // 不碰月亮的几何计算，所以既不会糊，也不会消失。
          moonDiscScale: sunReal("moonBright", sunUI.moonBright),
          // 开关只关光晕和光束，太阳本体不受影响 ——
          // 太阳是本来就该在天上的天体，不该被一个「光效」开关抹掉。
          //
          // 【环境光也受「太阳亮度」影响 —— 这是「环境光不够给力」的正解】
          // effectGlobalScale 在着色器里就是 uLightGlobal，它是：
          //   · 天光项 skyLight * 0.85 * (0.45 + 0.55 * uLightGlobal)
          //   · 草/地面的 shadeLight
          // 也就是说【只有它能整体提亮环境】，而太阳亮度滑杆原来只作用于太阳本体
          // （sunDiscScale），所以拉高只会让太阳刺眼，草和地面还是暗的。
          // 现在把太阳亮度的倍率（0..2，默认 1.0）也乘进来：
          //   50 → 1.0 倍（和以前完全一致）
          //   100 → 2 倍环境光（引擎侧 clamp 到 1.8，防止草地过曝）
          // 环境光不再随雨势变化：只由用户滑杆和雷暴压暗决定。
          effectGlobalScale: sunUI.enabled ? lightK * (1 - 0.35 * dim) : 0,
        });
      }

      function renderSun() {
        if (sunEnabledBox) sunEnabledBox.checked = sunUI.enabled;
        if (sunGlow) sunGlow.value = String(sunUI.glow);
        if (sunGlowValue) sunGlowValue.textContent = sunReal("glow", sunUI.glow).toFixed(2);
        if (sunBrightRange) sunBrightRange.value = String(sunUI.sunBright);
        if (sunBrightValue) sunBrightValue.textContent = sunReal("sunBright", sunUI.sunBright).toFixed(2);
        if (moonBrightRange) moonBrightRange.value = String(sunUI.moonBright);
        if (moonBrightValue) moonBrightValue.textContent = sunReal("moonBright", sunUI.moonBright).toFixed(2);
        if (sunRadius) sunRadius.value = String(sunUI.radius);
        // 半径区间是 0..0.3，用千分位取整后固定三位显示，33 → 0.099
        if (sunRadiusValue) sunRadiusValue.textContent = sunRadiusLabel(sunUI.radius);
      }

      function bindSun(node, key) {
        if (!node) return;
        node.addEventListener("input", () => {
          sunUI[key] = Number(node.value);
          // 光滑杆归用户管：动了就接管这一路（云那边照常联动）
          taken.sun = true;
          // 落盘：太阳亮度和月亮亮度都要记住，不然重启归零。
          // 光晕和半径本来就没存，这次一并存上，面板上所有滑杆总算都在 v1 里了。
          commit({ [key]: sunUI[key] });
          pushSun();
          renderSun();
        });
      }
      bindSun(sunGlow, "glow");
      bindSun(sunRadius, "radius");
      bindSun(sunBrightRange, "sunBright");
      bindSun(moonBrightRange, "moonBright");

      // ---- 星星亮度：独立一路，不受太阳联动（雷雨昏暗、用户接管）影响 ----
      // 位置 0..100 直接映射成引擎里 0..1 的稠密度，默认 55。
      // 初值从存储取（和云那批一样），不然每次重启都回到 55，用户调好的亮度白调。
      const starUI = { bright: readSettings().starBright };
      const starRetry = { count: 0, fn: () => pushStar() };
      function pushStar() {
        if (!waitForEngine(win.__ossStarSet, starRetry)) return;
        starRetry.count = 0;
        win.__ossStarSet(starUI.bright / 100);
      }
      function renderStar() {
        if (starBrightRange) starBrightRange.value = String(starUI.bright);
        if (starBrightValue) starBrightValue.textContent = String(starUI.bright) + "%";
      }
      if (starBrightRange) {
        starBrightRange.addEventListener("input", () => {
          starUI.bright = Number(starBrightRange.value);
          // 落盘：这是原来缺的那一句，星星滑杆以前只改内存。
          commit({ starBright: starUI.bright });
          pushStar();
          renderStar();
        });
      }
      renderStar();
      pushStar();
      if (sunEnabledBox) {
        sunEnabledBox.addEventListener("change", () => {
          sunUI.enabled = sunEnabledBox.checked;
          // 勾选框也算用户自己动手，交给用户
          taken.sun = true;
          pushSun();
          renderSun();
        });
      }

      // ======================================================================
      //  驱动层 · 第 1 场：温度
      //  设计原则：以观感为准，不做完整物理模拟。
      //  温度 = 辐射/昼夜（直读 daylight）− 云遮（直读 mask）+ 地形热容（一阶松弛）
      //  刻意不做的两项：
      //    T⁴ 长波辐射  —— ±5°C 范围内与线性的差异 <2%，肉眼不可见
      //    2~3 小时热惯性 —— 60 秒一轮的昼夜循环下没有可观察意义
      //  错误处理：坏输入返回 NaN 并打 [drive_bad_input]，不静默填默认值；
      //            连坏 3 拍降级、连好 2 拍恢复；探针 DRIVE_DEBUG 默认 null（零注入）。
      // ======================================================================

      const DRIVE_LOG = "[dsh-weather-sandbox:drive]";
      const DRIVE_DEBUG = null;   // null = 不注入探针；调试改成 "TEMP"

      const DRIVE_CONFIG = Object.freeze({
        grid: 16,                 // 数组按 grid*grid 动态生成，降级到 8 无需改这里
        slowMs: 2000,             // 水汽/气压/效果推送的慢拍
        fastMs: 500,              // 温度快拍：昼夜 60 秒一轮时温度 0.83°C/秒，2 秒拍太糙
        kCool: 0.18,              // 云量满时的降温幅度（归一温标）
        edgeWarm: 0.06,           // 周期边界回暖：贴边格比中心暖一点（海岸效应，给网格造梯度）
        // 地形热容三档。数值是「每秒」的松弛速率，在 stepTemperature 里乘 dt 使用，
        // 所以快拍改成 500ms 时实际松弛速度不变（否则会突然快 4 倍）。
        heatRate: { ocean: 0.05, desert: 0.22, forest: 0.10, grass: 0.14 },
        displayMin: -20, displayMax: 40,                        // 归一 0..1 → °C
        degradeAfter: 3, recoverAfter: 2,
      });

      // 当前地形。「ocean」是插件原本的地面；用户勾上「显示草地」后切到「grass」，
      // 于是天气驱动层的蒸发率/热容/凝结核/落点表现全部跟着换一套。
      // ⚠ 用 let 而不是 const：地形可切换。
      let driveTerrain = "ocean";
      // 由 pushGround 每拍更新（见下方 syncTerrain）
      function setDriveTerrain(name) {
        if (name === driveTerrain) return
        if (!TERRAIN_LABELS[name]) return
        driveTerrain = name
        try { driveSignal("ui", { step: "terrain_switch", terrain: name }) } catch (e) { /* 日志不影响运行 */ }
      }
      const gridN = DRIVE_CONFIG.grid;
      const gridCount = gridN * gridN;

      // 状态：T 是场，rate 是每拍变化率；降级计数与用户参数分离（照抄 sunPass）
      const driveState = {
        T: null, rate: null, tick: 0,
        bad: 0, good: 0, degraded: false,
      };
      // 潜热偏移：降水放出的热量累加在这里，再加到温度目标上。
      // 单独存是为了它能「累加后缓慢衰减」—— 直接改 T 会被下一拍的松弛抹掉。
      let latentOffset = 0;

      // 分层存活信号：四层 [load] → [factory] → [apply] → [ui]，全部可 grep
      function driveSignal(layer, detail) {
        console.info(DRIVE_LOG, "[" + layer + "]", detail);
      }

      // 归一 0..1，坏值给 NaN（绝不回退默认值）
      const unit = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : NaN);

      // 输入读取统一模板：存在性 → 调用异常 → 取值 NaN，三种坏法都给可读 reason
      function readInput(fnName, pick) {
        if (typeof win[fnName] !== "function") return { ok: false, reason: fnName + "_missing" };
        let raw;
        try { raw = win[fnName](); } catch (error) { return { ok: false, reason: fnName + "_threw" }; }
        const value = pick(raw);
        if (!Number.isFinite(value)) return { ok: false, reason: fnName + "_nan" };
        return { ok: true, value: value };
      }

      // 环境输入：一次读取，三场共用。
      // 原来温度、水汽、气压各自 readInput("__ossState") 和 ("__ossCloud")，
      // 同一个拍里读 3 遍同样的东西 —— 收成一次，坏输入也只记一次账。
      function readEnv() {
        const day = readInput("__ossState", (s) => (s ? s.daylight / 100 : NaN));
        const cloud = readInput("__ossCloud", (c) => (c ? c.mask : NaN));
        return { day, cloud, ok: day.ok && cloud.ok, reason: !day.ok ? day.reason : cloud.reason };
      }

      // 容量函数归温度场：温度越高空气装的水汽越多（感知版指数，不做克劳修斯-克拉佩龙）
      const saturationCapacity = (t) => (Number.isFinite(t) ? 0.35 + 0.65 * Math.pow(unit(t), 1.6) : NaN);

      // 降级状态机：连坏 degradeAfter 拍降、连好 recoverAfter 拍恢复，只报两次
      function trackInput(ok, reason) {
        const S = driveState;
        if (ok) {
          S.bad = 0; S.good += 1;
          if (S.degraded && S.good >= DRIVE_CONFIG.recoverAfter) {
            S.degraded = false;
            console.info(DRIVE_LOG, "[drive_recovered]", { tick: S.tick });
          }
          return true;
        }
        S.good = 0; S.bad += 1;
        if (S.bad === 1 || S.bad === DRIVE_CONFIG.degradeAfter) {
          console.warn(DRIVE_LOG, "[drive_bad_input]", { reason: reason, consecutive: S.bad, hasField: S.T !== null });
        }
        if (S.bad >= DRIVE_CONFIG.degradeAfter && !S.degraded) {
          S.degraded = true;
          console.warn(DRIVE_LOG, "[drive_degraded]", { reason: reason, tick: S.tick });
        }
        return false;
      }

      // 一拍：读两路输入 → 降级判定 → 地形热容 → 一阶松弛 → 变化率
      // 温度场：整个生态的源头。容量（水汽能装多少）、雨雪形态、融雪速度都从它派生。
      // 完整依赖关系见文件头部「生态联动总图」。
      function stepTemperature() {
        const env = readEnv();
        if (!trackInput(env.ok, env.reason)) return false;
        const day = env.day, cloud = env.cloud;

        let heat = DRIVE_CONFIG.heatRate[driveTerrain];
        if (!Number.isFinite(heat)) {
          console.warn(DRIVE_LOG, "[terrain_unknown]", { terrain: driveTerrain, fellBackTo: "forest" });
          heat = DRIVE_CONFIG.heatRate.forest;
        }
        // 目标温：由「温度滑杆」决定，不再直接跟随 daylight。
        // 滑杆是用户显式设置的天气状态，驱动层向它松弛（约几百毫秒到位），
        // 所以拉滑杆能看到温度「追过去」，而不是瞬间跳变。
        // 云遮仍会让实际温度略低于目标 —— 这是保留的一点点真实感。
        // 潜热偏移：凝结放出的热量累加在目标之上，然后缓慢散去（否则会无限升温）。
        // 这就是「降水 → 放热 → 温度升 → 容量增 → 蒸发多」那条闭环的耦合点。
        const sliderNorm = effectiveSlider("tempPos") / 100;
        latentOffset *= 0.94;      // 每拍散掉 6%，约 8 秒衰减完
        const base = unit(sliderNorm) - unit(cloud.value) * DRIVE_CONFIG.kCool + latentOffset;

        if (!driveState.T) {
          driveState.T = new Float32Array(gridCount);
          driveState.rate = new Float32Array(gridCount);
          for (let i = 0; i < gridCount; i += 1) driveState.T[i] = base;
        } else {
          const T = driveState.T, R = driveState.rate, prev = new Float32Array(T);
          // 一阶松弛按真实时间走：heat 是「每秒」的速率，乘本次间隔秒数后钳到 0..1。
          // 这样快拍 500ms / 慢拍 2s 切换时，温度追赶目标的速度保持不变。
          const dtSec = Math.min(1, Math.max(0.05, DRIVE_CONFIG.fastMs / 1000));
          const step = Math.min(1, heat * dtSec * 20);
          for (let i = 0; i < gridCount; i += 1) {
            // 周期边界：左右接、上下接 —— 网格两侧的温差沿最短路径传递（列环绕）。
            const x = i % gridN;
            const wrap = Math.min(x, gridN - x) / gridN;   // 0（贴边）..0.5（居中）
            const target = base + (1 - wrap) * DRIVE_CONFIG.edgeWarm;
            T[i] = unit(T[i] + (target - T[i]) * step);
            R[i] = T[i] - prev[i];
          }
        }
        driveState.tick += 1;

        if (DRIVE_DEBUG === "TEMP") {
          const mid = driveState.T[gridCount >> 1];
          console.info(DRIVE_LOG, "[probe:TEMP]", {
            tick: driveState.tick, daylight: unit(day.value), cloud: unit(cloud.value),
            target: base, center: mid,
            displayC: Math.round(DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * mid),
          });
        }
        return true;
      }
      // ======================================================================
      //  驱动层 · 第 2 场：水汽
      //  水汽不是单个标量，而是一个循环中的主动量。三态并存：
      //    vapor     （气态，看不见）
      //    cloudDrop （液态，云的原料）
      //    snowDrop  （固态，雪的原料）
      //  温度决定凝结走向哪一态：低温走固态，高温走液态。
      //  本模块承担的职责：
      //    ①三态     三块数组并存，按温度分流
      //    ②输送     读风场网格（有则按格取，无则退回单值风）
      //    ③饱和     cap = saturationCapacity(T)；凝结核降低凝结门槛（地形给）
      //    ④循环     蒸发 → 凝结 → 降水 → 回地面，闭合
      //    ⑤接口     读温度（定容）、风场（输送）；产出云（原料）与雨（前身）
      //    ⑥守恒     每拍核算 total，漂移超阈值打 [vapor_drift]
      //  已知的模型局限（按此设计，不是缺陷）：
      //    静风时靠扩散、有凝结核时低饱和也凝结、封闭系统无蒸发源时循环耗尽。
      // ======================================================================
      // ② 成核位点分布：一次性生成的稳定噪声场（0..1）。
      // 表示「尘埃/核在空间上的疏密」：密的地方云先长出来，疏的地方一直干净。
      // 不随时间变 —— 尘埃不会自己乱飘；换地形时只在密度上缩放，分布不变。
      const nucleiField = (() => {
        const a = new Float32Array(gridCount);
        let seed = 20251028;
        const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const raw = new Float32Array(gridCount);
        for (let i = 0; i < gridCount; i += 1) raw[i] = rand();
        // 3×3 平滑两遍，变成低频的一团团「核密集区」
        for (let pass = 0; pass < 2; pass += 1) {
          for (let y = 0; y < gridN; y += 1) {
            for (let x = 0; x < gridN; x += 1) {
              let sum = 0, n = 0;
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  const xx = (x + dx + gridN) % gridN;
                  const yy = (y + dy + gridN) % gridN;
                  sum += raw[yy * gridN + xx]; n += 1;
                }
              }
              a[y * gridN + x] = sum / n;
            }
          }
          raw.set(a);
        }
        return a;
      })();

      const VAPOR = {
        vapor: null,      // 气态水汽 0..1（原 H）
        cloudDrop: null,  // 液态云滴 0..1（成云原料）
        snowDrop: null,   // 固态冰晶 0..1（成雪原料）
        nuclei: null,     // 凝结核 0..1（地形给，全场恒定值按格铺开）
        Ha: null,         // 整层水汽 0..1（柱累计）
        sat: null,        // 饱和布尔网格
        precip: 0,        // 本拍降水率 0..1（给雨）
        total: 0,         // 守恒核算：三态总量
        drift: 0,         // 相对初始总量的漂移
        latentHeat: 0,    // 本拍回授给温度场的潜热（归一温度增量）
        tick: 0,
      };

      // 地形四标签（海/沙/森）—— 只声明，不写配合逻辑；天气模块读标签自己分支。
      // nuclei：凝结核密度。海面空气干净（低）、沙地尘埃多（高）、森林居中。
      // evap：蒸发率。海边水汽必须能「顶到容量以上」才谈得上饱和成云，
      //       所以海面给得足够高（0.035），沙漠给得很低（0.004）——「沙漠少蒸发」。
      // reflect：反射率。光读它 —— 海面反光强（光柱更亮），沙地几乎不反光（吸热压亮）。
      //          归一成 0..1 数值，光模块按这个系数缩放太阳光效。
      const TERRAIN_LABELS = Object.freeze({
        ocean:  { reflect: "high",   reflectivity: 1.0,  evap: 0.035,  surface: "splash", heatCap: "high",   nuclei: 0.15 },
        desert: { reflect: "low",    reflectivity: 0.35, evap: 0.004,  surface: "seep",  heatCap: "low",    nuclei: 0.70 },
        forest: { reflect: "medium", reflectivity: 0.60, evap: 0.018,  surface: "drip",  heatCap: "medium", nuclei: 0.40 },
        // 草地地形（本插件的地形层）。数值按草地的物理特性取：
        //   reflectivity 0.55   草的反射率介于沙漠(0.35)和森林(0.60)之间
        //   evap 0.020          比森林略高：草地蒸腾强但不如林地遮阴
        //   heatCap "medium"    草层有热惯性，不如水面但比沙地大
        //   nuclei 0.35         花粉和尘土，凝结核比海面多
        //   surface "grass"     新的落点表现（雨成水珠、雪成堆积），见 SURFACE
        grass:  { reflect: "medium", reflectivity: 0.55, evap: 0.020,  surface: "grass", heatCap: "medium", nuclei: 0.35 },
      });

      const VAP_CFG = Object.freeze({
        transport: 0.004,   // 风送率：每拍输送量
        dryRate: 0.35,      // 降水扣气态水汽的速率
        condenseRate: 0.6,  // 超容量部分每拍凝结成云滴的比例（凝结是主力，不能太小）
        returnRate: 0.30,   // 降水落地后回补气态水汽的比例（闭合循环）
        // 0°C 对应的归一温度：区间 -20..40，所以 0°C = (0+20)/60 ≈ 0.333。
        // 必须和 SNOW_BELOW_C 完全一致 —— 两处阈值不一样会出现「判定为雪但凝结成水」，
        // 表现就是雪看不见（这正是之前的 bug）。
        snowTemp: 1 / 3,
        precipThreshold: 0.12, // 云滴超过此值就降水（沙盒要「拉满湿度必下雨」，门槛不能太高）
        nucleiGain: 0.5,    // 凝结核把有效容量拉低多少：cap_eff = cap * (1 - nuclei*nucleiGain)
        driftWarn: 0.5,     // 总量漂移超过它才告警（避免刷屏）
      });

      // 水汽读数占位对象（var 提升、无 TDZ）：panel 的 500ms 状态刷新可能在
      // 首拍之前就调用 driveRead，直接读 const 的 VAPOR 会抛 ReferenceError。
      var vaporRef = { vapor: null, cloudDrop: null, snowDrop: null, nuclei: null, sat: null, Ha: null, precip: 0 };

      // 水汽场：蒸发 → 凝结 → 降水 → 回地面，闭环。
      // 输入：温度场（给容量）、气压场（给每格的易饱和系数）、风（横向平移）。
      // 输出：precip（降水率）、cloudDrop（云滴）、snowDrop（冰晶）、latentHeat（潜热回授）。
      // 完整依赖关系见文件头部「生态联动总图」。
      function stepVapor() {
        const env = readEnv();
        const wind = readInput("__ossWind", (w) => (w && Number.isFinite(w.x) && Number.isFinite(w.speed) ? w.x * w.speed : NaN));
        // 气压场给降水用：本格气压 + 全场均值（相对偏离才是有效信号）。
        //
        // 【⚠ TDZ 陷阱：不能直接写 PRESSURE / PRES_CFG / typeof PRESSURE】
        // stepVapor（4018 行）早于 PRESSURE（4224 行）/ PRES_CFG（4230 行）的 const 声明。
        // const 在声明前处于 TDZ，任何访问 —— 包括 typeof —— 都会抛 ReferenceError。
        // （typeof 只能挡住「完全没声明」的变量，挡不住 TDZ。）
        // 一旦抛错，整个 stepVapor 中断，雨雪就完全不下，而外层 try/catch 只留一行警告。
        //
        // 【正解】用 pressureRef —— 它是 var 声明（4221 行），有变量提升，
        // 提前访问只是 undefined，不会抛错；气压场就绪后 stepPressure 会填好 .field。
        // 查 .field 就能知道「气压场到底起来了没有」。
        const pr = pressureRef;
        const PRESS_P = pr && pr.field ? pr.field : null;
        // rainGain 从 DEFAULTS 侧的常量读不到（同为 const），这里直接写死同一个值。
        // 改 PRES_CFG.rainGain 时记得同步这里 —— 目前两处都是 0.8。
        const rainGain = 0.8;
        let PRES_MEAN = 0;
        if (PRESS_P) {
          let psum = 0;
          for (let i = 0; i < gridCount; i += 1) psum += PRESS_P[i];
          PRES_MEAN = psum / gridCount;
        }
        if (!VAPOR.vapor) {
          const labels0 = TERRAIN_LABELS[driveTerrain] || TERRAIN_LABELS.forest;
          VAPOR.vapor = new Float32Array(gridCount).fill(0.5);
          VAPOR.cloudDrop = new Float32Array(gridCount);
          VAPOR.snowDrop = new Float32Array(gridCount);
          VAPOR.nuclei = new Float32Array(gridCount).fill(labels0.nuclei);
          VAPOR.Ha = new Float32Array(gridCount).fill(0.35);
          VAPOR.sat = new Uint8Array(gridCount);
          VAPOR.total = 0.5 * gridCount;
        }
        if (!env.ok || !wind.ok) {
          VAPOR.tick += 1;
          trackInput(false, env.ok ? wind.reason : env.reason);
          return false;
        }
        trackInput(true, null);

        const labels = TERRAIN_LABELS[driveTerrain] || TERRAIN_LABELS.forest;
        const evap = labels.evap;
        const V = VAPOR.vapor, CD = VAPOR.cloudDrop, SD = VAPOR.snowDrop;
        // ② 成核位点：凝结核不是全场均匀，而是按空间分布聚成「位点」。
        // 均匀的核会让整片天空同时凝结（云一起长、一起散），很不真实；
        // 有疏有密的位点才会让云「一处一处地长出来」。
        // 分布用一次性生成的稳定噪声场 × 地形给的密度，不随时间变（尘埃不该乱飘）。
        const baseNuclei = labels.nuclei;
        for (let i = 0; i < gridCount; i += 1) {
          VAPOR.nuclei[i] = baseNuclei * (0.35 + 0.65 * nucleiField[i]);
        }
        const NN = VAPOR.nuclei, S = VAPOR.sat;
        const windX = wind.value;
        // 湿度滑杆 = 相对饱和度的位置。
        // 映射必须让「滑杆 70」真的下起雨来，否则用户拉 70 看不到雨会以为坏了。
        // 曲线（容量的百分比）：
        //   0   → 40%   明显干
        //   30  → 72%   有点湿，不饱和
        //   50  → 92%   接近饱和
        //   70  → 108%  已饱和（下）
        //   100 → 140%  下得很猛
        // 用幂函数：低段平缓，越过 50 之后迅速冲过饱和线。
        const slidedNorm = Math.max(0, Math.min(1, effectiveSlider("humidPos") / 100));
        const humidRatio = 0.40 + Math.pow(slidedNorm, 1.6) * 1.00;

        let sum = 0, precipSum = 0;
        for (let i = 0; i < gridCount; i += 1) {
          const temp = driveState.T ? driveState.T[i] : 0.5;
          // ③ 饱和律：容量由温度给；凝结核降低有效容量（有核时低饱和也能凝结）
          const capRaw = saturationCapacity(temp);
          const cap = capRaw * (1 - NN[i] * VAP_CFG.nucleiGain);

          // ① 湿度滑杆接管：目标 = 本格容量 × 滑杆比例。
          // 这样无论温度多少（容量大小不同），滑杆 100 都必定饱和，
          // 用户拉满就一定能看到降水 —— 这是沙盒必须保证的「所见即所得」。
          //
          // 【生态联动：气压决定这一格有多容易饱和】
          // 物理上低压 = 上升气流 = 空气被抬升冷却 = 更容易凝结成雨；
          // 高压 = 下沉气流 = 空气被压缩增温 = 抑制凝结。
          // 所以按本格气压相对全场均值的偏离，给容量乘一个系数：
          //   低压格 → 有效容量变小 → 同样水汽更容易越过饱和 → 下雨
          //   高压格 → 有效容量变大 → 需要更多水汽才饱和 → 更干
          // 【为什么这里能吃到气压而云量那里吃不到】
          // 云量用的是【全场平均变化】(meanDelta)，正负抵消后几乎为 0；
          // 这里用的是【逐格相对偏离】，是场内的结构，不会被平均掉。
          let pressMod = 0;
          // 用上面算好的 rainGain（常量，无 TDZ），不用 PRES_CFG
          if (PRESS_P && PRES_MEAN > 0 && rainGain > 0) {
            pressMod = (PRES_MEAN - PRESS_P[i]) * rainGain;   // 低压为正
            pressMod = Math.max(-0.35, Math.min(0.35, pressMod));      // 钳住，别把滑杆语义盖掉
          }
          // 【⚠ capEff 必须基于 cap，不是 capRaw】
          // cap 已经含了凝结核的衰减（capRaw * (1 - nuclei*gain)）。
          // 之前写成 capRaw * (1 - pressMod)，把凝结核那部分丢掉，
          // 有效容量凭空大了约 18% —— 结果同样湿度更难饱和，降水变少。
          // 这是「改了气压之后不下雨」的直接原因之一。
          const capEff = cap * (1 - pressMod);
          const target = Math.min(1, capEff * humidRatio);
          const drive = (target - V[i]) * (0.35 + evap * 2);
          let v = V[i] + drive + windX * VAP_CFG.transport;

          // ③ 凝结：超容量部分按温度走液态或固态。
          // 关键：凝结是「超出容量多少就搬走多少」，不是按比例慢慢搬 ——
          // 按比例搬的话每拍只搬一小口，蒸发马上又补回来，云滴永远长不到降水阈值。
          const excess = v - capEff;
          if (excess > 0) {
            const move = excess;                      // 超出的部分整个搬走
            if (temp < VAP_CFG.snowTemp) { SD[i] = Math.min(1, SD[i] + move); }
            else { CD[i] = Math.min(1, CD[i] + move); }
            v -= move;
          }
          // 相态迁移：温度跨过冰点后，已有的液态云滴会冻结成冰晶（不是凭空消失）。
          // 这是三态律「温度是开关」的补全 —— 开关要同时作用于新凝结和已有存量。
          if (temp < VAP_CFG.snowTemp && CD[i] > 0) {
            const freeze = Math.min(CD[i], 0.08);
            CD[i] -= freeze;
            SD[i] = Math.min(1, SD[i] + freeze);
          }

          // ④ 降水：云滴/冰晶长大超过阈值 → 落地；落地后一部分回补气态（闭合循环）
          // 注意要把两种相态都算进去：低温时凝结走的是固态（SD），
          // 只看 CD 会让「冬天拉满湿度却不下雪」，那是错的。
          let precip = 0;
          const liquid = CD[i];
          const solid = SD[i];
          if (liquid > VAP_CFG.precipThreshold) {
            precip += (liquid - VAP_CFG.precipThreshold) * 0.5;
            CD[i] = Math.max(0, liquid - precip);
          }
          if (solid > VAP_CFG.precipThreshold) {
            const snowOut = (solid - VAP_CFG.precipThreshold) * 0.5;
            precip += snowOut;
            SD[i] = Math.max(0, solid - snowOut);
          }
          if (precip > 0) {
            v += precip * VAP_CFG.returnRate;          // 回地面再蒸发
            precipSum += precip;
          }
          // 雪滴融化/升华：温度回暖时固态回退成气态
          if (SD[i] > 0 && temp > VAP_CFG.snowTemp + 0.15) {
            const melt = Math.min(SD[i], 0.05);
            SD[i] -= melt; v += melt;
          }

          V[i] = unit(v);
          S[i] = V[i] >= cap ? 1 : 0;
          // 整层水汽：地面之上较干，随风缓变
          VAPOR.Ha[i] = Math.min(1, Math.max(0, VAPOR.Ha[i] * 0.995 + V[i] * 0.005));
          sum += V[i] + CD[i] + SD[i];
        }

        VAPOR.precip = Math.min(1, precipSum / gridCount * 4);

        // ---- ③ 潜热回授 ----
        // 凝结放热（约 2500 kJ/kg），所以「降水越多，空气越暖」。
        // 这条把一个单向的链变成了闭环：
        //   降水 → 放热 → 温度升 → 容量增大 → 蒸发变多 → 水汽更多 → 更容易降水
        // 回路转起来之后，天气会自己振荡，不需要外部正弦去「演」。
        // 系数 0.06：一个满量降水（precip=1）约让归一温度升 0.06（约 3°C），
        // 再多会自我放大到失控，再少就感受不到。
        if (VAPOR.precip > 0 && driveState.T) {
          const heat = VAPOR.precip * 0.06;
          // 累加到偏移上，由温度场下一拍读入；直接改 T 会被同一拍的松弛抹掉。
          latentOffset = Math.min(0.25, latentOffset + heat);
          VAPOR.latentHeat = heat;
        } else {
          VAPOR.latentHeat = 0;
        }

        // ⑥ 守恒核算：总量应大致守恒（蒸发加、降水减、输送搬）
        const prevTotal = VAPOR.total;
        VAPOR.total = sum;
        VAPOR.drift = Math.abs(VAPOR.total - prevTotal) / Math.max(1e-6, VAPOR.total);
        if (VAPOR.drift > VAP_CFG.driftWarn) {
          console.warn(DRIVE_LOG, "[vapor_drift]", { drift: VAPOR.drift.toFixed(4), prev: prevTotal.toFixed(3), now: VAPOR.total.toFixed(3) });
        }
        VAPOR.tick += 1;
        // 同步给占位对象：面板/外部脚本随时可读，不受 TDZ 影响
        vaporRef.vapor = VAPOR.vapor;
        vaporRef.cloudDrop = VAPOR.cloudDrop;
        vaporRef.snowDrop = VAPOR.snowDrop;
        vaporRef.nuclei = VAPOR.nuclei;
        vaporRef.sat = VAPOR.sat;
        vaporRef.Ha = VAPOR.Ha;
        vaporRef.precip = VAPOR.precip;

        if (DRIVE_DEBUG === "VAPOR") {
          const mid = gridCount >> 1;
          console.info(DRIVE_LOG, "[probe:VAPOR]", {
            tick: VAPOR.tick, vapor: V[mid].toFixed(3), cloudDrop: CD[mid].toFixed(3),
            snowDrop: SD[mid].toFixed(3), nuclei: NN[mid], precip: VAPOR.precip.toFixed(3),
            drift: VAPOR.drift.toFixed(4), total: VAPOR.total.toFixed(2),
          });
        }
        return true;
      }

      // 兼容别名：驱动层内部有些地方仍叫 stepHumidity
      const stepHumidity = stepVapor;

      // 降压 / 升压信号（给云、给雨）。用 var 提前占位：pushCloud 可能在气压场
      // 落地之前就被调用来问「现在气压在升还是在降」，这时读到的就是全 0。
      // 同时缓存中心格读数，让面板读值时不必碰 PRESSURE（避免 TDZ）。
      var pressureRef = { rise: 0, fall: 0, initDegraded: true, center: NaN, field: null };

      // ======================================================================
      //  驱动层 · 第 3 场：气压
      //  气压是整条链的驱动源，所以要最后落地 —— 上游（温度、水汽）就位它才有意义。
      //  本模块的七项职责：
      //    ①生成气压差      噪声给初差 + 方差判据（全场均匀即视为死场）
      //    ②风向            风由高压吹向低压，V ∝ -∇P
      //    ③热力作用        读温度场，热处气压低
      //    ④初始化          按温度算；温度不可用时退化为 P=0.5 均匀场并标记 initDegraded
      //    ⑤边界            周期边界，左右接、上下接
      //    ⑥风环弱反馈      |V| 低于阈值时断开，避免静风区自激
      //    ⑦演化            相位漂移，高压东移、低压西进
      //  对外输出三件：getWindField / getPressureSignal / getPressureDrop
      // ======================================================================
      const PRESSURE = {
        P: null, Prev: null,
        drop: 0, rise: 0, phase: 0,
        initDegraded: false, tick: 0,
      };

      const PRES_CFG = Object.freeze({
        p0: 0.5,
        thermalGain: 0.22,
        driftSpeed: 0.006,
        feedback: 0.004,
        feedbackCut: 0.02,
        deadThreshold: 0.002,
        // 气压对降水的调制强度：气压偏离全场均值 0.1 时，有效容量变化 rainGain*0.1。
        // 0.8 意味着「明显低压」大约让饱和门槛降 20~30% —— 够看得出来，又不会盖过湿度滑杆。
        rainGain: 0.8,
      });

      // 独立噪声：只给气压造初差用，不污染云的 noise。
      // 预生成一张低频噪声场（一次算好，每拍按相位滚动），周期边界平滑。
      let pressNoiseSeed = 1337;
      const pressRand = () => {
        pressNoiseSeed = (pressNoiseSeed * 1103515245 + 12345) & 0x7fffffff;
        return pressNoiseSeed / 0x7fffffff;
      };
      const pressNoise = (() => {
        const a = new Float32Array(gridCount);
        const raw = new Float32Array(gridCount);
        for (let i = 0; i < gridCount; i += 1) raw[i] = pressRand() - 0.5;
        for (let pass = 0; pass < 2; pass += 1) {
          for (let y = 0; y < gridN; y += 1) {
            for (let x = 0; x < gridN; x += 1) {
              let sum = 0, n = 0;
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  const xx = (x + dx + gridN) % gridN;
                  const yy = (y + dy + gridN) % gridN;
                  sum += raw[yy * gridN + xx]; n += 1;
                }
              }
              a[y * gridN + x] = sum / n;
            }
          }
          raw.set(a);
        }
        return a;
      })();

      // 气压场：热力项（温度合成） + 噪声初差 + 相位漂移 + 风环弱反馈。
      // 输出三条：drop/rise（给云量）、逐格 P（给降水容量）、梯度场（给风向）。
      // 【统计量选择】不要用全场平均变化 —— 周期边界下必然抵消。见文件头部总图。
      function stepPressure() {
        const mid = gridCount >> 1;
        const T = driveState.T;
        // ④ 初始化：主路径按温度算；温度场还没起来 → P=0.5 均匀 + 标记
        if (!PRESSURE.P) {
          PRESSURE.P = new Float32Array(gridCount);
          PRESSURE.Prev = new Float32Array(gridCount);
          if (T) {
            for (let i = 0; i < gridCount; i += 1) {
              PRESSURE.P[i] = Math.min(1, Math.max(0, PRES_CFG.p0 - (T[i] - 0.5) * PRES_CFG.thermalGain));
            }
            PRESSURE.initDegraded = false;
          } else {
            PRESSURE.P.fill(PRES_CFG.p0);
            PRESSURE.initDegraded = true;
            console.warn(DRIVE_LOG, "[pressure_init_degraded]", { reason: "temperature_absent", P: PRES_CFG.p0 });
          }
          PRESSURE.Prev.set(PRESSURE.P);
        }

        PRESSURE.Prev.set(PRESSURE.P);
        PRESSURE.phase += PRES_CFG.driftSpeed;
        const drift = Math.sin(PRESSURE.phase) * 0.01;   // 高压东移、低压西进

        // ⑥ 风环弱反馈：风弱了就不喂（|V| 低于阈值 → 0）
        const wind = readInput("__ossWind", (w) => (w && Number.isFinite(w.x) ? w.x * (w.speed || 1) : NaN));
        const windX = wind.ok && Math.abs(wind.value) >= PRES_CFG.feedbackCut ? wind.value : 0;

        const P = PRESSURE.P, Tnext = driveState.T;
        for (let y = 0; y < gridN; y += 1) {
          for (let x = 0; x < gridN; x += 1) {
            const i = y * gridN + x;
            const xw = (x - 1 + gridN) % gridN, xe = (x + 1) % gridN;
            const yw = (y - 1 + gridN) % gridN, ye = (y + 1) % gridN;
            // ③ 热力项：温度变，气压跟着变
            const thermal = Tnext ? -(Tnext[i] - 0.5) * PRES_CFG.thermalGain : 0;
            // ① 噪声初差 + ⑦ 相位漂移
            const noise = pressNoise[i] * Math.cos(PRESSURE.phase) + drift;
            // ⑥ 风环弱反馈：中心差分取梯度
            const gradX = P[y * gridN + xe] - P[y * gridN + xw];
            const localWind = windX * gradX * PRES_CFG.feedback;
            const next = PRES_CFG.p0 + thermal + noise + localWind;
            P[i] = Math.min(1, Math.max(0, P[i] + (next - P[i]) * 0.12));
          }
        }

        // 升降信号：从「全场平均变化」改成「结构量」。
        // 【为什么原来的算法无效】meanDelta 是全场平均，气压场里高低压成对出现，
        // 涨的和跌的互相抵消，实测只有 5e-5，乘 50 再乘 12 之后云量只变 0.05，
        // 面板滑杆范围是 0..150 —— 完全看不见。
        // 【现在用什么】用两个不会被平均掉的量：
        //   · 中心偏离：中心格气压 - 全场均值。中心是低压（<0）说明这片天在酝酿降水。
        //   · 场对比度：全场标准差。对比度越大 = 高低压差越明显 = 天气越活跃。
        // 两者合成 drop / rise：
        //   drop（升云、酝酿降水）= 中心低压程度
        //   rise（散云）           = 中心高压程度
        let pmean = 0;
        for (let i = 0; i < gridCount; i += 1) pmean += P[i];
        pmean /= gridCount;
        let pvar = 0;
        for (let i = 0; i < gridCount; i += 1) pvar += (P[i] - pmean) * (P[i] - pmean);
        pvar /= gridCount;
        const pstd = Math.sqrt(pvar);
        // 中心偏离（负 = 中心低压）
        const centerDev = P[mid] - pmean;
        // 对比度归一：pstd 实测约 0.1 量级，除以 0.1 后钳到 0..1
        const contrast = Math.min(1, pstd / 0.1);
        // 中心低压 → drop（生云）；中心高压 → rise（散云）。都乘上对比度：
        // 场太平（没高低压结构）时即使中心偏低也不该生云。
        // 放大系数 20 → 60：实测中心偏离约 -0.04、对比度 0.46，乘 20 只得 0.37，
        // 再乘 12 进云量才 4.4（滑杆 0..150），还是太弱。乘 60 后到约 1.0，
        // 云量能调 ±12 —— 这是看得出来的量级，同时不会盖过用户滑杆。
        const dropRaw = Math.max(0, -centerDev) * contrast * 60;
        const riseRaw = Math.max(0, centerDev) * contrast * 60;
        PRESSURE.drop = Math.min(1, dropRaw);
        PRESSURE.rise = Math.min(1, riseRaw);
        // 同步到占位对象：云/雨随时可读，不依赖气压场是否已初始化
        pressureRef.rise = PRESSURE.rise;
        pressureRef.fall = PRESSURE.drop;
        pressureRef.initDegraded = PRESSURE.initDegraded;
        pressureRef.center = P[mid];
        pressureRef.field = P;
        PRESSURE.tick += 1;

        // 死场判据：全场方差过低 = 没有高差，风无从生
        if (PRESSURE.tick === 1 || PRESSURE.tick % 30 === 0) {
          let mean = 0;
          for (let i = 0; i < gridCount; i += 1) mean += P[i];
          mean /= gridCount;
          let varSum = 0;
          for (let i = 0; i < gridCount; i += 1) varSum += (P[i] - mean) * (P[i] - mean);
          const variance = varSum / gridCount;
          if (variance < PRES_CFG.deadThreshold) {
            console.warn(DRIVE_LOG, "[pressure_dead]", { variance: variance, note: "field too uniform, no gradient" });
          }
          if (DRIVE_DEBUG === "PRES") {
            console.info(DRIVE_LOG, "[probe:PRES]", {
              tick: PRESSURE.tick, variance: variance, center: P[mid],
              drop: PRESSURE.drop, rise: PRESSURE.rise, initDegraded: PRESSURE.initDegraded,
            });
          }
        }
        return true;
      }

      // 气压三件套之一：风场（每格一个方向，由气压梯度给方向）
      function getWindField() {
        const P = PRESSURE.P;
        if (!P) return null;
        const out = new Float32Array(gridCount * 2);
        for (let y = 0; y < gridN; y += 1) {
          for (let x = 0; x < gridN; x += 1) {
            const xw = (x - 1 + gridN) % gridN, xe = (x + 1) % gridN;
            const yw = (y - 1 + gridN) % gridN, ye = (y + 1) % gridN;
            const i = y * gridN + x;
            // 风从高压吹向低压：V ∝ -∇P
            out[i * 2] = -(P[y * gridN + xe] - P[y * gridN + xw]) * 0.5;
            out[i * 2 + 1] = -(P[ye * gridN + x] - P[yw * gridN + x]) * 0.5;
          }
        }
        return out;
      }

      // 气压梯度 → 一个「主导风向」。
      // 完整链路见文件头部「生态联动总图」的【气压主轴】一节。
      // 【第一版失败：全场梯度直接平均必然归零】
      // 周期边界的气压场，梯度是闭合的（流进来必然流出去），
      // 全场求和 x=1.7e-18, y=0 —— 精确抵消，等于没算。
      //
      // 改用【强度加权 + 平方法】：风向本质上在 0~360° 上讲，直接矢量相加会互相抵消，
      // 所以把每个梯度矢量视为对「两个主轴方向」的贡献，按 |∇P|² 加权：
      //   · 强梯度处说了算（弱噪声被平方压掉）
      //   · 用张量（dx*dx, dx*dy, dy*dy）累加，等价于求主导方向的主轴，
      //     正反方向不再抵消（因为是平方量）
      // 这样得到的是「整片区域最主要的风向」，符合直觉。
      function dominantPressureWind() {
        const F = getWindField();
        if (!F) return null;
        let sxx = 0, sxy = 0, syy = 0;
        for (let i = 0; i < gridCount; i += 1) {
          const gx = F[i * 2], gy = F[i * 2 + 1];
          const w = gx * gx + gy * gy;      // |∇P|²
          if (w < 1e-18) continue;
          sxx += gx * gx;   // 张量分量（已含平方权重）
          sxy += gx * gy;
          syy += gy * gy;
        }
        const tr = sxx + syy;
        if (!(tr > 1e-14)) return null;
        // 2x2 对称张量的主轴：用解析解求最大特征值对应的特征向量
        const diff = sxx - syy;
        const disc = Math.sqrt(diff * diff + 4 * sxy * sxy);
        const lambda1 = 0.5 * (tr + disc);          // 主方向能量
        if (!(lambda1 > 1e-14)) return null;
        // 特征向量
        let ex, ey;
        if (Math.abs(sxy) > 1e-18) {
          ex = lambda1 - syy;
          ey = sxy;
        } else {
          // 对角情形：主轴就是 x 或 y
          if (sxx >= syy) { ex = 1; ey = 0; } else { ex = 0; ey = 1; }
        }
        const len = Math.hypot(ex, ey);
        if (!(len > 1e-12)) return null;
        // 主轴只确定到「正负」两个方向，取哪个都不会让视觉反转（风往两头吹都是同一道风），
        // 这里固定取 ex 为正，保证风向连续、不跳 180°。
        if (ex < 0 || (ex === 0 && ey < 0)) { ex = -ex; ey = -ey; }
        return [ex / len, ey / len];
      }

      // 气压三件套之二：升降信号（给云：气压降→生云，气压升→散云）
      // ⚠ pushCloud 在 apply 早期就会被调用，那时气压场（PRESSURE）可能还没初始化。
      // 用 pressureRef 这个 var 对象提前占位（var 提升、无 TDZ），气压场落地后再填充，
      // 避免 ReferenceError 让整个插件挂载失败（浏览器里表现为「插件整个不出现」）。
      function getPressureSignal() {
        const S = pressureRef;
        return { rise: S.rise, fall: S.fall, initDegraded: S.initDegraded };
      }

      // 气压三件套之三：气压降信号（给雨：雨量随压降增大）
      function getPressureDrop() {
        return pressureRef.fall;
      }

      // 上升气流（给雷）：气压降的「加速度」，不是降本身。
      // 气压在降 = 空气在被抽走；降得越来越快 = 空气在被猛抽起来 = 上升气流强。
      // 用 drop 的时间变化率，平滑后钳到 0..1。没有它，雷只是「雨大所以闪得多」，
      // 接上它之后，雷才会「在气压崩下来的时候炸开」。
      let updraftSmooth = 0;
      function computeUpdraft() {
        const drop = pressureRef.fall;
        // 一阶低通，避免 2 秒拍的单点噪声被放大成雷的频率抖动
        updraftSmooth += (drop - updraftSmooth) * 0.35;
        return Math.max(0, Math.min(1, updraftSmooth * 1.4));
      }

      // 风场输出口：雨雪按位置采样它（globalWind 里 windFieldAt 读的就是这个）。
      // 返回结构 { grid, data }，data 是 N*N*2 的 [u0,v0,u1,v1,...]。
      // 每拍重算一次并写入 window，雨雪在下一帧就能读到新风。
      function publishWindField() {
        const field = getWindField();
        if (!field) {
          win.__ossWindField = null;
          return;
        }
        win.__ossWindField = () => ({ grid: gridN, data: field });
        // ---- 气压 → 风向 ----
        // 把全场气压梯度的主导方向推给引擎，让它【替代】内置的正弦风向曲线。
        // 于是风、云、草、海面、云影全部由同一个气压场驱动 —— 这就是「生态联动」。
        // 用 __ossWindDir（不是 __ossWindField，那个名字已被上面占用）。
        if (typeof win.__ossWindDir === "function") {
          const w = dominantPressureWind();
          try {
            if (w) win.__ossWindDir(w[0], w[1]);
            else win.__ossWindDir(null, null);
          } catch (error) { /* 引擎没起来就跳过 */ }
        }
      }

      // 唯一读口（只读，无写入口）
      // 所有字段都从 var 占位对象读：面板的 500ms 定时器可能在驱动层首拍之前
      // 就调用这里，直接读 const 的 VAPOR / PRESSURE 会撞 TDZ 报错。
      // 唯一读口（只读，无写入口）。
      // 只暴露确实有人在用的字段：面板读 centerC/humidityPct/pressureHPa/updraft，
      // 效果层读 windField/vaporPrecip/snowDrop，调试读 tick/degraded。
      // 其余（三态网格、守恒量、预留槽）按需通过 __openSeaShelter.drive() 拿整块，
      // 不在这里堆成一面没人看的墙。全部从 var 占位读，避免早期调用的 TDZ。
      function driveRead() {
        const has = driveState.T !== null;
        const mid = gridCount >> 1;
        const center = has ? driveState.T[mid] : NaN;
        const vaporCenter = vaporRef.vapor ? vaporRef.vapor[mid] : NaN;
        return {
          ready: has && !driveState.degraded, degraded: driveState.degraded, grid: gridN,
          tick: driveState.tick,
          // 温度
          T: driveState.T, rate: driveState.rate, center: center,
          centerC: Number.isFinite(center)
            ? DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * center
            : NaN,
          // 水汽
          vapor: vaporRef.vapor,
          nuclei: vaporRef.nuclei,
          vaporCenter: vaporCenter,
          humidity: vaporCenter,
          // 面板显示「相对饱和度」，不是水汽绝对值。
          // 原因：水汽一旦超过容量就凝结掉，所以绝对值永远贴着容量走，
          // 用户会看到「湿度卡在 51% 上不去」。饱和度（水汽/容量）才是
          // 有意义的读数：100% = 饱和 = 正在降水。
          humidityPct: (() => {
            if (!Number.isFinite(vaporCenter)) return NaN;
            const cap = saturationCapacity(center);
            if (!Number.isFinite(cap) || cap <= 0.01) return NaN;
            return Math.min(160, Math.round((vaporCenter / cap) * 100));
          })(),
          saturated: vaporRef.sat ? vaporRef.sat[mid] === 1 : false,
          vaporPrecip: vaporRef.precip,
          // 潜热回授：本拍降水给温度加了多少，以及累积偏移。
          // 调试时看这两个数就知道「自组织回路有没有在转」。
          latentHeat: latentOffset,
          cloudDrop: vaporRef.cloudDrop,
          snowDrop: vaporRef.snowDrop,
          // 气压 / 风
          P: pressureRef.field,
          pressure: pressureRef.center,
          pressureHPa: Number.isFinite(pressureRef.center) ? Math.round(960 + pressureRef.center * 80) : NaN,
          windField: pressureRef.field ? getWindField() : null,
          pressureSignal: getPressureSignal(),
          pressureDrop: getPressureDrop(),
          updraft: computeUpdraft(),
          terrain: driveTerrain,
        };
      }

      // ======================================================================
      //  雾强度与大气信号
      //
      //  雾 = 湿度足够 × 温度够低 × 风小
      //  三个因子都乘在一起，任何一项为 0 就不起雾 —— 这样「为什么没雾」
      //  可以直接从三个因子看出来，不用猜。
      //
      //  同时产出 visibility（能见度）给未来的地形 / 远景模块复用：
      //  雾只是「大气层」的第一个写入方，不是它的所有者。
      // ======================================================================
      let fogSmooth = 0;

      function computeFog() {
        const mid = gridCount >> 1;
        const temp = driveState.T ? driveState.T[mid] : 0.5;
        const vapor = vaporRef.vapor ? vaporRef.vapor[mid] : 0.5;
        // ① 湿度：按水汽的真实工作区间标定。
        // 水汽不是 0.5~0.9，而是「从很低到容量上限」：
        // 温度 -6°C 时容量只剩 0.33，水汽就卡在 0.33 不动；
        // 温度 30°C 时容量接近 1.0，水汽能到 0.9。
        // 所以阈值取 0.22~0.80：低于 22% 确实干得没边，80% 以上已接近饱和。
        const humidFactor = smoothstep(0.22, 0.80, vapor);
        // ② 温度：低温更容易起雾，但热天也不是完全没有（那是平流雾/霾）。
        // 区间放宽到 0.15..0.95：-20°C 时 1.0，40°C 时仍有 0.05 的底。
        const tempFactor = 1 - smoothstep(0.15, 0.95, temp) * 0.95;
        // ③ 风抑制：风大把雾吹散
        const wind = readInput("__ossWind", (w) => (w && Number.isFinite(w.speed) ? w.speed : 0));
        const windSuppress = 1 - (wind.ok ? Math.max(0, Math.min(1, wind.value)) : 0) * 0.75;
        const raw = humidFactor * tempFactor * windSuppress;
        // 大雨抑制雾：真实的大雨天不起雾。
        // 但用户手动把雨量拉满时以用户为准（手滑杆 > 自动联动），
        // 所以这里只在雨势大、且用户没接管雨量时才打折。
        const downpour = (typeof engine.getDownpour === "function") ? engine.getDownpour() : 0;
        const rainBrake = downpour > 0.6 && !taken.amount ? 0.5 : 1;
        const fog = Math.max(0, Math.min(1, raw * rainBrake));
        // 雾图层已移除，这个值目前只喂 engine.setFog（内部只记录目标值）。
        // __ossAtmos 仍然发布它，将来地形模块要用「能见度」时可以读。
        fogSmooth = fog;
        return { fog, humidFactor, tempFactor, windSuppress, rainBrake };
      }

      function publishAtmos() {
        const f = computeFog();
        win.__ossAtmos = () => {
          const geom = readInput("__ossState", (s) => (s ? 1 : NaN));
          let horizonUV = 0.5, cloudBase = -1;
          if (geom.ok && typeof win.__ossState === "function") {
            try {
              const s = win.__ossState();
              if (s && Number.isFinite(s.horizonUV)) horizonUV = s.horizonUV;
              if (s && Number.isFinite(s.cloudBase)) cloudBase = s.cloudBase;
            } catch (error) { /* 用默认值 */ }
          }
          return {
            visibility: 1 - f.fog,       // 能见度：1 = 全清，0 = 白茫茫
            fog: f.fog,
            // 三个因子分开暴露：调试时能直接看出「为什么没起雾」
            humidFactor: f.humidFactor,
            tempFactor: f.tempFactor,
            windSuppress: f.windSuppress,
            horizonUV, cloudBase,
          };
        };
        return f;
      }

      // ---- 慢拍定时器：必须成对清理（挂什么清什么）
      // 两级节拍：
      //   快拍 fastMs=500ms —— 只跑温度。
      //     原因：昼夜一轮 60 秒、整天温差约 50°C，即 0.83°C/秒。
      //     如果温度也走 2 秒慢拍，面板每次采样之间温度已经跳了 1.7°C，
      //     再取整显示就成了「半天不动的数字」——用户会以为温度场没跑。
      //   慢拍 slowMs=2000ms —— 水汽（蒸发凝结慢）、气压（慢变量）、效果层推送。
      //     这几样确实是慢变量，2 秒一拍是对的。
      let driveTimer = 0;
      let fastTimer = 0;
      function startDrive() {
        if (driveTimer) return;
        if (typeof win.setInterval !== "function") {
          console.warn(DRIVE_LOG, "[drive_no_timer]", "setInterval unavailable");
          return;
        }
        driveSignal("ui", { step: "drive_timer_start", slowMs: DRIVE_CONFIG.slowMs, fastMs: DRIVE_CONFIG.fastMs, grid: gridN });
        // 先跑一拍，不等 2 秒：面板一打开就能看到温度
        syncTerrainReflect();
        stepTemperature();
        stepVapor();
        stepPressure();
        publishWindField();
        // 快拍：温度 + 自演化推进。
        // 【自演化为什么挪到快拍】
        // 原来只在 2 秒慢拍里 stepEvolve + paint()，等于每 2 秒把
        // 太阳亮度、月亮亮度、云量、海况【一次性硬跳】到新值 ——
        // 而 sunPass.params 是直接赋值、没有缓动（见引擎 __ossSunSet），
        // 所以观感就是「太阳月亮一卡一卡的」。
        // 现在按 500ms 推进、每次只走 1/4 步，同样的演化速度，
        // 但参数变化被切成四小段，视觉上连续得多。
        fastTimer = win.setInterval(() => {
          stepTemperature();
          if (evolveState.active) {
            stepEvolve(DRIVE_CONFIG.fastMs / 1000);
            // 【只推轻量的光/云参数，不调 paint()】
            // paint() 里会走 setScene()：那会重建雨滴实例数组、重新分配缓冲区，
            // 是整套流程里最重的一步。放进 500ms 快拍照样会拖帧。
            // 而「太阳月亮卡顿」只跟 pushSun/pushCloud 推的参数有关，
            // 场景（下不下雨、雨还是雪）是 2 秒级的慢变量，留在慢拍重判就够。
            try { pushSun(); } catch (error) { /* 引擎还没起来 */ }
            try { pushCloud(true); } catch (error) { /* 同上 */ }
          }
        }, DRIVE_CONFIG.fastMs);
        driveTimer = win.setInterval(() => {
          // 自演化时每拍做完整重绘：场景判定、雨雪强度、地面推送都在这里，
          // 这些是慢变量，2 秒一拍正合适。
          // 引擎的光/云参数已由上面的快拍平滑推进，所以这里不会出现跳变。
          if (evolveState.active) {
            try { paint(); } catch (error) { console.warn(DRIVE_LOG, "[evolve_paint_failed]", error.message); }
            try { render(readSettings()); } catch (error) { /* 面板没开时忽略 */ }
          }
          stepVapor();
          stepPressure();
          // 风场对外发布：雨雪下一帧就能按位置采样到新的气压梯度风
          publishWindField();
          // ---- 天气联动：每拍推进并推送积雪/湿润 ----
          // 必须在这里推（而不是只在 paint 里），因为 paint 只在设置变化时跑，
          // 而积雪/湿润是随时间累积的 —— 靠 paint 推就永远不会累积。
          // 这是 weatherCover() 唯一的调用点：它推进内部累积量，
          // 每拍只能调一次，否则累积量会双倍增长。
          try {
            lastWeather = weatherCover();
            pushWeather();
          } catch (error) { /* 引擎还没起来，下一拍再来 */ }
          // 形态每拍重判一次：降水率是这一拍才刚算出来的，
          // 只在设置变化时判会导致「湿度拉上去了，但场景还是 none」。
          // 只有真的变了才重绘（setScene 会重建雨滴数组）。
          try {
            const mid0 = gridCount >> 1;
            const t0 = driveState.T ? driveState.T[mid0] : NaN;
            const tC = Number.isFinite(t0)
              ? DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * t0
              : NaN;
            const shape = shapeFor(tC, VAPOR.precip);
            if (shape !== lastShape) {
              lastShape = shape;
              paint();
              driveSignal("ui", { step: "shape_change", shape: shape, temp: Number((tC || 0).toFixed(1)), precip: Number(VAPOR.precip.toFixed(4)) });
            }
          } catch (error) { console.warn(DRIVE_LOG, "[shape_auto_failed]", error.message); }
          // 效果层读驱动：雨读气压降+水汽降水率、雪读温度+冰晶量、雷读上升气流
          try {
            const mid = gridCount >> 1;
            const temp = driveState.T ? driveState.T[mid] : NaN;
            const labels = TERRAIN_LABELS[driveTerrain] || TERRAIN_LABELS.forest;
            engine.setDrive(getPressureDrop(), temp, VAPOR.precip, VAPOR.snowDrop ? VAPOR.snowDrop[mid] : 0, computeUpdraft(), labels.surface);
          } catch (error) { console.warn(DRIVE_LOG, "[drive_push_failed]", error.message); }
          // 云读气压升降信号 + 水汽（原料）：气压降→生云、气压升→散云
          try { pushCloud(); } catch (error) { console.warn(DRIVE_LOG, "[cloud_push_failed]", error.message); }
          // 雾：用户拉多少就是多少（受温湿度压一档，干热时拉满也不该起）。
          // 同时发布 __ossAtmos（能见度 + 三个因子）供未来地形模块复用。
          try {
            publishAtmos();
            const fp = Math.max(0, Math.min(1, effectiveSlider("fogPos") / 100));
            // 雾量滑杆是主控：拉多少就起多少。
            // 温湿度只做「轻微抑制」而不是乘法打折 —— 乘法会把滑杆 60 打到 0.08 以下，
            // 用户会觉得「拉了没反应」。下限保 55%，干热时最多压到一半左右。
            const f = computeFog();
            const damp = 0.55 + 0.25 * f.humidFactor + 0.20 * f.tempFactor;
            engine.setFog(fp * damp);
          } catch (error) { console.warn(DRIVE_LOG, "[fog_failed]", error.message); }
        }, DRIVE_CONFIG.slowMs);
      }
      function stopDrive() {
        if (fastTimer) { win.clearInterval(fastTimer); fastTimer = 0; }
        if (!driveTimer) return;
        win.clearInterval(driveTimer);
        driveTimer = 0;
        // 风场输出口也要撤掉：挂什么清什么
        try { delete win.__ossWindField; } catch (error) { win.__ossWindField = undefined; }
        try { delete win.__ossAtmos; } catch (error) { win.__ossAtmos = undefined; }
        driveSignal("ui", { step: "drive_timer_stop", tick: driveState.tick });
      }

      // 雨反哺光：天气引擎每半秒重算雨量后喊一声，这里把新雨势推给光。
      // 雨大到一定程度，太阳就会被雨幕柔化（光晕变大变弥散、本体略暗）。
      engine.onDownpour(pushSun);

      // 时间流逝 → 速度倍率。滑杆 50 = 1.0x（正常），100 = 10x 快进，0 = 0.1x 慢放。
      // 几何插值，且以 50 为中点对称：中点必须正好是 1.0，
      // 否则升级后默认值一上来就不是正常速度，用户会以为「变快了」。
      const TIME_SCALE_FAST = 10;    // 滑杆 100 的倍率
      const TIME_SCALE_SLOW = 0.1;   // 滑杆 0 的倍率
      function timeScaleAt(pos) {
        const t = Math.max(0, Math.min(100, Number(pos) || 0)) / 100;
        if (t >= 0.5) {
          // 0.5..1 → 1x..10x
          const u = (t - 0.5) * 2;
          return Math.pow(TIME_SCALE_FAST, u);
        }
        // 0..0.5 → 0.1x..1x（反向几何，保证中点连续）
        const u = 1 - t * 2;
        return Math.pow(TIME_SCALE_SLOW, u);
      }
      function formatTimeScale(pos) {
        const v = timeScaleAt(pos);
        return (v < 1 ? v.toFixed(2) : v.toFixed(1)) + "×";
      }

      function render(settings) {
        // 自演化时，面板显示的是「系统算出来的值」，不是设置里的值 ——
        // 否则会出现「滑杆不动但天气在变」，用户看不出是系统在接管。
        const current = withEvolved(settings);
        enabledBox.checked = current.enabled;
        if (seaVisibleBox) seaVisibleBox.checked = current.seaVisible !== false;
        if (groundVisibleBox) groundVisibleBox.checked = current.groundVisible === true;
        // 方块大陆的几个开关已搬到主面板那排（展示大陆 / 展示建筑）
        // 和「建造模式」模块按钮上，这里不再同步面板控件。
        if (groundDensityRange) groundDensityRange.value = String(current.groundDensity);
        if (groundDensityValue) groundDensityValue.textContent = current.groundDensity + "%";
        if (flowerDensityRange) flowerDensityRange.value = String(current.flowerDensity);
        if (flowerDensityValue) flowerDensityValue.textContent = current.flowerDensity + "%";
        if (snowCoverRange) snowCoverRange.value = String(current.snowCover);
        // 自演化开启时，积雪/积水滑杆禁用：那两个值完全由天气系统决定，
        // 滑杆还能拖会让用户以为手动有效，实际不生效。
        const wxLocked = evolveState.active;
        if (snowCoverRange) snowCoverRange.disabled = wxLocked;
        if (wetnessRange) wetnessRange.disabled = wxLocked;
        if (snowCoverValue) snowCoverValue.textContent = current.snowCover + "%";
        if (wetnessRange) wetnessRange.value = String(current.wetness);
        if (wetnessValue) wetnessValue.textContent = current.wetness + "%";
        seaRange.value = String(current.sea);
        seaValue.textContent = String(current.sea).padStart(2, "0");
        timeRange.value = String(current.time);
        cycleBox.checked = current.autoCycle;
        glassRange.value = String(current.glass);
        glassValue.textContent = current.glass + "%";
        // 日夜速度：显示实际的一轮时长。滑杆 50 = 60 秒一轮。
        if (timeScaleRange) timeScaleRange.value = String(current.timeScale);
        if (timeScaleValue) timeScaleValue.textContent = formatTimeScale(current.timeScale);
        // ---- 天气沙盒：三条规则滑杆 ----
        // 温度显示实际 °C（滑杆位置没有意义，温度才有）
        if (tempRange) tempRange.value = String(current.tempPos);
        if (tempValue) tempValue.textContent = tempAt(current.tempPos).toFixed(0) + "°C";
        if (humidRange) humidRange.value = String(current.humidPos);
        if (humidValue) humidValue.textContent = current.humidPos + "%";
        // 0°C 参照线：让用户知道往左就下雪
        if (freezeNote) {
          freezeNote.textContent = copy.freezeHint;
        }
        // 状态行：告诉用户「现在在下什么 / 为什么没下」
        if (weatherStateNote) {
          weatherStateNote.textContent = describeWeather(current);
        }
        const on = current.lightning === true;
        // 名字就是开关：文案始终是「闪电」，状态全靠 is-on 的底色 + aria-pressed 表达，
        // 不再在「闪电 / 关」之间换字（换字会让名字时隐时现，反而不好认）。
        if (lightningBox) {
          lightningBox.setAttribute("aria-pressed", on ? "true" : "false");
          lightningBox.classList.toggle("is-on", on);
        }
        if (lightningFreqRange) lightningFreqRange.value = String(current.lightningFreq);
        if (lightningFreqValue) lightningFreqValue.textContent = current.lightningFreq + "%";
        if (lightningCountRange) lightningCountRange.value = String(current.lightningCount);
        if (lightningCountValue) lightningCountValue.textContent = "×" + current.lightningCount;
        // 「闪电只在雨里出现」现在写在天气分组标题的括号里（.oss-summary-note）。
        // 当前不是雨时把它点亮，提示「闪电为什么没反应」。
        // 场景不再由用户选，这里看驱动层算出来的实际形态（precip>0 且温度 >= 0 即下雨）。
        const rainNote = panel.querySelector(".oss-summary-note");
        if (rainNote) {
          const tMid = driveState.T ? driveState.T[gridCount >> 1] : NaN;
          const tC = Number.isFinite(tMid)
            ? DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * tMid
            : NaN;
          const rainingNow = (vaporRef.precip || 0) > 0.004 && Number.isFinite(tC) && tC >= 0;
          rainNote.classList.toggle("is-warn", !rainingNow);
        }
      }

      let open = false;
      let previousFocus = null;
      // 面板开着时每 500ms 把版本号和自动昼夜状态显示在底部。
      // 自动昼夜这种「几秒才变一点」的状态靠肉眼盯太阳很难确认。
      // 一行小字：v1.6.5  day 55 auto
      // 温度/水汽/气压那三个读数已按需求移除 —— 面板够乱了，不需要再显示驱动层调试值。
      // 关掉面板就停，不占开销。
      let statusTimer = 0;
      function updateStatus() {
        const el = q("#oss-hint");
        tickDayCount();               // 先推进天数计数，label 才拿得到最新值
        if (!el) return;
        let head = "v" + VERSION;
        if (typeof win.__ossState === "function") {
          try {
            const s = win.__ossState();
            // 累计天数：每走完一轮昼夜 +1。和「昼夜相位」是两回事 ——
            // 相位 day 55 是「现在是下午」，累计天数才是「这个世界过了多少天」。
            head = "v" + VERSION + "  " + dayLabel();
          } catch (error) { /* 引擎没起来就只显示版本 */ }
        }
        el.textContent = head;
      }

      // ---- 累计天数 ----
      // 每走完一轮昼夜算一天。计数落盘，重启不清零。
      // 时间流速快的时候天数涨得也快 —— 那是「游戏时间」，不是真实时间。
      const DAY_COUNT_KEY = "dsh-weather-sandbox/dayCount";
      const DAYS_PER_YEAR = 365;
      function readDayCount() {
        try {
          const v = Number(window.localStorage.getItem(DAY_COUNT_KEY));
          return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
        } catch (e) { return 0; }
      }
      let dayCount = readDayCount();
      let lastPhase = null;          // 上一次采到的昼夜相位（0..100）
      function tickDayCount() {
        let phase = null;
        try {
          if (typeof win.__ossState === "function") {
            const s = win.__ossState();
            if (s && Number.isFinite(s.daylight)) phase = s.daylight;
          }
        } catch (e) { /* 引擎没起来 */ }
        if (phase === null) return;
        // 相位从 ~100 掉回 ~0 就是跨过了一天（自动昼夜才会回绕）
        if (lastPhase !== null && lastPhase > 70 && phase < 30) {
          dayCount += 1;
          try { window.localStorage.setItem(DAY_COUNT_KEY, String(dayCount)); } catch (e) { /* 存不下就只在本次会话记 */ }
        }
        lastPhase = phase;
      }
      // 「1年128天」这种写法。不满一年只写天数。
      function dayLabel() {
        const years = Math.floor(dayCount / DAYS_PER_YEAR);
        const days = dayCount % DAYS_PER_YEAR;
        if (years <= 0) return "第 " + dayCount + " 天";
        return years + " 年 " + days + " 天";
      }

      // ---- 鱼的日记 ----
      // 它的名字。没起名之前叫「它」，起过之后所有地方都用这个名字。
      const PET_NAME_KEY = "dsh-weather-sandbox/petName";
      function readPetName() {
        try { return window.localStorage.getItem(PET_NAME_KEY) || ""; } catch (e) { return ""; }
      }
      function writePetName(n) {
        try {
          if (n) window.localStorage.setItem(PET_NAME_KEY, n);
          else window.localStorage.removeItem(PET_NAME_KEY);
        } catch (e) { /* 存不下就只在本次会话生效 */ }
      }
      // 每次「睡觉与做梦」完整走完（梦里把五根滑杆都推过一遍）记一条。
      // 最多 50 条，旧的自动丢 —— 用户未必会看，但不能无限涨。
      const DIARY_KEY = "dsh-weather-sandbox/diary";
      const DIARY_MAX = 50;
      const DIARY_LABEL = { flower: "花", grass: "草", sun: "天色", sea: "海浪", humid: "湿气" };

      function readDiary() {
        try {
          const raw = window.localStorage.getItem(DIARY_KEY);
          if (!raw) return [];
          const arr = JSON.parse(raw);
          return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
      }
      function writeDiary(list) {
        try {
          window.localStorage.setItem(DIARY_KEY, JSON.stringify(list.slice(-DIARY_MAX)));
          return true;
        } catch (e) { return false; }
      }
      // 每种「梦里动作」有多个说法。同一种意思换着说，读起来才不像模板。
      // 数值分档：小幅 / 中幅 / 大幅，用词也跟着变重。
      const ACT_WORDS = {
        flower: {
          up: [
            ["花开了几朵", "花开得多了一点", "花铺满了整片坡", "把花全催开了，一层压一层"],
            ["草尖上冒了新芽", "冒出一小片新芽", "新芽窜得比草还高"],
          ],
          down: [
            ["花落了", "把花收回去一些", "让花全谢了"],
          ],
        },
        grass: {
          up: [["草长高了一点", "草长得更旺", "草一直长到看不见脚"]],
          down: [["草矮了下去", "把草压平了"]],
        },
        sun: {
          up: [["天色往后推了一点", "把太阳往后挪了挪", "把整片天推到了傍晚"]],
          down: [["天色往回拨了一点", "把太阳往前拉了一截", "把夜也拉过来了"]],
        },
        sea: {
          up: [["海起了些波纹", "海翻起了浪", "海整个立了起来"]],
          down: [["海静了下来", "海面平得像一块铜", "把海按住了，一点声都没有"]],
        },
        humid: {
          up: [["空气里多了点水汽", "空气潮了起来", "空气浓得能拧出水"]],
          down: [["空气干了一点", "把空气吹得很干"]],
        },
      };
      // 变化幅度 → 用第几档说法（0 小 / 1 中 / 2 大）
      function magnitude(diff) {
        const a = Math.abs(diff);
        if (a >= 55) return 2;
        if (a >= 30) return 1;
        return 0;
      }
      function pickFrom(arr) { return arr[(Math.random() * arr.length) | 0]; }
      // 把梦里推的峰值翻译成人话。返回「每一根滑杆的句子」和强度统计。
      function describeDream(peaks) {
        const out = [];
        let intensity = 0;
        for (const k of Object.keys(DIARY_LABEL)) {
          const d = peaks[k];
          if (!d) continue;
          const diff = d.peak - d.home;
          if (Math.abs(diff) < 12) continue;
          const pool = ACT_WORDS[k];
          if (!pool) continue;
          const dir = diff > 0 ? "up" : "down";
          const bands = pool[dir];
          if (!bands || !bands.length) continue;
          const band = bands[Math.min(magnitude(diff), bands.length - 1)];
          out.push(pickFrom(band));
          intensity += 1 + magnitude(diff);
        }
        return { parts: out, intensity };
      }
      // 天气在正文里的呼应 —— 让「昨晚下雪了」和正文连起来。
      const WEATHER_ECHO = {
        "晴": ["醒来光很足。", "醒来天是透亮的。", "醒来日头晒在背上。"],
        "多云": ["醒来云还在慢慢挪。", "醒来云压得不高。"],
        "阴": ["醒来天是灰的。", "醒来云把光都吞了。"],
        "雨": ["醒来还听见雨。", "醒来雨没停。", "醒来身上是湿的。"],
        "雷雨": ["醒来远处还在响。", "醒来空气里有雷电留下的味道。"],
        "雪": ["醒来雪积了厚厚一层。", "醒来脚边是雪。", "醒来天地都是白的。"],
      };
      // 跨年时的额外一句。只在刚过整年时出现，所以每次看到都像件事。
      function yearLine(day) {
        if (day <= 0) return "";
        const y = Math.floor(day / DAYS_PER_YEAR);
        if (y <= 0) return "";
        const rest = day % DAYS_PER_YEAR;
        if (rest > 3) return "";      // 只在刚跨年的头几天说
        if (y === 1) return "这是第二个年头的开头。第一个年头怎么过的，记不太清了。";
        if (y === 2) return "又过了一整年。这是第三年。";
        return "第" + (y + 1) + "个年头开始了。已经不太去数了。";
      }
      function addDiaryEntry(peaks) {
        const dd = describeDream(peaks || {});
        const acts = dd.parts;
        if (!acts.length) return false;

        const weather = currentWeatherWord();
        const lines = [];

        // ① 梦的主体。一句里放不下就拆成两句，别堆成长句。
        if (acts.length === 1) {
          lines.push("梦里" + acts[0] + "。");
        } else if (acts.length === 2) {
          lines.push("梦里" + acts[0] + "，又" + acts[1] + "。");
        } else {
          lines.push("梦里先是" + acts[0] + "，又" + acts[1] + "。");
          lines.push("后来" + acts[2] + "。");
        }

        // ② 强度决定梦留下的余味
        if (dd.intensity >= 7) {
          lines.push(pickFrom(["醒来得花了一阵才认得出这是哪。", "醒来手还在动，像没离开过。", "醒来觉得梦比醒着更长。"]));
        } else if (dd.intensity >= 4) {
          lines.push(pickFrom(["醒来还记得那个样子。", "醒来愣了一下才回过神。"]));
        } else {
          lines.push(pickFrom(["醒来做的东西没留下什么痕迹。", "醒来不太确定是梦还是走神。"]));
        }

        // ③ 天气呼应：只有读到天气时才写，读不到就跳过（不编）
        const echo = WEATHER_ECHO[weather];
        if (echo) lines.push(pickFrom(echo));

        // ④ 跨年那句
        const yl = yearLine(dayCount);
        if (yl) lines.push(yl);

        const entry = {
          day: dayCount,
          time: Date.now(),
          weather,
          text: lines.join(""),
        };
        const list = readDiary();
        list.push(entry);
        return writeDiary(list);
      }

      // 睡觉那一刻的天气，从驱动层的实际读数推出来 —— 不看用户滑杆，看天真的样子。
      function currentWeatherWord() {
        let w = null;
        try {
          if (typeof win.__openSeaShelter === "object" && win.__openSeaShelter) {
            w = win.__openSeaShelter.drive();
          }
        } catch (e) { w = null; }
        if (!w || !w.ready) return "";
        const precip = w.vaporPrecip || 0;
        const tempC = Number.isFinite(w.centerC) ? w.centerC : 20;
        if (precip > 0.01) {
          if (tempC < 0) return "雪";
          if ((w.updraft || 0) > 0.15) return "雷雨";
          return "雨";
        }
        const humid = w.humidityPct || 0;
        if (humid > 85) return "阴";
        if (humid > 70) return "多云";
        return "晴";
      }

      function setOpen(next) {
        open = !!next;
        panel.hidden = !open;
        fab.setAttribute("aria-expanded", open ? "true" : "false");
        if (open) {
          // 子面板默认收起（display="none"），由「其他地形」按钮打开。
          // 这里不动它 —— 主面板重开时子面板保持收起是符合直觉的。
          previousFocus = doc.activeElement;
          const first = panel.querySelector("input, button");
          if (first instanceof HTMLElement) first.focus();
          updateStatus();
          if (!statusTimer) statusTimer = win.setInterval(updateStatus, 500);
        } else {
          if (statusTimer) { win.clearInterval(statusTimer); statusTimer = 0; }
          // 主面板关掉时，左侧的草地子面板也要一起收起，
          // 否则会留一个没有归属的悬浮框挂在屏幕上。
          //
          // 只用一个状态：行内 display。不再碰 hidden 属性。
          grassPanel.style.display = "none";
          const tb = panel.querySelector(".oss-terrain-btn");
          if (tb) tb.setAttribute("aria-expanded", "false");
          if (previousFocus instanceof HTMLElement) {
            previousFocus.focus();
            previousFocus = null;
          }
        }
      }

      const listeners = new Set();

      // 状态行文案：直接告诉用户「现在在下什么、为什么没下」。
      // 沙盒的滑杆调的是状态而不是画面，所以必须有个仪表盘解释结果，
      // 否则用户拉高湿度却没雨时会以为滑杆坏了。
      function describeWeather(current) {
        const mid = gridCount >> 1;
        const tNorm = driveState.T ? driveState.T[mid] : NaN;
        const hNorm = vaporRef.vapor ? vaporRef.vapor[mid] : NaN;
        const precip = vaporRef.precip || 0;
        if (!Number.isFinite(tNorm) || !Number.isFinite(hNorm)) return "";
        const tempC = DRIVE_CONFIG.displayMin + (DRIVE_CONFIG.displayMax - DRIVE_CONFIG.displayMin) * tNorm;
        const cap = saturationCapacity(tNorm);
        const shape = shapeFor(tempC, precip);
        // 显示饱和度（水汽/容量），不是绝对水汽 —— 绝对值会永远贴着容量走，
        // 用户看到「卡在 51%」会以为滑杆坏了。
        const satPct = Number.isFinite(cap) && cap > 0.01 ? Math.round((hNorm / cap) * 100) : NaN;
        if (shape === "none") {
          const need = Number.isFinite(satPct) ? Math.max(0, 100 - satPct) : NaN;
          return copy.stateDry + "  " + satPct + "%  " + copy.stateNeed + need + "%";
        }
        const label = shape === "snow" ? copy.stateSnow : copy.stateRain;
        return label + "  " + satPct + "%  " + copy.stateSaturated;
      }

      function commit(patch) {
        writeSettings(patch);
        paint();
        for (const listener of listeners) listener(readSettings());
      }

      // ---- 天气配方 ----
      // 只存「天气参数」，不存主体设置 —— 鱼的状态不属于天气。
      // 列表第一项永远是「出厂设置」（来自 DEFAULTS），删不掉。
      const RECIPES_KEY = "dsh-weather-sandbox/recipes";
      // 这些字段组成一份配方。全部是 SETTING_SCHEMA 里有的键。
      const RECIPE_KEYS = [
        "seaVisible", "sea", "time", "autoCycle", "timeScale", "glass",
        "tempPos", "humidPos", "fogPos", "lightning", "lightningFreq", "lightningCount",
        "cloudEnabled", "cloudAuto", "cloudAmount", "cloudDensity", "cloudUnite",
        "cloudOpacity", "cloudWind", "starBright",
        "sunBright", "moonBright", "glow", "radius",
        // 地形也算天气的一部分：「雪后草原」这种配方没草就不成立。
        // 草地子面板那个独立的「设为默认」已经删掉了 —— 两套存储并存必然打架，
        // 一个配方就该是「整片世界长什么样」的完整快照。
        "groundVisible", "groundDensity", "flowerDensity", "snowCover", "wetness",
      ];

      function readRecipes() {
        try {
          const raw = window.localStorage.getItem(RECIPES_KEY);
          if (!raw) return [];
          const arr = JSON.parse(raw);
          if (!Array.isArray(arr)) return [];
          // 只保留有名字、有参数的条目；旧格式坏了就当没有
          return arr.filter((r) => r && typeof r.name === "string" && r.params && typeof r.params === "object");
        } catch (error) {
          return [];
        }
      }
      function writeRecipes(list) {
        try {
          window.localStorage.setItem(RECIPES_KEY, JSON.stringify(list));
          return true;
        } catch (error) {
          return false;
        }
      }
      function snapshotRecipe() {
        const s = readSettings();
        const out = {};
        for (const k of RECIPE_KEYS) out[k] = s[k];
        return out;
      }
      // 保存一个命名配方。同名就覆盖（用户想改那个名字）。
      function saveRecipe(name) {
        const trimmed = String(name || "").trim();
        if (!trimmed) return false;
        const list = readRecipes();
        const item = { id: String(Date.now()), name: trimmed.slice(0, 24), params: snapshotRecipe() };
        const idx = list.findIndex((r) => r.name === item.name);
        if (idx >= 0) list[idx] = item;
        else list.push(item);
        return writeRecipes(list);
      }
      function deleteRecipe(id) {
        const list = readRecipes().filter((r) => r.id !== id);
        return writeRecipes(list);
      }
      // 应用一个配方：把参数写回设置。用 commit 而不是 commitLive ——
      // 后者会记 heldBy，等于「用户接管」，把自演化永久挡住。
      function applyRecipe(params) {
        const patch = {};
        for (const k of RECIPE_KEYS) {
          if (params[k] !== undefined) patch[k] = params[k];
        }
        commit(patch);
      }
      // 哪个配方被设成了「启动默认」。存在 localStorage 里，重启后还在。
      const DEFAULT_RECIPE_KEY = "dsh-weather-sandbox/defaultRecipe";
      function readDefaultRecipeId() {
        try { return window.localStorage.getItem(DEFAULT_RECIPE_KEY) || ""; } catch (e) { return ""; }
      }
      function setDefaultRecipeId(id) {
        try {
          if (id) window.localStorage.setItem(DEFAULT_RECIPE_KEY, id);
          else window.localStorage.removeItem(DEFAULT_RECIPE_KEY);
        } catch (e) { /* 存不下就只在本次会话生效 */ }
      }


      let sliderFrame = 0;
      let pendingSlider = null;
      // 【by 是必填的】调参必须说明是谁在调。
      //   重蹈的覆辙：这个函数原来只有「调什么」，没有「谁调」，于是 AI 走这条路
      //   也会被记成用户，自演化被自己的调参关掉（见 heldBy 上面的注释）。
      //   没有默认值 —— 默认值正是这道缺口当初能藏住的原因。
      //   AI 走这里同样会抢走参数，这是对的：AI 调过就没收，和自己调过是一个规矩。
      function commitLive(patch, by) {
        if (by !== "user" && by !== "ai") {
          console.warn("[Open Sea Shelter] commitLive 缺来源，参数被丢弃", patch);
          return;
        }
        // 【谁调，谁就抢回控制权】
        // 自演化正在推动的某个参数，只要有一方亲手动了，就记进 heldBy，
        // 之后 effectiveSlider 不再返回系统值，而是老老实实返回设置里的值。
        // 这样「系统演化」和「玩家 / AI 随时能调」几件事可以共存：
        // 没人碰的时候天气自己走，一动手就完全听那一方的。
        //
        // 【玩家一动就退出自演化】
        // 原来只记 heldBy：自演化还开着，但那一项归玩家 —— 结果是「半接管」：
        // 按钮亮着、系统还在跑，可温度永远不动了，玩家也搞不清现在到底谁在管。
        // 自演化和手动调参本来就是互斥的两个意图，拖滑杆等于说「这个我自己来」，
        // 那就把开关关掉，语义最干净。只对玩家生效：AI 调参不该关掉玩家开的自演化。
        if (evolveState.active && by === "user") {
          let ownsTrack = false;
          for (const key of Object.keys(patch)) {
            if (EVOLVE_TRACKS[key]) ownsTrack = true;
          }
          if (ownsTrack) {
            setEvolve(false);
            const btn = document.querySelector(".oss-evolve");
            if (btn) btn.setAttribute("aria-pressed", "false");
          }
        }
        pendingSlider = patch;
        const fresh = normalize({ ...readSettings(), ...patch });
        render(fresh);
        if (sliderFrame) return;
        sliderFrame = window.requestAnimationFrame(() => {
          sliderFrame = 0;
          if (!pendingSlider) return;
          const value = pendingSlider;
          pendingSlider = null;
          commit(value);
        });
      }
      function clearSliderFrame() {
        if (sliderFrame) window.cancelAnimationFrame(sliderFrame);
        sliderFrame = 0;
        if (pendingSlider) {
          const value = pendingSlider;
          pendingSlider = null;
          commit(value);
        }
      }

      listeners.add(render);

      const onFab = () => setOpen(!open);
      fab.addEventListener("click", onFab);
      q(".oss-close").addEventListener("click", () => setOpen(false));
      // ---- 配方：保存 / 列表 / 删除 ----
      // 「保存配方」→ 弹命名框 → 确定就存进列表；点 ✕ 取消就什么都不存。
      // 「配方 ▾」→ 展开列表，第一项「出厂设置」（来自 DEFAULTS），
      //            下面是用户存的配方，每项右边一个 ✕ 可以删。
      const recipeSaveBtn = q(".oss-recipe-save");
      const recipeOpenBtn = q(".oss-recipe-open");

      // 命名框：一个浮在主面板底部的小输入条。
      const recipeNamer = doc.createElement("div");
      recipeNamer.className = "oss-recipe-namer";
      recipeNamer.style.cssText = [
        // 必须比面板高：面板是 2147480101、草地子面板 2147480102。
        // 写 99 的时候输入框被面板整个盖住 —— 用户看到的就是「没有浮在面板之上」。
        "display:none", "position:fixed", "z-index:2147480110",
        "align-items:center", "gap:6px",
        // 只留这一层：外面的框。输入框自己不再画边框/背景，否则就是双夹层。
        "padding:4px 8px", "border-radius:8px",
        "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 92%, transparent)",
        "border:1px solid #d9a93c99",
        "backdrop-filter:blur(10px)", "-webkit-backdrop-filter:blur(10px)",
        "box-shadow:0 2px 12px #00000033",
        "font:inherit", "font-size:11px",
      ].join(";");
      recipeNamer.innerHTML = [
        '<input class="oss-recipe-input" type="text" maxlength="24" placeholder="起个名字"',
        ' style="width:104px;padding:2px 0;border:0;background:transparent;',
        'color:inherit;font:inherit;outline:none" />',
        '<button type="button" class="oss-recipe-ok" style="border:0;background:transparent;color:#c9922a;',
        'font:inherit;font-weight:600;cursor:pointer;padding:2px 3px">确定</button>',
        '<button type="button" class="oss-recipe-cancel" style="border:0;background:transparent;color:#888;',
        'font:inherit;cursor:pointer;padding:2px 3px">✕</button>',
      ].join("");
      (doc.body || doc.documentElement).appendChild(recipeNamer);
      const recipeInput = recipeNamer.querySelector(".oss-recipe-input");
      const hideNamer = () => { recipeNamer.style.display = "none"; };
      const showNamer = () => {
        const r = recipeSaveBtn.getBoundingClientRect();
        // 右对齐到「保存配方」按钮的右边缘，再往左收一点点。
        // 之前是 left = 按钮左 - 40，结果整条伸到屏幕右边去，「确定」点不到。
        recipeNamer.style.display = "inline-flex";   // 先显示，才量得到宽度
        const w = recipeNamer.offsetWidth || 180;
        const rightEdge = r.right;
        recipeNamer.style.left = Math.max(8, rightEdge - w) + "px";
        recipeNamer.style.top = (r.top - 44) + "px";
        recipeInput.value = "";
        win.setTimeout(() => { try { recipeInput.focus(); } catch (e) { /* 忽略 */ } }, 0);
      };

      // 配方列表：一个浮层，点「配方 ▾」展开。
      const recipeList = doc.createElement("div");
      recipeList.className = "oss-recipe-list";
      recipeList.style.cssText = [
        // 同上：列表也要压在面板之上
        "display:none", "position:fixed", "z-index:2147480110",
        "min-width:190px", "max-width:240px", "max-height:320px", "overflow:auto",
        "padding:6px", "border-radius:10px",
        "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 94%, transparent)",
        "border:1px solid #d9a93c99",
        "backdrop-filter:blur(12px)", "-webkit-backdrop-filter:blur(12px)",
        "box-shadow:0 4px 18px #00000040",
        "font:inherit", "font-size:11.5px",
      ].join(";");
      (doc.body || doc.documentElement).appendChild(recipeList);

      const closeRecipeList = () => { recipeList.style.display = "none"; };
      const renderRecipeList = () => {
        const rows = [];
        const defId = readDefaultRecipeId();
        // 第一项永远是出厂设置。它也要能「设为默认」——
        // 用户调乱了想回到干净状态当启动基准，这条路必须留着。
        // 出厂设置的默认标记用空字符串表示（id 为空 = 默认就是出厂值）。
        const builtinIsDefault = !defId;
        rows.push(
          '<div class="oss-recipe-item oss-recipe-builtin" data-builtin="1" style="display:flex;align-items:center;gap:6px;',
          'padding:5px 7px;border-radius:6px;cursor:pointer">',
          '<span style="flex:1;font-weight:600;color:' + (builtinIsDefault ? "#e8b64a" : "#fff") + '">出厂设置</span>',
          '<button type="button" class="oss-recipe-def" data-def="__builtin__"',
          ' style="display:none;border:0;background:transparent;color:#c9922a;cursor:pointer;',
          'font:inherit;font-size:10px;padding:0 3px;white-space:nowrap">设为默认</button>',
          '</div>'
        );
        const list = readRecipes();
        for (const r of list) {
          // 当前启动默认的那一条标黄
          const isDef = defId && r.id === defId;
          const nameColor = isDef ? "#e8b64a" : "#fff";
          rows.push(
            '<div class="oss-recipe-item" data-id="' + r.id + '" style="display:flex;align-items:center;gap:6px;',
            'padding:5px 7px;border-radius:6px;cursor:pointer;position:relative">',
            '<span style="flex:1;color:' + nameColor + '">' + String(r.name).replace(/[<>&]/g, "") + '</span>',
            // 悬停才出现的小字「设为默认」。mouseenter/mouseleave 控制显隐。
            '<button type="button" class="oss-recipe-def" data-def="' + r.id + '"',
            ' style="display:none;border:0;background:transparent;color:#c9922a;cursor:pointer;',
            'font:inherit;font-size:10px;padding:0 3px;white-space:nowrap">设为默认</button>',
            '<button type="button" class="oss-recipe-del" data-del="' + r.id + '" title="删除"',
            ' style="border:0;background:transparent;color:#999;cursor:pointer;font:inherit;padding:0 2px">✕</button>',
            '</div>'
          );
        }
        if (!list.length) {
          rows.push('<div style="padding:6px 8px;color:#888;font-size:10.5px">还没有保存过配方</div>');
        }
        recipeList.innerHTML = rows.join("");
        // 悬停显示 / 隐藏「设为默认」
        for (const item of recipeList.querySelectorAll(".oss-recipe-item")) {
          const btn = item.querySelector(".oss-recipe-def");
          if (!btn) continue;
          item.addEventListener("mouseenter", () => { btn.style.display = "inline-block"; });
          item.addEventListener("mouseleave", () => { btn.style.display = "none"; });
        }
      };

      const openRecipeList = () => {
        renderRecipeList();
        const r = recipeOpenBtn.getBoundingClientRect();
        recipeList.style.left = Math.max(8, r.right - 200) + "px";
        recipeList.style.top = Math.max(8, r.top - 8 - 320) + "px";
        recipeList.style.display = "block";
      };

      if (recipeSaveBtn) {
        recipeSaveBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          showNamer();
        });
      }
      recipeNamer.querySelector(".oss-recipe-cancel").addEventListener("click", hideNamer);
      recipeNamer.querySelector(".oss-recipe-ok").addEventListener("click", () => {
        if (saveRecipe(recipeInput.value)) {
          hideNamer();
          if (recipeSaveBtn) {
            recipeSaveBtn.classList.add("is-saved");
            win.setTimeout(() => recipeSaveBtn.classList.remove("is-saved"), 1200);
          }
        } else {
          hideNamer();      // 名字空着就等于取消
        }
      });
      recipeInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { recipeNamer.querySelector(".oss-recipe-ok").click(); }
        if (e.key === "Escape") { hideNamer(); }
        e.stopPropagation();   // 别让方向键/回车跑到世界那边去
      });

      if (recipeOpenBtn) {
        recipeOpenBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (recipeList.style.display === "block") closeRecipeList();
          else openRecipeList();
        });
      }
      recipeList.addEventListener("click", (e) => {
        // 「设为默认」优先：把这个配方冻结成启动默认，然后应用它、关面板、关列表。
        const def = e.target.closest && e.target.closest("[data-def]");
        if (def) {
          e.stopPropagation();
          const id = def.getAttribute("data-def");
          if (id === "__builtin__") {
            // 把出厂值冻结成启动基准。id 记成空 = 「默认就是出厂值」。
            setDefaultRecipeId("");
            commit(normalize(DEFAULTS));
            saveUserDefaults(normalize(DEFAULTS));
          } else {
            const rec = readRecipes().find((r) => r.id === id);
            if (!rec) return;
            setDefaultRecipeId(id);
            applyRecipe(rec.params);
            saveUserDefaults();        // 把当前（刚应用的）参数写进启动基准
          }
          renderRecipeList();          // 让名字立刻变黄
          closeRecipeList();
          setOpen(false);              // 主面板也收起来
          return;
        }
        const del = e.target.closest && e.target.closest("[data-del]");
        if (del) {
          e.stopPropagation();
          const id = del.getAttribute("data-del");
          deleteRecipe(id);
          // 删掉的正好是启动默认那条：把默认标记也清掉
          if (readDefaultRecipeId() === id) setDefaultRecipeId("");
          renderRecipeList();
          return;
        }
        const item = e.target.closest && e.target.closest(".oss-recipe-item");
        if (!item) return;
        e.stopPropagation();
        if (item.getAttribute("data-builtin") === "1") {
          commit(normalize(DEFAULTS));
        } else {
          const id = item.getAttribute("data-id");
          const rec = readRecipes().find((r) => r.id === id);
          if (rec) applyRecipe(rec.params);
        }
        closeRecipeList();
      });
      // 点别处收起列表
      doc.addEventListener("pointerdown", (e) => {
        if (recipeList.style.display !== "block") return;
        if (recipeList.contains(e.target) || (recipeOpenBtn && recipeOpenBtn.contains(e.target))) return;
        closeRecipeList();
      }, true);

      // 纯壁纸模式：进入后屏幕中央会有「回到界面」按钮
      q(".oss-immersive").addEventListener("click", () => {
        setOpen(false);
        setImmersive(true);
      });

      // 建造模式（第五个模块）：打开创世大陆 + 进沉浸态。
      //   和海面/草地不冲突，引擎那边互斥，这里只管把方块层推上去。
      //   地基（voxelPlate）默认一直开着 —— 用户在「展示大陆」里可以自己关。
      //
      // 【顺序】先提交设置 -> 推给引擎 -> 再收面板、进沉浸。
      //   反过来会让焦点落在已经隐藏的面板上。
      const buildModeBtn = q(".oss-build-mode");
      if (buildModeBtn) {
        buildModeBtn.addEventListener("click", () => {
          // 已经是开着的 -> 点一下退出建造模式，回到普通界面
          if (buildModeBtn.getAttribute("aria-pressed") === "true") {
            buildModeBtn.setAttribute("aria-pressed", "false");
            // 【退出必须同时关掉 voxelVisible】
            // 那排世界里按钮（固化/拆除/重置/仓库/看世界…）的显示条件
            // 是 voxelVisible === true，不要求沉浸态 —— 见 updateAiPanel。
            // 如果这里只改按钮外观，面板和那排按钮会一直挂着不走。
            commit({ voxelVisible: false });
            if (typeof win.__ossVoxelVisible === "function") {
              try { win.__ossVoxelVisible(false) } catch (error) { /* 下一拍补推 */ }
            }
            // 引擎那一层也退场：底座和建筑都收掉，回到干净的海面/草地
            if (typeof win.__ossVoxelPart === "function") {
              try {
                win.__ossVoxelPart("plate", false);
                win.__ossVoxelPart("build", false);
              } catch (error) { /* 下一拍补推 */ }
            }
            // 进的时候没切沉浸，退的时候也就别切 —— 否则会莫名其妙
            // 把原本就在全面屏里的用户拽回界面。谁开的谁负责。
            setOpen(true);
            // 【手动刷新三个浮层】
            // updateVoxelHud / updateHotbar / updateAiPanel 平时只在
            // setImmersive() 里被调用（切沉浸才刷）。建造模式不进沉浸，
            // 所以这里必须自己叫一次，否则那十几个按钮会一直挂在屏幕上。
            try { updateVoxelHud() } catch (error) { /* 界面还没建好 */ }
            try { updateHotbar() } catch (error) { /* 同上 */ }
            try { updateAiPanel() } catch (error) { /* 同上 */ }
            return;
          }
          // 打开：底座和建筑都至少有一个要开，否则进去什么都看不到。
          const cur = readSettings();
          if (cur.voxelPlate === false && cur.voxelBuild === false) {
            commit({ voxelPlate: true, voxelBuild: true });
            // 主面板那排的两个开关按钮跟着亮起来，别让界面和实际状态不一致
            paintVoxelToggles(true, true);
          }
          commit({ voxelVisible: true });
          // 引擎脚本是异步载入的，这一拍可能还没挂上接口。
          // 同步一次，挂不上也没关系 —— 主循环每拍会补推（见 pushGround）。
          if (typeof win.__ossVoxelPart === "function") {
            try {
              win.__ossVoxelPart("plate", true);
              win.__ossVoxelPart("build", true);
            } catch (error) { /* 下一拍补推 */ }
          }
          buildModeBtn.setAttribute("aria-pressed", "true");
          // 【不自动进全面屏】
          // 建造模式本身已经把画面清了（开方块世界、收主面板），
          // 再强制切沉浸反而多一步 —— 用户想全屏就自己点「看世界」或「壁纸与交互」。
          setOpen(false);
          // 因为不进沉浸，三个浮层的刷新函数不会被自动触发，这里手动叫一遍。
          // 进去时要看的东西：底部材质条、AI 建造台、世界里的动作按钮。
          try { updateVoxelHud() } catch (error) { /* 界面还没建好 */ }
          try { updateHotbar() } catch (error) { /* 同上 */ }
          try { updateAiPanel() } catch (error) { /* 同上 */ }
        });
      }
      // 纯自演化：系统接管三条规则滑杆，天气自己循环。
      // 打开时以当前滑杆为起点；滑杆变灰表示「现在不归你管」，但仍能看到数值在动。
      const evolveBtn = q(".oss-evolve");
      evolveBtn.addEventListener("click", () => {
        const next = !evolveState.active;
        // 【先更新按钮外观，再做重活】
        // setEvolve / paint / render 里任何一处抛异常，都会让后面的 setAttribute
        // 执行不到，表现就是「点了按钮但没高亮」。先改外观最稳。
        evolveBtn.setAttribute("aria-pressed", next ? "true" : "false");
        try {
          setEvolve(next);
        } catch (error) {
          console.warn("[Open Sea Shelter] evolve toggle failed", error);
          // 状态没切成功就把按钮外观回退，避免显示与实际不一致
          evolveBtn.setAttribute("aria-pressed", evolveState.active ? "true" : "false");
          return;
        }
        // 自演化不接管任何滑块，所以这里也不加任何「变灰」的 class ——
        // 用户随时都能调任何参数。
        // 打开：立刻重绘，让系统算出的值马上生效。
        // 关闭：setEvolve 已经把当前值冻结进设置，这里再重绘一次让面板对齐。
        // 重绘失败不该影响按钮状态，所以各自包一层。
        try { paint(); } catch (error) { console.warn("[Open Sea Shelter] paint failed", error); }
        try { render(readSettings()); } catch (error) { console.warn("[Open Sea Shelter] render failed", error); }
      });

      // ---- 四格按钮里的两个「展开」型按钮 ----
      // 其他地形：往左侧展开子面板（草地）。再点一次收起。
      const terrainBtn = q(".oss-terrain-btn");
      terrainBtn.addEventListener("click", () => {
        // 【只认一个状态，不玩 hidden 和 display 的配合】
        // 原来两个都写：hidden 属性 + 行内 display。expand 时只清 display 不碰 hidden，
        // collapse 时只设 hidden 不碰 display —— 两边各管一半，中间任何一处
        // （比如 setOpen 里的兜底写法）插一脚，状态就错位，表现为「点不动」。
        // 现在唯一的真相是 grassPanel.style.display：
        //   显示 = "block"，隐藏 = "none"。hidden 属性不再参与。
        const showing = grassPanel.style.display === "block";
        grassPanel.style.display = showing ? "none" : "block";
        terrainBtn.setAttribute("aria-expanded", showing ? "false" : "true");
      });
      // 调试模式：在本面板内部往上展开滑块长条。再点一次收起。
      const debugBtn = q(".oss-debug-btn");
      const debugPane = panel.querySelector(".oss-debug");
      debugBtn.addEventListener("click", () => {
        const next = debugPane.hidden;
        debugPane.hidden = !next;
        debugBtn.setAttribute("aria-expanded", next ? "true" : "false");
      });
      // 草地子面板不再有自己的保存按钮 —— 配方统一在主面板底部，
      // 一个配方包含天气 + 地形（见 RECIPE_KEYS）。
      enabledBox.addEventListener("change", () => commit({ enabled: enabledBox.checked }));
      // 只切海面：立刻把开关推给引擎，不等下一拍 —— 用户点了就想看到反应。
      if (seaVisibleBox) {
        seaVisibleBox.addEventListener("change", () => {
          commit({ seaVisible: seaVisibleBox.checked });
          if (typeof win.__ossSeaVisible === "function") {
            try { win.__ossSeaVisible(seaVisibleBox.checked); } catch (error) { /* 下一拍 syncOcean 会补 */ }
          }
        });
      }
      // 草地：立刻推给引擎，不等下一拍。引擎侧 grassPass 可能还没 init，
      // 拿不到接口时静默跳过，下一拍 syncOcean 会补。
      if (groundVisibleBox) {
        groundVisibleBox.addEventListener("change", () => {
          commit({ groundVisible: groundVisibleBox.checked });
          pushGround();
        });
      }
      // 【方块大陆的四个开关已全部搬走，这一段整体删除】
      // 原来这里有：
      //   启用创世大陆（总开关）   -> 换成主面板第五个模块按钮「🧱 建造模式」
      //   展示大陆 / 展示建筑      -> 换成主面板那排的两个开关按钮
      //   试放一块 / 统计文字      -> 调试工具，删掉
      //   syncVoxelMaster（两开关都关就自动取消总开关）-> 逻辑合并进建造模式按钮
      //
      // 按钮改设置后，pushGround 每 500ms 会从设置里读 voxelPlate/voxelBuild
      // 再推给引擎，所以这里不需要再挂 change 监听。
      function syncVoxelMaster() {
        // 保留这个空壳：建造模式按钮退出时可能还要用，且外部有同名引用。
        // 现在的实现是「两个子开关都关 → 整层退场」由引擎自己处理，
        // 所以这里什么都不用做。
      }
      // 试放空心盒 / 统计行已经删掉 —— 那是调试用的验证工具，
      // 跟着「创世大陆」那一段一起搬走了。方块数量想看的话点「仓库」。
      if (groundDensityRange) {
        groundDensityRange.addEventListener("input", () => {
          commitLive({ groundDensity: Number(groundDensityRange.value) }, "user");
          if (groundDensityValue) groundDensityValue.textContent = groundDensityRange.value + "%";
          pushGround();
        });
        groundDensityRange.addEventListener("change", () => clearSliderFrame());
      }
      // 花密度：和草密度一样，拖动时连续推送
      if (flowerDensityRange) {
        flowerDensityRange.addEventListener("input", () => {
          commitLive({ flowerDensity: Number(flowerDensityRange.value) }, "user");
          if (flowerDensityValue) flowerDensityValue.textContent = flowerDensityRange.value + "%";
          pushGround();
        });
        flowerDensityRange.addEventListener("change", () => clearSliderFrame());
      }
      // 积雪 / 湿润：手动覆盖。拖动即推，松手停拍。
      if (snowCoverRange) {
        snowCoverRange.addEventListener("input", () => {
          commitLive({ snowCover: Number(snowCoverRange.value) }, "user");
          if (snowCoverValue) snowCoverValue.textContent = snowCoverRange.value + "%";
          pushGround();
        });
        snowCoverRange.addEventListener("change", () => clearSliderFrame());
      }
      if (wetnessRange) {
        wetnessRange.addEventListener("input", () => {
          commitLive({ wetness: Number(wetnessRange.value) }, "user");
          if (wetnessValue) wetnessValue.textContent = wetnessRange.value + "%";
          pushGround();
        });
        wetnessRange.addEventListener("change", () => clearSliderFrame());
      }
      seaRange.addEventListener("input", () => commitLive({ sea: Number(seaRange.value) }, "user"));
      seaRange.addEventListener("change", () => clearSliderFrame());
      // 太阳位置滑杆与自动昼夜是互斥的两个模式，这是产品意图，不是 bug：
      //   拖滑杆 → 强制 autoCycle=false（「我要固定看夕阳」）
      //   开开关 → 引擎接管 daylight 循环（「我要看太阳自己动」）
      // 别把 input 里的 autoCycle:false 去掉，那样拖完松手太阳会立刻跑走。
      timeRange.addEventListener("input", () => commitLive({ time: Number(timeRange.value), autoCycle: false }, "user"));
      timeRange.addEventListener("change", () => clearSliderFrame());
      cycleBox.addEventListener("change", () => commit({ autoCycle: cycleBox.checked }));
      glassRange.addEventListener("input", () => commitLive({ glass: Number(glassRange.value) }, "user"));
      glassRange.addEventListener("change", () => clearSliderFrame());
      if (timeScaleRange) {
        timeScaleRange.addEventListener("input", () => commitLive({ timeScale: Number(timeScaleRange.value) }, "user"));
        timeScaleRange.addEventListener("change", () => clearSliderFrame());
      }
      lightningBox.addEventListener("click", () => commit({ lightning: lightningBox.getAttribute("aria-pressed") !== "true" }));
      if (lightningFreqRange) {
        lightningFreqRange.addEventListener("input", () => commitLive({ lightningFreq: Number(lightningFreqRange.value) }, "user"));
        lightningFreqRange.addEventListener("change", () => clearSliderFrame());
      }
      if (lightningCountRange) {
        lightningCountRange.addEventListener("input", () => commitLive({ lightningCount: Number(lightningCountRange.value) }, "user"));
        lightningCountRange.addEventListener("change", () => clearSliderFrame());
      }
      // ---- 沙盒三条规则滑杆 ----
      // 温度：改的是驱动层的目标温度（驱动层向它松弛，不会瞬间跳变）
      if (tempRange) {
        tempRange.addEventListener("input", () => {
          commitLive({ tempPos: Number(tempRange.value) }, "user");
          // 温度一改就重算一次天气，否则积雪/积水要等最多 2 秒才响应
          refreshWeatherNow();
        });
        tempRange.addEventListener("change", () => clearSliderFrame());
      }
      // 湿度：改的是水汽目标值。到饱和才下雨 —— 这是硬规则。
      if (humidRange) {
        humidRange.addEventListener("input", () => {
          commitLive({ humidPos: Number(humidRange.value) }, "user");
          // 湿度一改就重算，否则「拉到下雨」也要等 2 秒
          refreshWeatherNow();
        });
        humidRange.addEventListener("change", () => clearSliderFrame());
      }
      // 雾量滑杆已移除（雾模块本身不在了），这里不再绑事件。
      const onPointer = (event) => {
        if (!open) return;
        // 【必须把左侧子面板也算进来】
        // 只判断 panel.contains 的话，点子面板里的任何控件都会被当成「点在面板外」，
        // 于是立刻 setOpen(false) —— 表现为「子面板一弹出来，点一下就整个消失」。
        if (panel.contains(event.target) || fab.contains(event.target) || grassPanel.contains(event.target)) return;
        // 游戏窗 / 游戏目录也算「面板内」：点它们不该把主面板收起来，
        // 否则以后面板和游戏同屏时，点棋盘会把面板闪掉。
        // 用 closest 而不是闭包变量：这两个节点声明在 onPointer 之后，直接引用会撞 TDZ。
        if (event.target && event.target.closest && event.target.closest(".oss-game, .oss-gamemenu")) return;
        setOpen(false);
      };
      const onKey = (event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
      };
      doc.addEventListener("pointerdown", onPointer, true);
      doc.addEventListener("keydown", onKey);

      const offTheme = ctx.on("theme/change", () => { paint(); });
      const onPageHide = () => { postOcean(readSettings()); };
      win.addEventListener("pagehide", onPageHide);

      render(readSettings());
      // 启动时把存储里的云参数整套同步进 cloudUI（cloudUI 是面板态的本地副本）。
      // 以前这里只同步 auto 一个字段，其余五项每次都是写死的初值。
      Object.assign(cloudUI, cloudFromSettings());
      // 云面板初始值推给引擎（引擎可能还没加载，pushCloud 里会检查）
      renderCloud();
      pushCloud();
      // 光面板同理：引擎加载完才有 __ossSunSet，pushSun 内部会重试
      renderSun();
      pushSun();
      paint();

      // ---- 驱动层启动（温度场第一版）
      // 挂在 paint() 之后：此时引擎的 __ossState/__ossCloud 可能还没就绪，
      // 没关系 —— 第一拍照常走坏输入分支，打 [drive_bad_input] 而不抛错，
      // 等引擎起来后下一拍自动恢复。
      startDrive();
      driveSignal("ui", { step: "drive_started", grid: gridN, terrain: driveTerrain });

      // ---- 大肥鱼启动 ----
      // 等引擎就绪再开始：纹理入口 __ossPetTexture 是引擎脚本里定义的，
      // 脚本没加载前调用会被静默吞掉，鱼会一直停在「没纹理」状态。
      // 轮询只在 petEntity.boot 里做一处 —— 这里只交出「就绪后要做什么」。
      petEntity.boot(() => petScheduler.start());

      // ---- 接回上次的鱼会话 ----
      // 重启 DSH 之后会话还在，但没有任何地方会去接它 —— 鱼就不说话了。
      // 这里在启动时自动接一次，找不到就什么都不做。
      resumeMindSession();

      // ---- 主体模块开关（试验阶段）----
      // 关掉：停止产帧、清掉引擎里的纹理，Pass 什么都不画。
      // 不做销毁重建 —— 重建要重新等引擎、重新加载图，切一下会闪。
      const petOnBox = q("#oss-pet-on");
      if (petOnBox) {
        petOnBox.addEventListener("change", () => {
          const on = petOnBox.checked;
          try { petEntity.setActive(on); } catch (error) { /* 生灵没起来 */ }
        });
      }

      // ---- 手动让它睡 ----
      // 调调度器暴露的 sleepNow()，它会打断当前这段、走完整的「开始→循环→起来」三连。
      // 只有这条路会弹头顶的梦境面板（sleepByUser = true）。
      const petSleepBtn = q(".oss-pet-sleep");
      if (petSleepBtn) {
        petSleepBtn.addEventListener("click", () => {
          try { petScheduler.sleepNow(); } catch (error) { /* 调度器没起来 */ }
        });
      }
      const petSceneryBtn = q(".oss-pet-scenery");
      if (petSceneryBtn) {
        petSceneryBtn.addEventListener("click", () => {
          try { petScheduler.sceneryNow(); } catch (error) { /* 调度器没起来 */ }
        });
      }

      // ---- 每轮花费 ----
      // 数据来源不是余额接口，而是会话事件里本来就带着的 usage ——
      // 不开新接口、不要 API Key、不额外请求。
      //
      // 单价从真实账单反推，不是估的 —— 三项分别验算过，分毫不差：
      //   缓存命中 1,296,512 × 0.04/M = 0.05186048
      //   未命中      13,795 × 2.00/M = 0.02759
      //   输出           568 × 8.00/M = 0.004544
      //
      // 缓存命中便宜 50 倍（0.04 vs 2.00），这是这个插件敢说「聊得起」的底气：
      // 固定前缀几乎全被缓存命中，一轮真正按全价付的只有新输入和输出。
      // 单价变了就改这三个数。
      const PRICE = {
        cacheHit: 0.04,  // 元 / 百万 token —— 缓存命中的输入
        input: 2.0,      // 元 / 百万 token —— 未缓存的输入
        output: 8.0,     // 元 / 百万 token —— 输出
      };

      /** 把一次 usage 换算成人民币。没有数据返回 null。 */
      function turnCost(usage) {
        if (!usage || typeof usage !== "object") return null;
        // 【字段名兼容】宿主的 TokenUsage 规范是 inputTokens / outputTokens /
        // cacheReadTokens，但实际报文里吃过「字段名对不上、全部落成 0、
        // 只剩输出一项」的亏 —— 那一轮 5692 tok 被全按输出价算了 0.045 元。
        // 这里把常见别名都试一遍，避免同类问题。
        const pick = (...names) => {
          for (const n of names) {
            const v = usage[n];
            if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v);
          }
          return 0;
        };
        const hit = pick("cacheReadTokens", "cachedTokens", "cacheHitTokens", "promptCacheHitTokens");
        const out = pick("outputTokens", "completionTokens", "generatedTokens");
        const total = pick("inputTokens", "promptTokens", "inputTokenCount");
        // 【这里踩过一次】inputTokens 的语义在不同实现里不一样：
        //   a) 含缓存的全部输入  → fresh = total - hit
        //   b) 只是未命中那部分  → fresh = total
        // 一开始只按 (a) 写，遇到 (b) 时 total - hit 是负数、被夹成 0，
        // 结果「未命中」那笔钱一分没算，算出来的钱比账单少。
        // 现在两种都算出来，取合理的那一个：都非负就取小的（不重复计费），
        // 只有一个非负就用它。
        const a = total - hit;          // (a) 的解释
        const b = total;                // (b) 的解释
        // 判据很简单：命中量不可能超过总输入。
        //   total >= hit → total 是「含缓存的全部输入」，未命中 = total - hit
        //   total <  hit → total 只报了未命中部分，未命中 = total
        const fresh = total >= hit ? a : b;
        const yuan = (hit * PRICE.cacheHit + fresh * PRICE.input + out * PRICE.output) / 1e6;
        return { yuan, hit, fresh, out };
      }

      let costEl = null;
      function noteTurnCost(usage) {
        const c = turnCost(usage);
        if (!c) return;
        if (!costEl) {
          costEl = doc.createElement("div");
          costEl.className = "oss-pet-cost";
          costEl.style.cssText = [
            "position:fixed", "z-index:2147480110",
            "padding:2px 8px", "border-radius:999px",
            "font:inherit", "font-size:10px", "line-height:1.6",
            "color:#d9a93c", "white-space:nowrap", "pointer-events:none",
            "background:rgba(18,22,30,.72)",
            "border:1px solid #d9a93c55",
            "backdrop-filter:blur(8px)", "-webkit-backdrop-filter:blur(8px)",
            "display:none",
          ].join(";");
          doc.body.appendChild(costEl);
        }
        // 金额显示：一轮通常只有千分之几元，位数不够就会看成 0。
        // 之前的写法是 "¥0.0" + round(yuan*1000) —— 0.00099 会被四舍五入成 1，
        // 显示成 ¥0.01，放大了十倍。现在按量级选小数位，不做取整。
        //   >= 0.01   → 三位小数，如 ¥0.045
        //   >= 0.001  → 四位，如 ¥0.0040
        //   更小       → 五位，如 ¥0.00099
        const shown = c.yuan >= 0.01 ? "¥" + c.yuan.toFixed(3)
          : c.yuan >= 0.001 ? "¥" + c.yuan.toFixed(4)
          : "¥" + c.yuan.toFixed(5);
        // 主体只显示钱；token 数挪进悬停 —— 宿主自己那行已经在报 token 了，
        // 两边重复没必要，这里突出「一轮多少钱」。
        costEl.textContent = "本轮 " + shown;
        costEl.title = "缓存命中 " + c.hit + " tok · 未缓存 " + c.fresh + " tok · 输出 " + c.out + " tok";
        costEl.style.display = "block";
        // 立刻摆一次（placeBubble 是函数声明，会提升，这里能直接调）。
        try { placeBubble(); } catch (error) { /* 气泡还没建好就等下一帧 */ }
      }

      // ---- 画像面板 ----
      // 只有你能写，存在 localStorage，AI 读不到也改不了 ——
      // 写进工作区文件的话，它自己也能改，那就变成它给自己写人设了。
      function getProfile() {
        try { return String(win.localStorage.getItem(PROFILE_KEY) || ""); } catch (error) { return ""; }
      }
      function setProfile(v) {
        try { win.localStorage.setItem(PROFILE_KEY, String(v || "")); } catch (error) { /* 存不下就本次生效 */ }
      }

      let profilePanel = null;
      function openProfilePanel() {
        if (profilePanel) { closeProfilePanel(); return; }
        const wrap = doc.createElement("div");
        wrap.className = "oss-profile";
        wrap.style.cssText = [
          "position:fixed", "left:50%", "top:50%", "transform:translate(-50%,-50%)",
          "z-index:2147480130", "width:min(440px, 92vw)",
          "padding:16px 18px", "border-radius:16px",
          "background:rgba(18,22,30,.9)",
          "border:1px solid #d9a93c66",
          "backdrop-filter:blur(14px)", "-webkit-backdrop-filter:blur(14px)",
          "box-shadow:0 18px 56px #00000066",
          "font:inherit", "color:#e8eef8", "display:flex", "flex-direction:column", "gap:10px",
        ].join(";");

        const title = doc.createElement("div");
        title.textContent = "🎭 你希望大肥鱼是什么样的人";
        title.style.cssText = "font-size:13px;font-weight:700;letter-spacing:.3px";

        const hint = doc.createElement("div");
        hint.textContent = "一句话就行：你希望它怎么对你说话，或者你希望它是什么性格。它每次跟你说话都会先想到这句。";
        hint.style.cssText = "font-size:11px;opacity:.55;line-height:1.6";

        const area = doc.createElement("textarea");
        area.value = getProfile();
        area.rows = 6;
        area.placeholder = "比如：别太客气，有话直说；喜欢问我在干嘛；偶尔损我两句也行。";
        area.style.cssText = [
          "width:100%", "box-sizing:border-box", "resize:vertical",
          "font:inherit", "font-size:12px", "line-height:1.7",
          "padding:9px 11px", "border-radius:10px",
          "background:#00000055", "color:#e8eef8",
          "border:1px solid #ffffff22", "outline:none",
        ].join(";");

        const row = doc.createElement("div");
        row.style.cssText = "display:flex;gap:8px;justify-content:flex-end";

        const mk = (label, primary) => {
          const b = doc.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.style.cssText = [
            "all:unset", "cursor:pointer", "padding:6px 16px", "border-radius:9px",
            "font-size:11.5px", "font-weight:600",
            primary
              ? "background:linear-gradient(180deg,#f0c14b,#d9a132);color:#241700"
              : "border:1px solid #ffffff33;color:#e8eef8",
          ].join(";");
          return b;
        };
        const cancel = mk("取消", false);
        const save = mk("保存", true);
        cancel.addEventListener("click", () => { closeProfilePanel(); });
        save.addEventListener("click", () => {
          setProfile(area.value);
          try { console.log("[weather-sandbox] 画像已保存: " + String(area.value || "").slice(0, 60)); } catch (error) { /* 没有 console */ }
          closeProfilePanel();
        });
        row.append(cancel, save);

        wrap.append(title, hint, area, row);
        doc.body.appendChild(wrap);
        profilePanel = wrap;
        try { area.focus(); } catch (error) { /* 无所谓 */ }
      }
      function closeProfilePanel() {
        if (!profilePanel) return;
        try { profilePanel.remove(); } catch (error) { /* 已移除 */ }
        profilePanel = null;
      }

      // ---- 鱼的气泡 ----
      // 鱼说的话：贴着输入框上方左半边的一块区域，内容完整可滚动。
      const bubble = doc.createElement("div");
      bubble.className = "oss-pet-bubble";
      bubble.style.cssText = [
        // 锚在输入框上方，不跟鱼跑：浮动定位在宿主里不可靠。
        "position:fixed", "z-index:2147480050",
        "padding:10px 14px", "border-radius:14px",
        // 透明底 + 淡边框：是一块区域，不是一堆浮字。
        "background:transparent",
        "border:1px solid rgba(217,169,60,.45)",
        "color:#e8eef8",
        "text-shadow:0 1px 3px rgba(0,0,0,.85)",
        "font:inherit", "font-size:13px", "line-height:1.7",
        "box-sizing:border-box",
        // 要能滚动就必须接鼠标事件；否则滚轮会穿到下面的画面上。
        "pointer-events:auto",
        "cursor:default",
        "max-height:38vh", "overflow-y:auto", "overflow-x:hidden",
        "white-space:pre-wrap", "word-break:break-word",
        "scrollbar-width:thin", "overscroll-behavior:contain",
      ].join(";");
      // 气泡里的文字单独一层，方便和折叠按钮分开排。
      const bubbleText = doc.createElement("div");
      bubbleText.style.cssText = "padding-right:14px";
      // 收起：气泡缩成一条金线，点金线展开。收起期间照样收消息，但不自动弹开。
      const bubbleFold = doc.createElement("button");
      bubbleFold.type = "button";
      bubbleFold.textContent = "−";
      bubbleFold.title = "收起（点金线展开）";
      bubbleFold.style.cssText = [
        "position:absolute", "top:2px", "right:4px",
        "width:16px", "height:16px", "padding:0", "line-height:14px",
        "border:none", "border-radius:6px", "background:transparent",
        "color:inherit", "opacity:.45", "cursor:pointer",
        "font-size:13px", "text-align:center", "font-weight:700",
      ].join(";");
      bubbleFold.addEventListener("mouseenter", () => { bubbleFold.style.opacity = "1"; });
      bubbleFold.addEventListener("mouseleave", () => { bubbleFold.style.opacity = ".45"; });
      bubbleFold.addEventListener("click", (e) => {
        e.stopPropagation();
        setBubbleCollapsed(true);
      });
      bubble.style.position = "fixed";
      bubble.append(bubbleText, bubbleFold);
      bubble.style.display = "none";
      host.append(bubble);

      // ---- 收起 / 展开 ----
      let bubbleCollapsed = false;
      let bubbleHasContent = false;
      const bubbleFoldBar = doc.createElement("div");
      bubbleFoldBar.style.cssText = [
        "position:absolute", "left:0", "right:0", "top:50%",
        "height:3px", "margin-top:-1.5px", "border-radius:2px",
        "background:linear-gradient(90deg, rgba(217,169,60,.15), rgba(217,169,60,.9), rgba(217,169,60,.15))",
        "cursor:pointer", "display:none",
      ].join(";");
      bubbleFoldBar.title = "展开";
      bubbleFoldBar.addEventListener("click", (e) => {
        e.stopPropagation();
        setBubbleCollapsed(false);
      });
      bubble.append(bubbleFoldBar);

      function setBubbleCollapsed(on) {
        if (on && !bubbleHasContent) return;   // 没内容就没必要收起
        bubbleCollapsed = !!on;
        if (bubbleCollapsed) {
          bubble.style.background = "transparent";
          bubble.style.border = "1px solid transparent";
          bubble.style.height = "14px";
          bubble.style.maxHeight = "14px";
          bubble.style.padding = "0";
          bubble.style.overflow = "hidden";
          bubbleText.style.display = "none";
          bubbleFold.style.display = "none";
          bubbleFoldBar.style.display = "block";
        } else {
          bubble.style.border = "1px solid rgba(217,169,60,.45)";
          bubble.style.height = "";
          bubble.style.maxHeight = "38vh";
          bubble.style.padding = "10px 14px";
          // 收起时设过 overflow:hidden（为了让金线不被裁），展开要复位
          bubble.style.overflow = "";
          bubble.style.overflowY = "auto";
          bubble.style.overflowX = "hidden";
          bubbleText.style.display = "";
          bubbleFold.style.display = "";
          bubbleFoldBar.style.display = "none";
          // 展开时重摆一次：收起期间高度变了，位置得按新高度重算
          try { placeBubble(); } catch (error) { /* 还没定义就算了 */ }
        }
        // 花费标签在收起时藏起来，展开时重新露出来（它有自己的定位逻辑）
        if (costEl) costEl.style.display = bubbleCollapsed ? "none" : "block";
      }
      let bubbleTimer = 0;
      const bubbleHide = () => {
        if (bubbleTimer) { win.clearTimeout(bubbleTimer); bubbleTimer = 0; }
        bubble.style.display = "none";
        bubbleText.textContent = "";   // 只清文字，不清结构（关闭按钮要留着）
      };
      // 鱼每说一句，气泡跟着鱼的位置走（每 120ms 量一次，和梦境面板同一套做法）
      let bubbleFollow = 0;
      // 当前正在播的音频。声明在这里而不是出声那一段：气泡的「什么时候收」
      // 要看它是否还在播，而气泡代码在上面。晚声明会撞 TDZ。
      let voiceAudio = null;
      const placeBubble = () => {
        // 锚输入区座位；量不到就退到屏幕底往上 120px，不能因为读不到宿主结构就消失。
        let seat = null;
        try { seat = doc.querySelector("[data-composer-seat]"); } catch (error) { seat = null; }
        // 锚顶边而不是底边：锚底边会让气泡压在输入框上。
        let left = 0, right = win.innerWidth, seatTop = win.innerHeight - 120;
        if (seat) {
          try {
            const r = seat.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              left = r.left; right = r.right; seatTop = r.top;
            }
          } catch (error) { /* 用兜底值 */ }
        }
        const halfW = Math.max(200, (right - left) / 2);
        bubble.style.left = Math.round(left) + "px";
        bubble.style.width = Math.round(halfW) + "px";
        bubble.style.maxWidth = Math.round(halfW) + "px";
        // 底边贴着输入框**顶边往上 6px**，气泡整体在输入框上方。
        bubble.style.bottom = Math.round(win.innerHeight - seatTop + 6) + "px";
        bubble.style.top = "auto";
        // 花费标签贴在气泡**上沿**（气泡现在贴着输入框底边，下方没有空间），
        // 水平对齐气泡左边。
        if (costEl && costEl.style.display !== "none") {
          try {
            const r = bubble.getBoundingClientRect();
            if (r.height > 0) {
              costEl.style.left = Math.round(r.left) + "px";
              costEl.style.top = Math.round(Math.max(4, r.top - 22)) + "px";
            }
          } catch (error) { /* 量不到就保持上次位置 */ }
        }
      };
      bubbleOf = (text, finalOnly) => {
        // 动作暗号：AI 想在说话的同时做点什么，就在句尾挂一个 [[睡]] 这类记号。
        // 只认这 4 个，别的一律当正文保留 —— 认错会吞掉用户的话，比不识别更糟。
        // 记号剥掉之后才进气泡，用户看到的只是一句人话。
        const raw = String(text || "");
        const ACTIONS = { "[[睡]]": "sleepNow", "[[看]]": "sceneryNow", "[[玩]]": "react", "[[走]]": "reactWalk" };
        let hit = null;
        let clean = raw;
        for (const token of Object.keys(ACTIONS)) {
          if (clean.indexOf(token) === -1) continue;
          hit = ACTIONS[token];
          clean = clean.split(token).join("");
        }
        clean = clean.replace(/[ \t]+\n/g, "\n").trim();
        if (hit) {
          try {
            if (petScheduler && typeof petScheduler[hit] === "function") petScheduler[hit]();
          } catch (error) { /* 调度器没起来，说话照常 */ }
        }
        if (!clean) return;
        bubbleText.textContent = clean;
        bubbleHasContent = true;
        // 收起状态下不自动弹开：内容照常更新，但保持那条金线。
        // 要不要看由人决定 —— 一条正在说的话不该自己把窗口撑开打断你。
        bubble.style.display = "block";
        // 流式更新时不要跳回顶部（用户正在往下读），只有换了一条消息才归零。
        if (finalOnly) {
          try { bubble.scrollTop = 0; } catch (error) { /* 无所谓 */ }
        }
        placeBubble();
        // 先出气泡再出声：声音那条路抛错不能连带掐掉显示。
        if (finalOnly) {
          try { Promise.resolve(speakText(clean)).catch(() => {}); }
          catch (error) { /* 出不了声不影响气泡 */ }
        }
        if (bubbleFollow) win.clearInterval(bubbleFollow);
        bubbleFollow = win.setInterval(placeBubble, 120);
        // 不自动消失：何时收起由人决定，不交给计时器。
        if (bubbleTimer) { win.clearTimeout(bubbleTimer); bubbleTimer = 0; }
      };

      // ---- 出声 ----
      // 本插件的 /-tts（qora-voca-zh，服务端跑 ONNX）。服务端不在就安静。
      const QORA_TTS = "/dsh-weather-sandbox/-tts";
      let voiceInflight = false;
      let voiceStartedAt = 0;   // 上一次合成开始的时间，用来判断是否卡死
      // qora 音色：F2 年轻女声 / M2 成熟男声 / M3 年轻男声。
      // 一条会自说自话的鱼，用 M3（年轻男声，清亮）比女声更像「话痨」。
      // 存 localStorage：换一次就一直是这个声音，重启也记得。
      // 常量本身声明在 setImmersive 之前（那里建按钮时要用，晚声明会撞 TDZ）。
      function getQoraVoice() {
        try {
          const v = win.localStorage.getItem(QORA_VOICE_KEY);
          if (v && QORA_VOICES.indexOf(v) >= 0) return v;
        } catch (error) { /* 读不到用默认 */ }
        return "M3";
      }
      function setQoraVoice(v) {
        try { win.localStorage.setItem(QORA_VOICE_KEY, v); } catch (error) { /* 存不下就本次生效 */ }
      }

      // 自动播放被拦时，把那一句记下来，等用户下一次交互补播。
      // 监听常驻：切换会话后浏览器会重新要求手势。
      let pendingSpeak = null;
      let speakUnlocked = false;
      function installSpeakUnlock() {
        if (speakUnlocked) return;   // 只挂一次监听，但监听常驻不摘
        const unlock = () => {
          if (!pendingSpeak) return;
          const url = pendingSpeak;
          pendingSpeak = null;
          // 用户已经交互过，这一次一定能播
          try { playUrl(url, true); } catch (error) { /* 还是不行就算了 */ }
        };
        doc.addEventListener("pointerdown", unlock, { capture: true, passive: true });
        doc.addEventListener("keydown", unlock, { capture: true, passive: true });
        // 保留一次性哨兵，防止重复挂监听（不是防止补播）
        speakUnlocked = true;
      }

      // 取回一段音频并播放。返回 true 表示真的拿到并开始播了。
      async function playUrl(url, forced) {
        // 带超时的 fetch：切会话时浏览器可能把请求挂起，
        // 不给超时的话这个 await 永远不返回（连带 speakText 里的兜底也执行不到）。
        let res;
        try {
          const ctrl = typeof win.AbortController === "function" ? new win.AbortController() : null;
          const timer = ctrl ? win.setTimeout(() => ctrl.abort(), 12000) : 0;
          try {
            res = await fetch(url, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined });
          } finally {
            if (timer) win.clearTimeout(timer);
          }
        } catch (error) {
          console.warn("[weather-sandbox] 取音频失败: " + (error && error.name ? error.name : error));
          return false;
        }
        if (!res.ok) return false;
        const blob = await res.blob();
        if (!blob || blob.size === 0) return false;
        const objUrl = URL.createObjectURL(blob);
        const audio = new win.Audio(objUrl);
        // 排队播放：等上一句播完再播这一句，不打断。
        try {
          if (voiceAudio) {
            const prev = voiceAudio;
            if (!prev.ended && !prev.paused) {
              await new Promise((done) => {
                const finish = () => done();
                prev.addEventListener("ended", finish, { once: true });
                prev.addEventListener("error", finish, { once: true });
                win.setTimeout(finish, 20000);   // 上一句卡住时最多等 20 秒
              });
            }
          }
        } catch (error) { /* 上一句有问题也不能卡死这一句 */ }
        voiceAudio = audio;
        const revoke = () => { try { URL.revokeObjectURL(objUrl); } catch (error) { /* 已回收 */ } };
        audio.addEventListener("ended", revoke, { once: true });
        audio.addEventListener("error", revoke, { once: true });
        const played = audio.play();
        if (played && typeof played.catch === "function") {
          played.catch((error) => {
            console.warn("[weather-sandbox] 播放失败: " + (error && error.name ? error.name : error));
            // NotAllowedError = 还没有用户手势。把这一句记下来，
            // 下一次点击/按键时补播（installSpeakUnlock 负责）。
            if (error && error.name === "NotAllowedError" && !forced) {
              pendingSpeak = url;
              installSpeakUnlock();
            }
            revoke();
          });
        }
        return true;
      }

      async function speakText(text) {
        const clean = String(text || "").trim();
        if (!clean) return;
        // 上一句没回就丢弃；但超过 15 秒视为卡死放行 ——
        // 切会话时 fetch 可能被挂起，永远不返回。
        if (voiceInflight) {
          if (Date.now() - voiceStartedAt < 15000) return;
          console.warn("[weather-sandbox] 上一句合成卡住了，强制放行")
        }
        voiceInflight = true;
        voiceStartedAt = Date.now();
        try {
          const url = QORA_TTS
            + "?voice=" + encodeURIComponent(getQoraVoice())
            + "&text=" + encodeURIComponent(clean);
          const ok = await playUrl(url);
          if (ok) return;
          // 没拿到音频：多半是 qora 没装、Python 不在，或者这一句前端不认识（纯标点）。
          // 不换别的引擎 —— 这个插件只认自己那一个，声音要统一。
          console.warn("[weather-sandbox] 这一句没合成出来（qora 不可用或句子无法成音）");
        } catch (error) {
          console.warn("[weather-sandbox] 语音异常: " + (error && error.message ? error.message : error));
        } finally {
          voiceInflight = false;
        }
      }

      // ---- 游戏：两层，不是一层 ----
      // 第一层是目录（轻、小，从按钮往上弹）；第二层才是游戏画面（大、居中）。
      // 合成一层的话，不玩游戏时它也挡视线；而且想换游戏得先关掉再打开。
      // 分成两层，目录一直在，随时换；关掉画面目录也没了，画面干净。
      //
      // 两层都用深色毛玻璃，和面板、梦境框、日记框同一套语言：
      // 后面的海模糊可见（说明它在世界里），颜色够深，内容不会被浪吃掉。
      //
      // 但「深色固定」有个毛病：正午的海和深夜的海，游戏窗颜色一模一样，
      // 看起来像一张贴纸浮在世界上面，不像嵌在里面。所以底色跟着世界的光走：
      //   daylight 0→100 决定明暗；天越暗，窗越暗；低日照时偏暖（黄昏那口橙）。
      // 每秒跟一次就够 —— 光的变化本来就很慢，跟着 60fps 刷是白烧 CPU。
      function worldTint() {
        let d = 55;
        let cloudy = 0;
        try {
          if (typeof win.__ossState === "function") {
            const st = win.__ossState();
            if (st && Number.isFinite(st.daylight)) d = st.daylight;
            if (st && st.cloud && Number.isFinite(st.cloud.amount)) cloudy = st.cloud.amount;
          }
        } catch (error) { /* 引擎没起来：用默认 */ }
        const t = Math.max(0, Math.min(100, d)) / 100;
        // 亮时底子偏浅灰蓝，暗时偏深蓝黑
        const hue = t > 0.45 ? [46, 56, 68] : [16, 20, 28];
        // 云越多越灰（压掉一点饱和）
        const gray = Math.max(0, Math.min(0.5, cloudy * 0.5));
        const base = [0, 1, 2].map((i) => Math.round(hue[i] * (1 - gray) + 120 * gray));
        // 黄昏（日照 10~40）给一点暖色，像海面反上来的光
        const warm = t > 0.1 && t < 0.4 ? (1 - Math.abs(t - 0.25) / 0.15) * 0.35 : 0;
        const r = Math.round(base[0] + (200 - base[0]) * warm);
        const g = Math.round(base[1] + (140 - base[1]) * warm);
        const b = Math.round(base[2] + (70 - base[2]) * warm);
        // 明暗越亮，透明度略降（让海透出来）；越暗越实，字更清楚
        const alpha = (0.78 + (1 - t) * 0.14).toFixed(3);
        return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
      }

      function gameGlass() {
        return [
          "background:" + worldTint(),
          "border:1px solid #d9a93c66",
          "backdrop-filter:blur(14px)", "-webkit-backdrop-filter:blur(14px)",
          "box-shadow:0 18px 56px #00000066",
          "font:inherit", "color:#e8eef8",
          // 底色每秒会变，给个过渡，不然像闪
          "transition:background 900ms ease",
        ].join(";");
      }

      // 第一层：目录。从游戏按钮正上方弹出，往左展开。
      const gameMenu = doc.createElement("div");
      gameMenu.className = "oss-gamemenu";
      gameMenu.style.cssText = [
        // 贴在游戏按钮（right:266 / bottom:14 / 高30）的正上方，右边对齐
        "position:fixed", "right:266px", "bottom:52px", "z-index:2147480121",
        "display:none", "flex-direction:column", "gap:3px",
        "min-width:112px", "padding:6px", "border-radius:12px",
        gameGlass(),
      ].join(";");
      doc.body.appendChild(gameMenu);

      // 第二层：游戏画面。屏幕正中。
      // 试过投影成「立在 3D 里的一块屏幕」，相机一动就晃，撤了。
      const gameWin = doc.createElement("div");
      gameWin.className = "oss-game";
      gameWin.style.cssText = [
        "position:fixed", "left:50%", "top:50%", "transform:translate(-50%,-50%)",
        "z-index:2147480122",
        "width:min(760px, 92vw)", "max-height:88vh",
        "display:none", "flex-direction:column",
        "border-radius:16px", "overflow:hidden",
        gameGlass(),
      ].join(";");
      gameWin.innerHTML = [
        '<div class="oss-game-bar" style="display:flex;align-items:center;gap:8px;padding:9px 12px;',
        'border-bottom:1px solid #ffffff14;cursor:grab;user-select:none">',
        '<span style="font-size:11.5px;font-weight:600;letter-spacing:.4px;color:#d9a93c">🎮</span>',
        '<span class="oss-game-title" style="font-size:11.5px;opacity:.85"></span>',
        '<span style="flex:1"></span>',
        '<button type="button" class="oss-game-close" style="all:unset;cursor:pointer;',
        'padding:2px 6px;border-radius:6px;opacity:.7;font-size:14px">×</button>',
        '</div>',
        '<div class="oss-game-stage" style="padding:12px;display:flex;align-items:center;',
        'justify-content:center;overflow:auto"></div>',
      ].join("");
      doc.body.appendChild(gameWin);

      const gameStage = gameWin.querySelector(".oss-game-stage");
      const gameTitle = gameWin.querySelector(".oss-game-title");
      let gameOpen = false;
      let gameMenuOpen = false;
      let gameTintTimer = 0;

      // 游戏目录：加游戏 = 这里加一行 + 写个 setup。
      const GAMES = [
        { id: "bomberman", name: "炸弹人", setup: makeBomberman },
      ];

      const BOMBER_BASE = "/dsh-weather-sandbox/games/bomberman/";
      let bomberMounted = false;

      // ╔══════════════════════════════════════════════════════════════════╗
      // ║  游戏模块 · UI 挂载 · 区块二                                      ║
      // ║                                                                  ║
      // ║  只负责「把游戏画面装进窗口」，不含任何 AI 逻辑。                    ║
      // ║  游戏产物入口名（index-<hash>.js）每次构建都会变，                 ║
      // ║  改完源码重新构建后，必须同步下面的 import 路径。                   ║
      // ╚══════════════════════════════════════════════════════════════════╝
      function makeBomberman() {
        const wrap = doc.createElement("div");
        wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;width:100%;align-items:center";

        const hint = doc.createElement("div");
        hint.style.cssText = "font-size:11px;opacity:.65;text-align:center";
        hint.textContent = "方向键移动 · X 放炸弹 · 空格引爆 · S 存档";

        const host = doc.createElement("div");
        host.id = "bomberman-container";
        host.style.cssText = [
          "width:100%", "max-width:1024px",
          "border-radius:10px", "overflow:hidden", "background:#000",
          "min-height:580px",
        ].join(";");

        wrap.append(host, hint);

        const mount = async () => {
          if (bomberMounted) return;
          bomberMounted = true;
          try {
            hint.textContent = "正在加载炸弹人…";
            await import(BOMBER_BASE + "assets/phaser-DJe_tbjO.js").catch(() => null);
            await import(BOMBER_BASE + "assets/index-DYuv7nOp.js");
            hint.textContent = "方向键移动 · X 放炸弹 · 空格引爆 · S 存档";
          } catch (error) {
            bomberMounted = false;
            hint.textContent = "加载失败: " + (error && error.message ? error.message : error);
          }
        };

        win.setTimeout(mount, 60);

        wrap.__dispose = () => {
          bomberMounted = false;
          try {
            host.innerHTML = "";
          } catch (error) { /* 已卸载 */ }
        };
        return wrap;
      }

      function bomberDo(op, arg) {
        const gm = win.__bmGame;
        if (gm && typeof gm.act === "function") gm.act(op, arg);
      }

      function renderGameList() {
        gameMenu.textContent = "";
        for (const g of GAMES) {
          const b = doc.createElement("button");
          b.type = "button";
          b.textContent = g.name;
          b.style.cssText = [
            "all:unset", "cursor:pointer", "padding:7px 10px", "border-radius:8px",
            "font-size:11.5px", "color:#e8eef8", "opacity:.8",
            "transition:background .15s,opacity .15s",
          ].join(";");
          b.addEventListener("mouseenter", () => { b.style.background = "#ffffff14"; b.style.opacity = "1"; });
          b.addEventListener("mouseleave", () => { b.style.background = ""; b.style.opacity = ".8"; });
          b.addEventListener("click", () => openGame(g));
          gameMenu.appendChild(b);
        }
      }

      function setGameMenu(on) {
        gameMenuOpen = !!on;
        gameMenu.style.display = gameMenuOpen ? "flex" : "none";
      }

      function openGame(g) {
        // 选了游戏，目录就收起 —— 目录的用途已经完成，不该一直挂着。
        setGameMenu(false);
        gameTitle.textContent = g.name;
        gameStage.textContent = "";
        setGameOpen(true);
        if (!g.setup) {
          const hint = doc.createElement("div");
          hint.style.cssText = "font-size:12px;opacity:.6;text-align:center;line-height:1.8";
          hint.textContent = "「" + g.name + "」还没接上";
          gameStage.appendChild(hint);
          return;
        }
        try { gameStage.appendChild(g.setup()); }
        catch (error) {
          gameStage.textContent = "打开失败：" + (error && error.message ? error.message : error);
        }
      }

      function setGameOpen(on) {
        const was = gameOpen;
        gameOpen = !!on;
        // 挂到 window 上给「世界点击」那几处共享：它们定义在游戏窗之前，
        // 拿不到闭包变量；用 typeof 判断也不够（TDZ 会抛错），所以走一个显式标记。
        win.__ossGameOpen = gameOpen;
        gameWin.style.display = gameOpen ? "flex" : "none";
        // 鱼的反应：开游戏 → 走到下方、转身背对、定住；关游戏 → 转回来继续走。
        // 只在状态真的变化时调，避免重复开窗也让它重新走一遍。
        if (gameOpen && !was) {
          try { petScheduler.playGame(); } catch (error) { /* 生灵没起来 */ }
          refreshGameTint();
        } else if (!gameOpen && was) {
          try { petScheduler.stopGame(); } catch (error) { /* 同上 */ }
          if (gameTintTimer) { win.clearInterval(gameTintTimer); gameTintTimer = 0; }
        }
      }

      // 颜色跟着世界走：开窗时起一个 1 秒的定时器，关窗就停。
      // 只在窗开着的时候跑 —— 关了还每秒算一遍颜色是纯浪费。
      function refreshGameTint() {
        const bg = worldTint();
        try { gameWin.style.background = bg; } catch (error) { /* 无所谓 */ }
        try { gameMenu.style.background = bg; } catch (error) { /* 无所谓 */ }
        if (gameTintTimer) win.clearInterval(gameTintTimer);
        gameTintTimer = win.setInterval(() => {
          if (!gameOpen) {
            win.clearInterval(gameTintTimer);
            gameTintTimer = 0;
            return;
          }
          const next = worldTint();
          try { gameWin.style.background = next; } catch (error) { /* 无所谓 */ }
          try { gameMenu.style.background = next; } catch (error) { /* 无所谓 */ }
        }, 1000);
      }

      renderGameList();
      gameWin.querySelector(".oss-game-close").addEventListener("click", () => setGameOpen(false));

      // 拖标题栏移动窗口；双击回屏幕正中。
      (() => {
        const bar = gameWin.querySelector(".oss-game-bar");
        let drag = null;
        const home = () => {
          gameWin.style.left = "50%";
          gameWin.style.top = "50%";
          gameWin.style.transform = "translate(-50%,-50%)";
        };
        bar.addEventListener("pointerdown", (e) => {
          if (e.target.closest(".oss-game-close")) return;
          const r = gameWin.getBoundingClientRect();
          drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          bar.style.cursor = "grabbing";
          try { bar.setPointerCapture(e.pointerId); } catch (error) { /* 没有也行 */ }
        });
        bar.addEventListener("pointermove", (e) => {
          if (!drag) return;
          const w = gameWin.offsetWidth;
          const h = gameWin.offsetHeight;
          const x = Math.max(8, Math.min(win.innerWidth - w - 8, e.clientX - drag.dx));
          const y = Math.max(8, Math.min(win.innerHeight - h - 8, e.clientY - drag.dy));
          gameWin.style.left = x + "px";
          gameWin.style.top = y + "px";
          gameWin.style.transform = "none";
        });
        const stop = () => { if (drag) { drag = null; bar.style.cursor = "grab"; } };
        bar.addEventListener("pointerup", stop);
        bar.addEventListener("pointercancel", stop);
        bar.addEventListener("dblclick", home);
      })();


      // ---- 日记浮层 ----
      // 点「日记」展开的一列文字。不做翻页动画 —— 用户未必会看，先让它存在。
      const diaryPanel = doc.createElement("div");
      diaryPanel.className = "oss-diary";
      diaryPanel.style.cssText = [
        "display:none", "position:fixed", "z-index:2147480110",
        // 固定高度，只装得下三条。多了用滚动条拖 —— 不固定的话
        // 条目堆到 50 条时这个框会一直往下长，盖住半个画面。
        // 一行头（10px）+ 正文一行（约 19px）+ 内边距，一条约 44px；
        // 三条 + 标题 + 上下内边距 ≈ 170px。
        "width:260px", "height:170px", "overflow-y:auto", "overflow-x:hidden",
        // 细一点的滚动条，别喧宾夺主
        "scrollbar-width:thin",
        "padding:10px 12px", "border-radius:10px",
        "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 94%, transparent)",
        "border:1px solid #d9a93c99",
        "backdrop-filter:blur(12px)", "-webkit-backdrop-filter:blur(12px)",
        "box-shadow:0 4px 18px #00000040",
        "font:inherit", "font-size:11.5px", "line-height:1.65",
      ].join(";");
      (doc.body || doc.documentElement).appendChild(diaryPanel);

      const renderDiary = () => {
        const list = readDiary();
        const nm = readPetName();
        const titleText = nm ? (nm + "的做梦日记") : "它的做梦日记";
        const title = '<div style="font-size:10px;letter-spacing:.16em;color:#c9922a;'
          + 'margin-bottom:6px">' + titleText.replace(/[<>&]/g, "") + '</div>';
        if (!list.length) {
          diaryPanel.innerHTML = title
            + '<div style="color:#888;font-size:10.5px">还没有做过梦。点「睡觉与做梦」，等它睡一觉。</div>';
          return;
        }
        const rows = list.slice().reverse().map((e) => {
          const day = Number.isFinite(e.day) ? e.day : 0;
          const y = Math.floor(day / DAYS_PER_YEAR);
          const stamp = y > 0 ? (y + " 年 " + (day % DAYS_PER_YEAR) + " 天") : ("第 " + day + " 天");
          const wx = e.weather ? (" · " + String(e.weather).replace(/[<>&]/g, "")) : "";
          return '<div style="padding:5px 0;border-top:1px solid #00000010">'
            + '<div style="color:#c9922a;font-size:10px">' + stamp + wx + '</div>'
            + '<div>' + String(e.text || "").replace(/[<>&]/g, "") + '</div></div>';
        });
        diaryPanel.innerHTML = title + rows.join("");
      };

      const petDiaryBtn = q(".oss-pet-diary");
      if (petDiaryBtn) {
        petDiaryBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (diaryPanel.style.display === "block") { diaryPanel.style.display = "none"; return; }
          renderDiary();
          const r = petDiaryBtn.getBoundingClientRect();
          diaryPanel.style.left = Math.max(8, Math.min(window.innerWidth - 270, r.right - 260)) + "px";
          diaryPanel.style.top = Math.max(8, r.top - 12 - 320) + "px";
          diaryPanel.style.display = "block";
        });
      }
      // 点别处收起
      doc.addEventListener("pointerdown", (e) => {
        if (diaryPanel.style.display !== "block") return;
        if (diaryPanel.contains(e.target) || (petDiaryBtn && petDiaryBtn.contains(e.target))) return;
        diaryPanel.style.display = "none";
      }, true);

      // ---- 给它起名 ----
      // 起过名之后日记标题变成「小南的日记」。没起名保持「它的日记」。
      const petNameBtn = q(".oss-pet-name");
      const nameBox = doc.createElement("div");
      nameBox.className = "oss-pet-namer";
      nameBox.style.cssText = [
        "display:none", "position:fixed", "z-index:2147480110",
        "align-items:center", "gap:6px", "padding:4px 8px", "border-radius:8px",
        "background:color-mix(in srgb, var(--dsw-alias-bg-layer-3, #fff) 94%, transparent)",
        "border:1px solid #d9a93c99",
        "backdrop-filter:blur(12px)", "-webkit-backdrop-filter:blur(12px)",
        "box-shadow:0 2px 12px #00000033",
        "font:inherit", "font-size:11px",
      ].join(";");
      nameBox.innerHTML = [
        '<input class="oss-pet-name-input" type="text" maxlength="12" placeholder="给它起个名字"',
        ' style="width:96px;padding:2px 0;border:0;background:transparent;color:inherit;',
        'font:inherit;outline:none" />',
        '<button type="button" class="oss-pet-name-ok" style="border:0;background:transparent;',
        'color:#c9922a;font:inherit;font-weight:600;cursor:pointer;padding:2px 3px">确定</button>',
        '<button type="button" class="oss-pet-name-cancel" style="border:0;background:transparent;',
        'color:#888;font:inherit;cursor:pointer;padding:2px 3px">✕</button>',
      ].join("");
      (doc.body || doc.documentElement).appendChild(nameBox);
      const nameInput = nameBox.querySelector(".oss-pet-name-input");
      const hideNameBox = () => { nameBox.style.display = "none"; };
      if (petNameBtn) {
        petNameBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (nameBox.style.display === "inline-flex") { hideNameBox(); return; }
          nameBox.style.display = "inline-flex";
          const w = nameBox.offsetWidth || 180;
          const r = petNameBtn.getBoundingClientRect();
          nameBox.style.left = Math.max(8, r.right - w) + "px";
          nameBox.style.top = (r.top - 44) + "px";
          nameInput.value = readPetName();
          win.setTimeout(() => { try { nameInput.focus(); nameInput.select(); } catch (err) { /* 忽略 */ } }, 0);
        });
      }
      nameBox.querySelector(".oss-pet-name-cancel").addEventListener("click", hideNameBox);
      nameBox.querySelector(".oss-pet-name-ok").addEventListener("click", () => {
        writePetName(String(nameInput.value || "").trim().slice(0, 12));
        hideNameBox();
        if (diaryPanel.style.display === "block") renderDiary();
      });
      nameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { nameBox.querySelector(".oss-pet-name-ok").click(); }
        if (e.key === "Escape") { hideNameBox(); }
        e.stopPropagation();
      });

      // ---- 壁纸模式下点鱼 / 点地面 ----
      // 点在身上 → 播随机「点击回应」；点在别处 → 走过去。
      // 只在沉浸态（壁纸与交互）生效：其他模式玩家在调参，不该被误触。
      const onSkyClick = (e) => {
        if (!immersive) return;
        // 【游戏打开时，整个世界点击都让给游戏】
        // 这条不是「多排除几个元素」，是整段短路：游戏开着的时候，
        // 玩家点棋盘、点目录、点什么都不该让鱼跑过去 —— 他在下棋，不在遛鱼。
        // 之所以要短路而不仅仅靠下面的 closest 判断，是因为这里的逻辑太厚，
        // 漏掉任何一种新节点都会复发「点棋盘鱼乱跑」。
        if (win.__ossGameOpen === true) return;
        // 【方块大陆开着时，点地面是「铺砖」，不是「让鱼走过去」】
        // 这一条是必须的：不然在方块世界里每点一下地板，鱼就会往那边跑，
        // 同时砖也放下去了 —— 玩家只是想铺地，结果鱼满场乱窜。
        // 点鱼本身（下面那段命中判定）仍然保留，因为和建筑不冲突。
        let building = false;
        try { building = readSettings().voxelVisible === true; } catch (error) { building = false; }
        // 点在面板 / 按钮 / 游戏窗上就不算（它们自己有处理）
        if (e.target && e.target.closest
          && e.target.closest("button, input, .oss-dream, .oss-panel, .oss-subpanel, .oss-game, .oss-gamemenu")) return;
        let pt = null;
        try {
          if (typeof win.__ossPetScreen === "function") pt = win.__ossPetScreen(1.0);
        } catch (error) { /* 引擎没起来 */ }
        if (!pt) return;
        // 鱼在屏幕上大约 2.5 米高、宽高比 0.86 —— 用一个保守的矩形判命中。
        let scale = 0.2;
        try {
          const pos = win.__ossPetPos ? win.__ossPetPos() : null;
          if (pos && Number.isFinite(pos.z)) scale = Math.max(0.08, Math.min(0.45, 2.4 / Math.max(1, pos.z)));
        } catch (error) { /* 用默认 */ }
        const h = (window.innerHeight || 800) * scale;
        const w = h * 0.86 * 0.6;      // 身子大概占屏幕上的这个宽度
        const dx = Math.abs(e.clientX - pt.x);
        const dy = Math.abs(e.clientY - (pt.y + h * 0.15));
        if (dx < w && dy < h * 0.6) {
          try { petScheduler.react(); } catch (error) { /* 调度器没起来 */ }
          return;
        }
        // 【方块大陆开着：没点中鱼，就到此为止】
        // 剩下的分支是「点地面 → 鱼走过去」，那是看风景模式的玩法。
        // 建造模式下点地面归建造逻辑管（铺砖），鱼不该被点一下就跑。
        // 注意这里在捕获阶段 return 掉，建造那边是冒泡阶段 ——
        // 它的 pointerdown 仍然会收到事件，所以砖照铺。
        if (building) return;
        // 点别处：让它走到鼠标落点正下方的地面上。
        // 精确做法是反投影射线求地面交点（引擎里的 __ossScreenToGround），
        // 拿到的是世界坐标，再换算成鱼用的「横向偏移 + 离相机米数」。
        try {
          if (typeof win.__ossScreenToGround !== "function") return;
          const g = win.__ossScreenToGround(e.clientX, e.clientY);
          if (!g || !Number.isFinite(g.x) || !Number.isFinite(g.z)) return;
          // 世界 z → 对外「离相机的米数」。
          // **必须问引擎要**：主世界 dist = 17 - worldZ（相机在 z=17），
          // 方块世界 dist = 48 - worldZ（相机在 z=52，底板 ±48），两套方向完全不同。
          // 以前这里写死 17 - g.z，所以方块模式下点地面时鱼会往反方向走/被钳在半路。
          let dist = NaN;
          try {
            if (typeof win.__ossPetDistFromWorldZ === "function") {
              dist = win.__ossPetDistFromWorldZ(g.z);
            }
          } catch (error) { /* 用下面的兜底 */ }
          if (!Number.isFinite(dist)) dist = 17 - g.z;
          // 纵深范围：**只问引擎要**，不在客户端重算。
          // 引擎的 __ossPetDistRange() 会按当前模式给 {min,max}：
          //   主世界 2.8~55；方块大陆 1.5~94.5（整块 96 米底板）。
          // 以前这里自己写 4.8~40、后来又写了 0.5~63，都是猜的，
          // 所以「只能走一半」一直修不干净 —— 现在只有一个来源。
          let zMin = 4.8;
          let zMax = 40;
          try {
            if (typeof win.__ossPetDistRange === "function") {
              const r = win.__ossPetDistRange();
              if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) {
                zMin = r.min;
                zMax = r.max;
              }
            }
          } catch (error) { /* 用默认 */ }
          const z = Math.max(zMin, Math.min(zMax, dist));
          let halfW = 3;
          try {
            if (typeof win.__ossPetHalfWidth === "function") halfW = win.__ossPetHalfWidth(z);
          } catch (error) { /* 用默认 */ }
          const tx = Math.max(-halfW, Math.min(halfW, g.x));
          // 走多远决定走多久：6 米以内 1.2 秒，越远越久，上限 3 秒
          let cur = { x: 0, z: 8.5 };
          try {
            const pos = win.__ossPetPos ? win.__ossPetPos() : null;
            if (pos) cur = { x: pos.x || 0, z: Number.isFinite(pos.z) ? pos.z : 8.5 };
          } catch (error) { /* 用默认 */ }
          const travel = Math.hypot(tx - cur.x, z - cur.z);
          const dur = Math.max(0.9, Math.min(3.0, travel / 4));
          petEntity.moveTo(tx, z, dur);
          petScheduler.reactWalk();
        } catch (error) { /* 引擎没起来 */ }
      };
      doc.addEventListener("pointerdown", onSkyClick, true);

      // ---- 壁纸模式下的方向键 ----
      // ↑ 往画面里走（远离镜头），↓ 走近，← → 横向。
      // 只管鱼，不碰天气。和其他模式的按键不冲突：只在沉浸态响应。
      const onArrowKey = (e) => {
        if (!immersive) return;
        // 【游戏开着就把箭头键让出去】
        // 大多数 2D 游戏用方向键操作角色。之前这里只判断 immersive，
        // 于是游戏打开后按箭头，动的还是大肥鱼 —— 游戏根本收不到键盘。
        // 不 preventDefault、不 return 之外的任何处理，让事件照常到达游戏。
        if (win.__ossGameOpen === true) return;
        const t = e.target;
        // 焦点在输入框里就不拦 —— 那是用户真在打字
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
        const k = e.key;
        if (k !== "ArrowUp" && k !== "ArrowDown" && k !== "ArrowLeft" && k !== "ArrowRight") return;
        e.preventDefault();
        let x = 0, z = 8.5;
        try {
          const pos = win.__ossPetPos ? win.__ossPetPos() : null;
          if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.z)) { x = pos.x; z = pos.z; }
        } catch (error) { /* 用默认 */ }
        const STEP_X = 1.4, STEP_Z = 1.6;
        if (k === "ArrowUp") z += STEP_Z;        // 远离镜头 = 往画面里
        if (k === "ArrowDown") z -= STEP_Z;      // 走近
        // 【左右要反着加，别按直觉写】
        // 推导（ocean-engine.js 的 mat4.lookAt）：
        //   右向量 s = up × fwd，相机朝 -z 时 fz < 0 → s.x = fz < 0。
        //   屏幕横向 NDC_x ∝ dot(P - eye, s)，所以【世界 x 增大 = 屏幕向左】。
        // 行为证据：按左箭头时 x 减小 → 屏幕向【右】走，用户报的就是这个。
        // 所以「屏幕上向左」= 世界 x 增大 = x += STEP_X。
        if (k === "ArrowLeft") x += STEP_X;
        if (k === "ArrowRight") x -= STEP_X;
        let halfW = 3;
        try {
          if (typeof win.__ossPetHalfWidth === "function") halfW = win.__ossPetHalfWidth(z);
        } catch (error) { /* 用默认 */ }
        x = Math.max(-halfW, Math.min(halfW, x));
        // 纵深钳制：同样只问引擎要范围（和点击寻路完全一致）。
        let zMin = 4.8;
        let zMax = 40;
        try {
          if (typeof win.__ossPetDistRange === "function") {
            const r = win.__ossPetDistRange();
            if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) {
              zMin = r.min;
              zMax = r.max;
            }
          }
        } catch (error) { /* 用默认 */ }
        z = Math.max(zMin, Math.min(zMax, z));
        try {
          petEntity.moveTo(x, z, 0.5);
          // 朝向也要跟着走：只横向移动时才转身，上下移动不转身（否则原地掉头很怪）。
          // face(dir) 的约定：dir < 0 → 面朝右；dir > 0 → 面朝左。
          // 世界 x 增大 = 屏幕向左（见上面左右键那段推导），所以 x 增大传 +1。
          if (k === "ArrowLeft") petEntity.face(1);
          else if (k === "ArrowRight") petEntity.face(-1);
          petScheduler.reactWalk();
        } catch (error) { /* 引擎没起来 */ }
      };
      doc.addEventListener("keydown", onArrowKey);

      // ---- 梦境面板 ----
      // 鱼睡着时浮在它头顶的一小块控制面板。纯透明 + 一圈柔光边框。
      // 它操控的是真实的天气参数（走 commitLive，和主面板同一条通道），
      // 所以「在梦里控住天气」不是特效，是真的生效。
      //
      // 定位：鱼睡在固定的窝里，所以屏幕坐标只需要在显示时取一次。
      // 不做逐帧跟随 —— 它睡着不动，跟着动只会让数字抖。
      const dream = ((onDreamDone) => {
        const wrap = doc.createElement("div");
        wrap.className = "oss-dream";
        wrap.setAttribute("data-plugin", PLUGIN);
        wrap.innerHTML = [
          '<div class="oss-dream-title">梦中操控</div>',
          '<label class="oss-dream-row"><span>花</span>',
          '<input type="range" min="0" max="100" step="1" data-k="flower" /></label>',
          '<label class="oss-dream-row"><span>草</span>',
          '<input type="range" min="0" max="100" step="1" data-k="grass" /></label>',
          '<label class="oss-dream-row"><span>天体</span>',
          '<input type="range" min="0" max="100" step="1" data-k="sun" /></label>',
          '<label class="oss-dream-row"><span>海浪</span>',
          '<input type="range" min="0" max="100" step="1" data-k="sea" /></label>',
          '<label class="oss-dream-row"><span>湿度</span>',
          '<input type="range" min="0" max="100" step="1" data-k="humid" /></label>',
          '<div class="oss-dream-hand" aria-hidden="true"></div>',
        ].join("");
        const inputs = {};
        for (const el of wrap.querySelectorAll("input[data-k]")) inputs[el.dataset.k] = el;
        const hand = wrap.querySelector(".oss-dream-hand");

        // 梦境面板只是「镜子」：面板上这几根滑杆都不能被玩家拖。
        // 真正在动的是那个手指（纯动画），实际效果由它去操纵主面板的滑杆实现。
        for (const el of Object.values(inputs)) {
          el.addEventListener("mousedown", (e) => e.preventDefault());
          el.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
        }

        const MAX = { flower: 100, grass: 100, sun: 100, sea: 100, humid: 100 };

        // 梦境开始前的原始值。收起面板时原样写回。
        let before = null;
        let handTimer = 0;
        let stopWalk = false;

        const readAll = () => {
          const s = readSettings();
          return {
            flower: s.flowerDensity,
            grass: s.groundDensity,
            sun: s.time,
            sea: s.sea,
            humid: s.humidPos,
          };
        };
        const fillInputs = (v) => {
          for (const k of Object.keys(inputs)) {
            if (inputs[k] && v[k] !== undefined) inputs[k].value = String(v[k]);
          }
        };

        // ---- 把值真正推给系统 ----
        // 同时改主面板那根滑杆的显示值（用户看得见联动），再走它原本的通道。
        // 节流 200ms：手指是每帧动的，但推设置不需要每帧 ——
        // 每帧推一次会连带 paint() 里重推整个场景，那就是「一卡一卡」的来源。
        let pending = null;
        let flushTimer = 0;
        const flush = () => {
          flushTimer = 0;
          const p = pending;
          pending = null;
          if (!p) return;
          if (p.flower !== undefined) {
            if (flowerDensityRange) flowerDensityRange.value = String(p.flower);
            commit({ flowerDensity: p.flower });
            pushGround();
          }
          if (p.grass !== undefined) {
            if (groundDensityRange) groundDensityRange.value = String(p.grass);
            commit({ groundDensity: p.grass });
            pushGround();
          }
          if (p.sun !== undefined) {
            if (timeRange) timeRange.value = String(p.sun);
            commit({ time: p.sun, autoCycle: false });
          }
          if (p.sea !== undefined) {
            if (seaRange) seaRange.value = String(p.sea);
            commit({ sea: p.sea });
          }
          if (p.humid !== undefined) {
            if (humidRange) humidRange.value = String(p.humid);
            commit({ humidPos: p.humid });
          }
        };
        const queuePush = (k, v) => {
          pending = pending || {};
          pending[k] = v;
          if (!flushTimer) flushTimer = setTimeout(flush, 200);
        };

        host.append(wrap);

        const place = () => {
          let pt = null;
          try {
            if (typeof win.__ossPetScreen === "function") pt = win.__ossPetScreen(1.6);
          } catch (error) { /* 引擎没起来 */ }
          if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
            wrap.style.left = Math.round(pt.x) + "px";
            wrap.style.top = Math.round(pt.y) + "px";
          } else {
            wrap.style.left = "18%";
            wrap.style.top = "62%";
          }
        };
        let followTimer = 0;
        const startFollow = () => {
          stopFollow();
          place();
          followTimer = setInterval(place, 120);
        };
        const stopFollow = () => {
          if (followTimer) clearInterval(followTimer);
          followTimer = 0;
        };

        // ---- 滑杆在面板上的位置：显示时量一次，之后只读缓存 ----
        let trackBoxes = {};
        const measureTracks = () => {
          const wrapBox = wrap.getBoundingClientRect();
          trackBoxes = {};
          for (const [k, el] of Object.entries(inputs)) {
            const b = el.getBoundingClientRect();
            trackBoxes[k] = { x: b.left - wrapBox.left, y: b.top - wrapBox.top, w: b.width, h: b.height };
          }
        };
        const moveHandTo = (k, ratio) => {
          const tb = trackBoxes[k];
          if (!tb || !hand) return;
          const pad = 6;
          const x = tb.x + pad + (tb.w - pad * 2) * ratio;
          const y = tb.y + tb.h / 2;
          hand.style.transform = "translate(" + x + "px," + y + "px)";
          hand.classList.add("is-visible");
        };

        // ---- 一根滑杆的滑动动画 ----
        // 每帧：手指位置 + 梦境滑杆显示值（纯 DOM 属性，不触发 input 事件）。
        // 真正推设置走 queuePush，200ms 一次。
        const glide = (k, target) => new Promise((resolve) => {
          const el = inputs[k];
          if (!el) { resolve(); return; }
          const from = Number(el.value);
          const max = MAX[k] || 100;
          // 天体走得最慢：太阳一跳一大截，眼睛跟不上。
          const dur = k === "sun" ? (5000 + Math.random() * 2000)
                                  : (2600 + Math.random() * 1000);
          const t0 = performance.now();
          const tick = (now) => {
            if (stopWalk || !wrap.classList.contains("is-on")) { resolve(); return; }
            const u = Math.min(1, (now - t0) / dur);
            const e = 0.5 - 0.5 * Math.cos(Math.PI * u);   // easeInOutSine
            const v = from + (target - from) * e;
            el.value = String(v);                            // 只改显示，不派发事件
            moveHandTo(k, Math.max(0, Math.min(1, v / max)));
            queuePush(k, Math.round(v));
            if (u < 1) requestAnimationFrame(tick);
            else resolve();
          };
          requestAnimationFrame(tick);
        });

        // ---- 一次梦境：五根滑杆挨个玩一遍，每根推出去再拉回来 ----
        const dreamWalk = async () => {
          stopWalk = false;
          const order = Object.keys(inputs);
          for (let i = order.length - 1; i > 0; i -= 1) {
            const j = (Math.random() * (i + 1)) | 0;
            [order[i], order[j]] = [order[j], order[i]];
          }
          const pick = (k) => {
            if (k === "flower" || k === "grass") return Math.round(20 + Math.random() * 70);
            if (k === "sun") return Math.round(20 + Math.random() * 60);
            return Math.round(15 + Math.random() * 70);      // sea / humid
          };
          // 梦里把每根滑杆推到过什么值 —— 日记要写这个。
          // 注意：推出去之后会拉回 home，所以「最终值」没变化；
          // 有意义的是「它梦里想调成什么」，记录的就是那个峰值。
          const dreamPeaks = {};
          for (const k of order) {
            if (stopWalk || !wrap.classList.contains("is-on")) return;
            const home = Number(inputs[k].value);
            moveHandTo(k, home / (MAX[k] || 100));
            await new Promise((r) => setTimeout(r, 260));
            const peak = pick(k);
            dreamPeaks[k] = { home, peak };
            await glide(k, peak);
            await new Promise((r) => setTimeout(r, 220));
            await glide(k, home);
            await new Promise((r) => setTimeout(r, 220));
          }
          if (typeof onDreamDone === "function") onDreamDone(dreamPeaks);
          if (wrap.classList.contains("is-on")) toggleDream(false);
        };

        // 面板显示 / 收起。dreamWalk 玩完之后要自己调它收面板。
        const toggleDream = (show) => {
          if (show) {
            before = readAll();
            fillInputs(before);
            startFollow();
            wrap.classList.add("is-on");
            clearTimeout(handTimer);
            requestAnimationFrame(() => {
              measureTracks();
              handTimer = setTimeout(() => { dreamWalk(); }, 1200);
            });
          } else {
            stopWalk = true;
            stopFollow();
            wrap.classList.remove("is-on");
            clearTimeout(handTimer);
            if (hand) hand.classList.remove("is-visible");
            // ---- 还原 ----
            // 收起面板就把五个值写回梦境开始前的快照。
            // 手指只是动画，用户设置不能被梦改坏。
            if (before) {
              commit({
                flowerDensity: before.flower,
                groundDensity: before.grass,
                time: before.sun,
                sea: before.sea,
                humidPos: before.humid,
              });
              pushGround();
              fillInputs(before);
              before = null;
            }
          }
        };

        return {
          toggle: toggleDream,
          dispose() {
            stopWalk = true;
            clearTimeout(handTimer);
            if (flushTimer) clearTimeout(flushTimer);
            stopFollow();
            wrap.remove();
          },
        };
      })((peaks) => { addDiaryEntry(peaks); });
      dreamToggle = dream.toggle;      // 接上调度器的 onDream

      win.__openSeaShelter = {
        get settings() { return readSettings(); },
        set: (patch) => commit(patch),
        // 恢复 = 回到用户保存过的默认（没保存过才是出厂值）
        reset: () => commit(readUserDefaults()),
        saveDefault: () => saveUserDefaults(),
        open: () => setOpen(true),
        close: () => setOpen(false),
        // 驱动层只读快照（唯一通道，不给写口）：控制台调试用
        drive: () => driveRead(),
      };

      ctx.effect(() => () => {
        listeners.clear();
        clearSliderFrame();
        // 驱动层成对清理：挂什么清什么
        stopDrive();
        stopOcean();
        win.removeEventListener("message", onOceanMessage);
        doc.removeEventListener("pointerdown", onPointer, true);
        doc.removeEventListener("pointerdown", onSkyClick, true);
        doc.removeEventListener("keydown", onKey);
        doc.removeEventListener("keydown", onArrowKey);
        win.removeEventListener("pagehide", onPageHide);
        if (typeof offTheme === "function") offTheme();
        engine.dispose();
        // 云主体自己管着自己的 rAF 和 resize 监听，必须单独收 ——
        // 它的 canvas 也在 pane 里，pane.remove() 之后 rAF 还在跑就白烧 CPU。
        try { petEntity.dispose(); } catch (error) { /* 同上 */ }
        try { petScheduler.dispose(); } catch (error) { /* 同上 */ }
        try { dream.dispose(); } catch (error) { /* 同上 */ }
        // 灵智：断开会话订阅、收气泡
        for (const off of mindCleanup.splice(0)) { try { off(); } catch (error) { /* 已断 */ } }
        if (mindTimer) { win.clearTimeout(mindTimer); mindTimer = 0; }
        if (mindSub) { try { mindSub(); } catch (error) { /* 已断 */ } mindSub = null; }
        bubbleHide();
        if (bubbleFollow) { win.clearInterval(bubbleFollow); bubbleFollow = 0; }
        bubble.remove();
        try { if (voiceAudio) { voiceAudio.pause(); voiceAudio = null; } } catch (error) { /* 已停 */ }
        if (gameTintTimer) { win.clearInterval(gameTintTimer); gameTintTimer = 0; }
        try { gameWin.remove(); gameMenu.remove(); } catch (error) { /* 已移除 */ }
        closeProfilePanel();
        if (costEl && costEl.parentNode) { costEl.parentNode.removeChild(costEl); costEl = null; }
        clearGlass();
        fab.remove();
        panel.remove();
        uiStyle.remove();
        pane.remove();
        try { delete win.__openSeaShelter; } catch (error) { win.__openSeaShelter = undefined; }
      }, "dsh-weather-sandbox: window, panel and glass");
      return () => {
        stopDrive();
        try { petEntity.dispose(); } catch (error) { /* 同上 */ }
        try { petScheduler.dispose(); } catch (error) { /* 同上 */ }
        try { dream.dispose(); } catch (error) { /* 同上 */ }
        for (const off of mindCleanup.splice(0)) { try { off(); } catch (error) { /* 已断 */ } }
        if (mindTimer) { win.clearTimeout(mindTimer); mindTimer = 0; }
        if (mindSub) { try { mindSub(); } catch (error) { /* 已断 */ } mindSub = null; }
        bubbleHide();
        if (bubbleFollow) { win.clearInterval(bubbleFollow); bubbleFollow = 0; }
        if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
        try { if (voiceAudio) { voiceAudio.pause(); voiceAudio = null; } } catch (error) { /* 已停 */ }
        if (gameTintTimer) { win.clearInterval(gameTintTimer); gameTintTimer = 0; }
        if (gameWin.parentNode) gameWin.parentNode.removeChild(gameWin);
        if (gameMenu.parentNode) gameMenu.parentNode.removeChild(gameMenu);
        closeProfilePanel();
        if (costEl && costEl.parentNode) { costEl.parentNode.removeChild(costEl); costEl = null; }
        // 【dispose 也要清所有派生节点】
        // 原来只移 fab / panel / pane 三个。
        // 但 -ai（按钮条）、-help（说明书）、-hotbar、-voxel-hud 都是
        // "P-xxx" 形式的派生 id，不属于这三个变量，
        // 插件卸载后它们会留在页面上变成幽灵按钮。
        for (const node of [fab, panel, pane]) if (node.parentNode) node.parentNode.removeChild(node);
        for (const stale of doc.querySelectorAll('[id^="' + IDS.pane + '"]')) stale.remove();
        if (uiStyle.parentNode) uiStyle.parentNode.removeChild(uiStyle);
        clearGlass();
      };
    }

    exports.name = PLUGIN;
    exports.inject = ["theme", "sessions", "uiWorkspace"];
    exports.apply = apply;
    return module.exports;
  },
});
