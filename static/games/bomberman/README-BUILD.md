# 炸弹人 · 源码与构建

> **这个目录是自包含的。** 别人下载插件后，能玩，也能改。

## 目录说明

```
bomberman/
├── src/                  ← TypeScript 源码（55 个文件，169 KB）
│   ├── game/
│   │   ├── sprites/player/Player.ts      玩家控制、格子跳转
│   │   ├── managers/MapManager.ts        地图、可走格子表、边判定
│   │   ├── scenes/Game.ts                场景装配
│   │   └── bridge.ts                     状态桥
│   └── main.ts           Phaser 配置
│
├── assets/               ← 构建产物（浏览器实际加载的就是这里）
│   ├── index-<hash>.js   ★ 游戏逻辑
│   └── phaser-<hash>.js  引擎
│
├── game/                 地图、精灵
├── ai/                   AI 技能（engine / skills / bots）
│
├── package.json          构建配置
├── tsconfig.json         TypeScript 配置
└── vite/                 Vite 构建配置
```

---

## 怎么改

### 第一次准备（只需一次）

```powershell
cd "C:\Users\<你>\.dsh\profiles\desktop\local-packages\dsh-weather-sandbox\static\games\bomberman"

# 装依赖（会下载 Phaser、TypeScript、Vite 等，约 200 MB）
npm install
```

### 改完代码后

```powershell
# 1. 类型检查（必须 0 错误）
npx tsc --noEmit

# 2. 构建
$env:TEMP=".tmp"; $env:TMP=".tmp"        # Windows 沙箱里 esbuild 需要
npx vite build --config vite/config.prod.js

# 3. 会生成 dist/assets/index-<新hash>.js
```

### 部署（关键，少一步都不行）

```powershell
# 1. 把 dist/assets/index-<新hash>.js 复制到本目录的 assets/
# 2. 改路径前缀：把 /game/ 和 assets/ 改成 /dsh-weather-sandbox/games/bomberman/
# 3. 改 client/index.js 里的入口名
```

**第 2 步的做法**（在插件根目录跑）：

```powershell
$src = "static\games\bomberman\dist\assets\index-<新hash>.js"
$dst = "static\games\bomberman\assets\index-<新hash>.js"
$PREFIX = "/dsh-weather-sandbox/games/bomberman"

$t = [System.IO.File]::ReadAllText($src, [System.Text.Encoding]::UTF8)
$rx = New-Object System.Text.RegularExpressions.Regex("(['`"``])/?(game|assets)/")
$t2 = $rx.Replace($t, '$1' + $PREFIX + '/$2/')
[System.IO.File]::WriteAllText($dst, $t2, (New-Object System.Text.UTF8Encoding($false)))

# 验证：残留必须是 0
$rx.Matches($t2).Count
```

**第 3 步**：在 `client\index.js` 搜索 `assets/index-`，把文件名换成新的。

### 刷新

**改完 `client\index.js` 要刷新页面；只改 `assets/` 也要刷。**

---

## 关键数据（改代码前必看）

| 数据 | 值 | 说明 |
|---|---|---|
| 格距 | **80 px** | 一格 80 像素 |
| 格心起点 | **(60, 120)** | 第 0 列 0 行的格心 |
| 网格 | **18 × 6** | 不能从像素宽反推（会得 19×8，错） |
| 走一格耗时 | **533 ms** | 150px/s ÷ 80px |
| 炸弹引信 | **3 秒** | 放完必须跑 2 格 |

### 最坑的一条：砖在两格中间

```
格心:  300 ---- 380 ---- 460
砖:           340     420
              ↑ 差半格（40px）
```

**52 块砖里，38 块偏 40 像素。**

**所以判断能不能走，必须按「边」算，不能按「格」算：**

```
_blockedX[r][c] = (c,r) 与 (c+1,r) 之间有砖
canStep(c1,r1, c2,r2) = 目标格能站 && 那一步没被砖挡
```

---

## 别踩的坑

| 坑 | 后果 |
|---|---|
| 用 `widthInPixels / 80` 算格数 | 得 19×8，整张表错位 → **穿墙** |
| 按「最近的格」标砖 | 砖在 3.5，round 成 4 → 误判 → **说能走实际不能** |
| `body.reset(x,y)` 传格心坐标 | 收的是精灵左上角，**永远偏半个体宽** |
| `tick` < 533ms | 每拍走半格，格子坐标不变 → **看起来完全不动** |
| 用 PowerShell 写源码 | 中文字面量变乱码，**不可逆** |

---

## 一句话

**改 `src/` → 构建 → 部署到 `assets/` → 改 `client/index.js` 的入口名 → 刷新。**
