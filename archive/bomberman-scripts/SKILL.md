---
name: bomber-ai
description: 沙盒炸弹人——AI 不看画面玩原版 Phaser 炸弹人。当用户提到「玩炸弹人」「游戏 bot」「让 AI 玩游戏」「炸弹人策略」「runBot」，或你要读写这个目录下的策略脚本时读这一份。
---

# 炸弹人 · 技能封装

**这个目录的东西是资产，不是一次性代码。** 每次玩都会往这里加东西，下次直接复用。

---

## 三十秒上手

```js
// 1. 进关（游戏没开也能自己开）
sandbox_game({ act: "start" })

// 2. 跑现有最强的策略
sandbox_game({ act: "runBot", name: "bot-v5.js", tick: 120 })

// 3. 等 30 秒，看它干了什么
sandbox_game({ act: "botLog" })

// 4. 看分数
sandbox_game({ act: "state" })
```

**就这么四步。** 下面是想改策略时才需要看的。

---

## 先读这三份，别重复踩坑

| 文件 | 什么时候读 |
|---|---|
| **`AI-PLAYING-GUIDE.md`** | **先读这个。** 总设计稿：双层视图、四步流程、五条通道、知识分层 |
| **`BOMBERMAN-PHYSICS.md`** | 角色卡墙、走不动、对齐不上时读。**两套坐标系**是关键 |
| **`BOMBERMAN-MAPPING.md`** | 状态不够用、缺信息时读。已有 6 个映射补丁 |

**读完这三份，你大概能省掉我踩过的十几个坑。**

---

## 策略怎么写

放 `scripts/<名字>.js`，必须定义：

```js
window.__bomberDecide = function (st) {
  return { dir: "right" };        // 一直往右走
  // return { dir: "down", bomb: true };   // 往下走并放雷
  // return null;                          // 停
};
```

**动作格式（只有这几种）：**

| 返回 | 效果 |
|---|---|
| `{ dir: "up"\|"down"\|"left"\|"right" }` | 一直往那个方向走 |
| `{ dir: "xxx", bomb: true }` | 走并放炸弹 |
| `null` | 停下（速度归零） |

**`dir` 的别名：** `direction` / `move` 也认。但**别写 `{act:'do', move:'right'}`** —— 那个 `move` 会被当成 dir，能跑；`{act:'do'}` 单独写就全是 `-`。

**返回值不认时，日志会显示 `不认:{...}`**，把原始返回值打出来。

---

## `st` 是什么

`runBot` 每 `tick` 毫秒调一次 `__bomberDecide`，传入解析好的状态：

```js
{
  col, row,                    // 我的格子坐标（18 列 x 6 行）
  px, py,                      // 像素坐标
  facing, speed,               // '静止' / '上' / '下' / '左' / '右'
  stage, lives, time,          // 关卡、命、剩余秒数
  stageScore, totalScore,      // 本关分、总分
  powers: [],                  // ['穿墙', '免火', ...]
  enemies: [{ kind, col, row, dir, moving }],
  bombs: [],
  door: { col, row, revealed },   // revealed=false 表示还在砖下面
  powerUp: { col, row },
  grid: [".....", "..#.."],    // 9x9 字符图，中心 [4][4] 是我
}
```

**`grid` 的字符含义（写死，别猜）：**

| 字符 | 含义 | 能走？ |
|---|---|---|
| `*` | 我 | — |
| `.` | 空地 | ✅ |
| `+` | 道具 | ✅ |
| `#` | 砖墙 | ❌ 能炸开 |
| `█` | 硬墙 | ❌ 炸不开 |
| `D` | 门 | ⚠️ 未露出时是砖，不可走 |
| `b` / `o` | 敌人（ballom / onil） | ❌ 会死 |
| `X` | 炸弹 | ❌ 默认不可走 |
| ` ` | **越界** | ❌ **别当成空地** |

---

## 现有的策略脚本

| 脚本 | 状态 | 说明 |
|---|---|---|
| **`bot-v5.js`** | **★ 当前最强** | 13 KB，注释里带着全部踩坑记录。**从这开始改** |
| `bot-live.js` | 可用 | 轻量版，按 dir 走 + 贴墙放雷 |
| `bot-v2.js` / `bot-v3.js` | 参考 | 中间版本，有寻路实现 |
| `_skill-walk.js` | **诊断用** | 只往右走。验「策略能不能驱动角色」时用 |
| `_min-move.js` | **诊断用** | 最小移动验证 |
| `_diag-why.js` | **诊断用** | 四邻诊断，看哪边被挡 |
| `v6-hunt.js` / `v7-loop.js` | 实验 | 追杀 / 循环，未验证 |
| `p3~p11`, `v6~v16`, `a1/b1/c1~c3` | **占位** | 已清空，别读 |

**改策略的顺序：从 `bot-v5.js` 复制一份改名，别直接改原文件。**

---

## 判断通道：怎么知道它打得好不好

**问题：** `runBot` 一跑几十秒，你在外面只能看到首尾。

**解法：** `harness/sampler.js` —— 页面内逐帧采样器。

```js
// 在策略脚本开头加载
window.__bmSampler.begin(...)
// 跑完取摘要
window.__bmSampler.summary()
```

**它每拍记一行，跑完能算出「这一局到底发生了什么」** —— 放了几颗雷、炸了几块砖、击杀了几个敌人。

**没有采样，就只能看总分，看不出哪里坏了。**

---

## 五条硬规矩（来自 AI-PLAYING-GUIDE）

1. **先读源码，别猜机制。** 原版源码在 `E:\DeepSeek 工作区\游戏\Bomberman-JS-master\`
2. **一次只改一个假设。** 改五个地方崩了，不知道哪坏的
3. **格子没变 ≠ 角色没动。** 可能卡在两格中间（见 PHYSICS 文档）
4. **反馈要能验真。** 说「走了」就得有位置变化，「炸了」就得有分数
5. **别用 PowerShell 写源码文件** —— 引号会被吃掉，用 write 工具

---

## 卡住了先看这里

| 症状 | 先查 |
|---|---|
| 角色一步不动 | 日志是 `-` 还是 `不认:{...}`？→ 动作格式 |
| 角色抽搐 / 卡墙 | 读 `BOMBERMAN-PHYSICS.md`，两套坐标系 |
| 放炸弹没反应 | `applyAction` 里 `pl.putBomb()` 没验证过，要单独验 |
| 地图全是空的 | 坐标换算：`Math.round((px-60)/80)`，别用 floor |
| 敌人不显示 | 敌人角色符是 `b`/`o`，看 grid 里有没有 |
| `runBot` 报没有 `__bomberDecide` | 策略文件没挂到 window |

---

## 绝对不要做的事

- **别用 iframe 装游戏** —— `dsh-app://` 协议下 iframe 永远是 `about:blank`
- **别重写游戏** —— 原版 4614 行打磨过，砍功能就是倒退
- **别在循环里模拟按键** —— 直接设 `body.velocity`，那才是「按住方向键」
- **别指望 AI 实时操作** —— 工具往返 2~5 秒，游戏 60fps，差 30 倍。架构必须是「AI 写策略、页面跑循环」

---

## 文件全貌

```
static/games/
├── SKILL.md                    ← 你正在读的
├── AI-PLAYING-GUIDE.md         总设计稿（必读）
├── BOMBERMAN-PHYSICS.md        物理：两套坐标系（卡墙时读）
├── BOMBERMAN-MAPPING.md        映射：状态够不够（缺信息时读）
├── HANDOVER.md                 工程交接：12 个坑 + 部署清单
├── harness/sampler.js          页面内采样器（判断通道）
├── bomberman/                  原版 Phaser 项目（1.5 MB，别动）
└── scripts/                    策略脚本（可以随便加）
```

---

## 一句话

**先 `start`，再 `runBot bot-v5.js`，然后 `botLog` 看它干了什么。**

**要改策略，复制 `bot-v5.js`，别动原文件。**
