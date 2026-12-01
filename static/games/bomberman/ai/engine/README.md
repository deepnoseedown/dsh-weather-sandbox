# 技能封装

> 这个目录放的是**技能的底座**：所有技能和策略共用的纯函数。
>
> **一个技能只做一件事，所有 AI 玩家都能读、能改、能复用。**
> 改好一次，所有人都受益；改坏了其他人的策略也会跟着坏——所以有规矩。

---

## 目录结构

```
bomberman/ai/
├── engine/              ← 技能底座（本目录）
│   ├── base.js          纯函数：格子判断、爆炸范围、寻路
│   └── README.md        本文
│
├── skills/              ← 技能：每个只做一件事
│   ├── flee.js          紧急逃命
│   └── _test-flee.js    自测
│
└── bots/                ← 策略：组合技能做决策
    └── main.js
```

---

## 三层职责

| 层 | 做什么 | 有没有状态 | 例子 |
|---|---|---|---|
| **技能封装** | 纯计算：这个格子能走吗、爆炸范围多大、走到哪安全 | ❌ 无状态 | `lib.chAt(st, c, r)` |
| **技能** | 一个判断：现在危险吗？该往哪逃？ | ❌ 无状态 | `flee(st) → {dir}` |
| **策略** | 按优先级调技能 | ✅ 有状态 | `if (escape) return escape;` |

**为什么技能不许有状态**：
两个技能都记「上一拍」会互相污染。状态只放在策略层。

---

## 技能的标准形态

```js
// 技能/xxx.js
(function () {
  window.__bm = window.__bm || {};
  var L = window.__bm.lib;       // 用底座

  function xxx(st) {
    // 输入：完整 state
    // 输出：{ dir: 'right' }  → 我要接管
    //      null               → 不归我管
  }

  window.__bm.xxx = xxx;
})();
```

**三条硬规矩：**

**① 一个技能只处理一种情况**

```
✅ flee：我现在危险吗？
❌ flee：危险吗 + 旁边有砖吗 + 门在哪    ← 这是策略
```

**② 技能之间不许互相调用**

```
✅ flee  只用 st 和 lib
❌ flee  里调用 bomb      ← 一旦这样，就无法单独测试
```

**③ 能单独测试，不用启动游戏**

```js
// 技能/_test-xxx.js
var st = makeState({ bombs: [{col:5,row:5}] });
check('脚下有雷 → 必须给方向', xxx(st).dir !== undefined);
```

**Node 里 0.2 秒跑完：**
```powershell
node _runtest.cjs      # 9/9 通过
```

---

## 现在有哪些技能

| 技能 | 作用 | 输出 | 自测 |
|---|---|---|---|
| `flee` | 脚下危险时逃命 | `{dir}` 或 `null` | 9/9 ✅ |

**附加接口**（策略用来判断优先级）：
```js
flee.wants(st)      // 现在该不该我接管
flee.severity(st)   // 危险程度 0~10
```

---

## 怎么加一个新技能

**以「贴砖放雷」为例：**

**第 1 步** 写 `技能/bomb.js`

```js
(function () {
  window.__bm = window.__bm || {};
  var L = window.__bm.lib;

  function bomb(st) {
    // 旁边有砖吗？没有 → null
    // 有砖 + 放完有退路 → { dir: 逃跑方向, bomb: true }
    // 有砖 + 放完必死 → null
  }

  window.__bm.bomb = bomb;
})();
```

**第 2 步** 写 `技能/_test-bomb.js`，至少覆盖：
- 旁边没砖 → null
- 旁边有砖但无退路 → null
- 旁边有砖有退路 → 返回动作
- 绝境不崩溃

**第 3 步** 跑测试
```
node _runtest.cjs
```

**第 4 步** 在 `策略/main.js` 里接上
```js
var bombSkill = window.__bm.bomb;
var r = bombSkill(st);
if (r) return r;
```

**第 5 步** 跑一局，看分数
```
runBot bomberman/ai/bots/main.js → botSummary
```

---

## 加载顺序（必须）

```
1. 技能封装/base.js     ← 底座
2. 技能/*.js            ← 需要底座
3. 策略/main.js         ← 需要所有技能
```

**顺序错了会静默失败**（技能找不到 `window.__bm.lib`）。
所以每个技能开头都检查依赖，缺了就**显式抛错**，不静默返回 null。

---

## 改技能的规矩

**改之前：**
1. **先跑一遍测试**，确认基线是绿的
2. **备份**：`flee.js` → `flee.v1.js`

**改之后：**
3. **再跑测试**，必须全绿
4. **跑一局**，对比分数
5. **分数跌了 → 回滚**

**为什么必须这样**：
技能是公共资产，改坏了影响所有用它的策略。
**单测保证「逻辑没改坏」，跑局保证「行为变好了」。两个都要过。**

---

## 常见坑（技能层）

### 坑 1：`' '` 是越界，不是空地

```js
✅ if (ch === '.' || ch === '*' || ch === '+') return true;
❌ if (ch !== '#') return true;      // 越界也会被当成"能走"
```

### 坑 2：门没露出时其实是砖

```js
✅ if (ch === 'D') return !!(st.door && st.door.revealed);
❌ if (ch === 'D') return true;      // 会一直往门上撞
```

### 坑 3：爆炸范围默认是 0 格，不是 2 格

```js
// _explosionLength 初始值 = 0 → 只炸自己脚下那一格
// 吃火力道具才扩。别写死 2。
✅ var len = st.power || 0;
❌ for (var s = 1; s <= 2; s++)
```

### 坑 4：逃命只看一步会误判「无路可逃」

```
走廊里，紧邻格也在爆炸范围内，再往外一格才安全。
只看一步 → 全是危险 → 判定无路可逃 → 站着等死
```

**必须用 BFS 找多步路径**（`lib.escapeStep` 就是干这个的）。

### 坑 5：技能有状态会互相污染

```js
❌ function flee(st) { lastPos = ...; }   // 两个技能都改 lastPos
✅ 状态只在策略层
```

### 坑 6：`body.reset(x, y)` 收的是精灵左上角，不是 body.center

**这是「对齐修了两次还是走不动」的根因。**

```js
// 错：把格中心坐标直接喂给 reset
pl.body.reset(格中心x, 格中心y);
// → reset 把它当成"精灵该放哪"，结果 body.center 偏出半个体宽
// → 每次只修正到一半，再修再偏一半，永远跨不过那半步

// 对：把 body.center 与格中心的差，反加到精灵位置上
const dx = 格中心x - pl.body.center.x;
const dy = 格中心y - pl.body.center.y;
pl.setPosition(pl.x + dx, pl.y + dy);
pl.body.updateFromGameObject();     // 让 body 立刻跟随，不等下一次物理步进
```

**一句话：`reset` 管的是精灵，不是碰撞体。要对齐碰撞体，改精灵位置再同步。**

### 坑 7：对齐阈值不能设「修不了」的门槛

```js
// 错：超过 20px 就不修
if (Math.abs(dx) <= 20) { 对齐(); }
// → 偏差 21px 时，永远修不了，永远 blocked

// 对：只要没跨到隔壁格，就一次到位
if (Math.abs(dx) <= 格距) { 对齐(); }
```

**对齐的目的就是摆正。设一个「修不了」的门槛，等于制造死锁。**

---

## 一句话

> **技能封装是底座，技能是一个个判断，策略是把它们按优先级串起来。**
> **技能越好，所有 AI 玩家的策略都跟着变强。**
