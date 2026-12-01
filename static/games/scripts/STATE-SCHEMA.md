# 炸弹人 · 状态字段表（权威版）

> 这份是**唯一事实来源**。策略脚本里 `decide(st)` 收到的 `st` 长这样，
> 每个字段的名字、类型、取值都写死在这里。别再猜字段名。
>
> **字段名归一约定（本次定死）**：火力、雷上限这两个值，控制层**同时给两套名字**，
> 读哪个都对、值完全一致。见最下方「归一表」。

---

## 基础结构

| 字段 | 类型 | 说明 |
|---|---|---|
| `st.col` / `st.row` | number | 我的格子坐标（18 列 × 6 行，从 0 起） |
| `st.px` / `st.py` | number | 我的像素坐标 |
| `st.dx` / `st.dy` | number | 到格中心的像素偏差（0 = 正好在格心） |
| `st.aligned` | boolean | 是否对齐格心 |
| `st.facing` | string | 朝向：`idle` / `up` / `down` / `left` / `right` |
| `st.speed` | number | 移动速度（px/s，默认 150） |
| `st.inDanger` | boolean | 我现在是否在爆炸范围内（游戏已算好） |

## 能做什么（游戏算好的，别自己读图猜）

| 字段 | 类型 | 说明 |
|---|---|---|
| `st.canGo` | string[] | 现在能走的方向：`['right','down',...]` |
| `st.blocked` | string[] | 被挡的方向 |
| `st.around` | object | `{right:'空地', left:'砖', up:'界外', ...}`，每方向的值是 `空地/砖/门已开/门未开/道具/敌人/炸弹/界外` |

## 关卡

| 字段 | 类型 | 说明 |
|---|---|---|
| `st.stage` | number | 第几关（从 1 起；死后重开归 0） |
| `st.lives` | number | 剩余命数 |
| `st.time` | number | 剩余时间（秒） |
| `st.stageScore` | number | 本关分数 |
| `st.totalScore` | number | 总分 |

## 战场

| 字段 | 类型 | 说明 |
|---|---|---|
| `st.enemies` | object[] | 每个：`{i, kind, col, row, dir, moving}`。`kind` 是 `ballom`(100分)/`onil`(150分) 等 |
| `st.bombs` | object[] | 每个：`{i, col, row, left}`。`left` 是剩余秒数的字符串（如 `'?s'`） |
| `st.door` | object | `{col, row, revealed}`。门未露出前其实是砖，`revealed:false` |
| `st.powerUp` | object | `{col, row}`（当前可见的道具，可能为 null） |
| `st.powers` | string[] | 已持有的道具名，如 `['火力+1','炸弹+1']`；无道具是 `[]` |
| `st.grid` | string[] | 9×9 局部地图，中心 `[4][4]` 是我。字符表见下 |

### grid 字符表（写死，别猜）

| 字符 | 含义 | 能站？ |
|---|---|---|
| `*` | 我 | — |
| `.` | 空地 | ✅ |
| `+` | 道具 | ✅（踩上去吃掉） |
| `#` | 砖墙 | ❌（可炸开） |
| `█` | 硬墙 | ❌（炸不开） |
| `D` | 门 | ⚠️ 未露出时其实是砖 |
| `b` / `o` / `E` | 敌人 | ❌（碰到死） |
| `X` | 炸弹 | ❌（没穿弹道具时挡路） |
| ` `（空格） | 越界 | ❌（绝不当地面） |

## 归一表（火力 / 雷上限）

> 控制层同时给两套字段名，**值完全一致**，读哪个都对：

| 含义 | 字段名 A | 字段名 B | 说明 |
|---|---|---|---|
| 爆炸半径（格） | `st.fire` | `st.firepower` | 默认 1。吃 `火力↑` 每颗 +1 |
| 雷上限（颗） | `st.bombLimit` | `st.maxBombs` | 默认 1。吃 `炸弹↑` 每颗 +1 |

`state` 文本里也会打一行「归一: fire=… firepower=… bombLimit=… maxBombs=…」，
你读回 state 就能**亲眼确认归一真的发生了**，不用信任何人的口头保证。

## 上一拍结果（反馈层）

| 字段 | 类型 | 说明 |
|---|---|---|
| `st.last` | object | 上一拍动作的结果：`{dir, bomb, moved, from, to, pos, stuckCount, result}`。`moved` 是真走了没，`result` 是控制层回报的字符串（如 `'right 炸弹'` / `'blocked:3,4'`） |

## 决策 / 原因（策略主动写给外界）

| 窗口变量 | 作用 |
|---|---|
| `window.__bmDecision` | 写这一拍「为什么这么决策」，`state` 末尾拼成 `决策: …` |
| `window.__bmReason` | 这一拍为什么返回 null，僵住警告里拼成 `原因: …` |
| `action.plan` / `action.skill` | 策略返回的动作里带上，`botLog` 会显示 `[plan]` 分支标注 |

---

## 怎么用（写脚本 → 无头跑分）

写蜗牛脚本（`bomber_snail_write_bot`），然后无头跑一局看分数（`bomber_snail_run_headless_game`）：

```js
// 写脚本
bomber_snail_write_bot({ name: "my-bot.js", code: "window.__bomberDecide = function(st){ return {dir:'right'}; }" })

// 无头跑一局，看分数/结局/追踪
bomber_snail_run_headless_game({ name: "my-bot.js" })
```

- 无头跑是「蜗牛闭式试错」的发动机：一次调用 0.1 秒、零 token、零浏览器，跑完自动留痕到 `_history.jsonl`。
- 想在真跑里看它（带画面、页面内循环），用 `bomber_snail_play` 的 `act="runBot"`。

## 怎么用（真跑·多文件加载）

```js
bomber_snail_play({
  act: "runBot",
  files: "scripts/bm-engine.js,scripts/bm-skills.js,scripts/bomber-main.js",
  tick: 550
})
```

- `files` 逗号分隔，**按顺序加载**，**最后一个**必须挂 `window.__bomberDecide`。
- 带 `/` 的路径按原样解析，不带 `/` 自动补 `scripts/` 前缀。
- 不用 `files` 时，旧行为不变：`name` 单文件仍可用。
