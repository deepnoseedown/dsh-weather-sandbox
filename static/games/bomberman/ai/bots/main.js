// ═══════════════════════════════════════════════════════════
// 策略：用技能组合（main.js）
// ═══════════════════════════════════════════════════════════
//
// 「脚本是手，不是脑」—— 但手得会打。这一版按成熟炸弹人玩家的
// 优先级写，目标是**能独立跑通一关**：
//
//   P0 逃命        —— 脚下在爆炸范围，无条件先跑（flee 技能）
//   P1 吃道具      —— 尤其火力↑（滚雪球），其次加雷
//   P2 贴砖放雷    —— 站在能炸到砖的格，放雷，立刻撤到安全格
//   P3 追杀敌人    —— 敌人清空才能开门，主动去找、去炸
//   P4 走到门      —— 门已经露出时踩上去过关
//   P5 找砖        —— 没明确目标时，朝最近的砖走，为 P2 做准备
//   P6 兜底        —— 走一条安全的路，绝不停在原地送死
//
// 状态归策略（skill 无状态）。依赖 engine/base.js + skills/flee.js。
// ═══════════════════════════════════════════════════════════

(function () {
  window.__bm = window.__bm || {};
  var L = window.__bm.lib;
  var flee = window.__bm.flee;

  if (!L || !flee) {
    window.__bomberDecide = function () {
      throw new Error('main: 缺少 lib/base.js 或 skills/flee.js');
    };
    return;
  }

  // ── 策略自己的状态（技能不许有状态，策略可以有）──
  var S = {
    lastPos: '',
    stuck: 0,
    lastDir: null,
    bombGuard: 0,      // 放完雷之后几拍内不再放，等自己离开爆区
    hist: [],          // 最近位置，防来回摆
    plan: 'roam',      // 当前意图，只用来写日志，不参与硬逻辑
  };

  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };

  // ── 取某格字符（越界返回 ' '）──
  function ch(st, c, r) {
    if (!st || !st.grid || !st.grid.length) return ' ';
    var gy = r - (st.row - L.R), gx = c - (st.col - L.R);
    if (gy < 0 || gy >= st.grid.length) return ' ';
    var rowText = st.grid[gy];
    if (!rowText || gx < 0 || gx >= rowText.length) return ' ';
    return rowText[gx];
  }

  // ── 我脚下这一格，朝四个方向各能炸到几块砖（P2 判据）──
  function bricksHit(st) {
    var n = 0;
    var fp = st.firepower || 1;
    for (var i = 0; i < L.DIRS.length; i++) {
      var dv = L.DELTA[L.DIRS[i]];
      for (var k = 1; k <= fp; k++) {
        var cc = st.col + dv[0] * k, rr = st.row + dv[1] * k;
        var c = ch(st, cc, rr);
        if (c === '#') { n++; break; }           // 第一块砖挡住，不再往外
        if (c === ' ' || c === '█' || c === 'X') break;  // 越界/硬墙/雷挡住
      }
    }
    return n;
  }

  // ── 站在 (c,r) 放雷，四个方向能炸到砖吗（给「找位置放雷」用）──
  function bricksAt(st, c, r) {
    var n = 0;
    var fp = st.firepower || 1;
    for (var i = 0; i < L.DIRS.length; i++) {
      var dv = L.DELTA[L.DIRS[i]];
      for (var k = 1; k <= fp; k++) {
        var cc = c + dv[0] * k, rr = r + dv[1] * k;
        var t = ch(st, cc, rr);
        if (t === '#') { n++; break; }
        if (t === ' ' || t === '█' || t === 'X') break;
      }
    }
    return n;
  }

  // ── BFS：从起点走到目标，返回第一步方向（避开危险格）──
  function stepToward(st, tc, tr) {
    if (tc === undefined || tr === undefined) return null;
    var q = [[st.col, st.row, null]];
    var seen = {};
    seen[st.col + ',' + st.row] = true;
    var h = 0;
    while (h < q.length && h < 400) {
      var cur = q[h++], c = cur[0], r = cur[1], first = cur[2];
      if (c === tc && r === tr) return first;
      for (var i = 0; i < L.DIRS.length; i++) {
        var d = L.DIRS[i], dv = L.DELTA[d];
        var nc = c + dv[0], nr = r + dv[1], k = nc + ',' + nr;
        if (seen[k]) continue;
        var t = ch(st, nc, nr);
        if (t !== '.' && t !== '+' && t !== '*') continue; // 只走空地/道具，砖不进去
        if (L.dangerous(st, nc, nr)) continue;
        seen[k] = true;
        q.push([nc, nr, first || d]);
      }
    }
    return null;
  }

  // ── 从脚下能安全走的方向里，挑一条（评分：越开阔越好 + 别往回）──
  function bestSafeDir(st) {
    var safe = L.safeDirs(st, st.col, st.row);
    if (!safe.length) return null;
    var best = null, bs = -1e9;
    for (var i = 0; i < safe.length; i++) {
      var d = safe[i], dv = L.DELTA[d];
      var nc = st.col + dv[0], nr = st.row + dv[1];
      var open = L.walkDirs(st, nc, nr).length;
      var sc = open * 10;
      if (S.lastDir && d === OPP[S.lastDir]) sc -= 5;
      if (sc > bs) { bs = sc; best = d; }
    }
    return best;
  }

  function decide(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    // ── 移动统计 ──
    var me = st.col + ',' + st.row;
    if (S.lastPos === me) S.stuck += 1; else S.stuck = 0;
    S.lastPos = me;
    if (S.bombGuard > 0) S.bombGuard--;

    S.hist.push(me);
    if (S.hist.length > 6) S.hist.shift();
    var uniq = {};
    for (var hi = 0; hi < S.hist.length; hi++) uniq[S.hist[hi]] = 1;
    var oscillating = S.hist.length >= 6 && Object.keys(uniq).length <= 2;

    // ═══ P0 逃命：无条件，最优先 ═══
    var esc = flee(st);
    if (esc) { S.plan = '逃命'; S.lastDir = esc.dir; return esc; }

    // ═══ 方向保持（贪吃蛇原则）═══
    // 关键：不是每拍重算方向。只要上一拍的方向还能继续走（没撞墙、没入危险格），
    // 就一直走，直到「到达该停顿的关键点」。否则 st.col 在半格时就已经跳到下一格，
    // 每拍重新 BFS 会让方向来回翻，角色原地打转 —— 这就是「走不好」的真正来源。
    //
    // 打断方向保持的只有三件事：逃命（上面已处理）、放雷后、或方向真的走不通。
    if (S.lastDir && S.bombGuard === 0) {
      var dvL = L.DELTA[S.lastDir];
      if (dvL) {
        var ncL = st.col + dvL[0], nrL = st.row + dvL[1];
        // 方向还能走，就继续走（不重新决策）
        var cellL = ch(st, ncL, nrL);
        if ((cellL === '.' || cellL === '+' || cellL === '*') &&
            !L.dangerous(st, ncL, nrL)) {
          // 但要留一个「到了该放雷的点」的判断：脚下能炸到砖时就该停下放雷，
          // 交给下面 P2 处理，所以这里只在「没到放雷点」时保持方向。
          if (bricksHit(st) === 0) {
            return { dir: S.lastDir };
          }
        }
      }
    }

    // ═══ 卡住了：换条路 ═══
    if (S.stuck >= 2 || oscillating) {
      S.stuck = 0; S.hist = [];
      var alt = bestSafeDir(st);
      if (alt) { S.plan = '换路'; S.lastDir = alt; return { dir: alt }; }
    }

    // ═══ P1 吃道具：火力/加雷滚雪球 ═══
    if (st.powerUp && st.powerUp.col !== undefined) {
      var pStep = stepToward(st, st.powerUp.col, st.powerUp.row);
      if (pStep) { S.plan = '吃道具'; S.lastDir = pStep; return { dir: pStep }; }
    }

    // ═══ P2 脚下能炸到砖 → 贴砖放雷就跑 ═══
    if (st.bombs.length === 0 && S.bombGuard === 0 && bricksHit(st) > 0) {
      // 放雷前先算好退路：假装这颗雷已经在脚下，找一条走出爆区的方向
      var fake = st.bombs.concat([{ col: st.col, row: st.row, left: '3s' }]);
      var fst = JSON.parse(JSON.stringify(st)); fst.bombs = fake;
      var escDir = L.escapeStep(fst, st.col, st.row);
      if (escDir) {
        S.bombGuard = 4; S.plan = '放雷撤';
        S.lastDir = escDir;
        return { dir: escDir, bomb: true };
      }
      // 没退路就不放（四面是砖别放雷）
    }

    // ═══ P3 追杀敌人：找最近的敌人，走到它边上放雷 ═══
    if (st.enemies && st.enemies.length) {
      var bestE = null, beD = 1e9;
      for (var ei = 0; ei < st.enemies.length; ei++) {
        var e = st.enemies[ei];
        var d2 = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
        if (d2 < beD) { beD = d2; bestE = e; }
      }
      if (bestE) {
        // 直接走到敌人身上会死；目标是走到它旁边能炸到它的格
        var eStep = stepToward(st, bestE.col, bestE.row);
        if (eStep) {
          // 如果下一步就贴到敌人，先看能不能在安全距离放雷
          S.plan = '追敌'; S.lastDir = eStep;
          return { dir: eStep };
        }
      }
    }

    // ═══ P4 门已经露出 → 走过去过关 ═══
    if (st.door && st.door.revealed) {
      var dStep = stepToward(st, st.door.col, st.door.row);
      if (dStep) { S.plan = '去门'; S.lastDir = dStep; return { dir: dStep }; }
    }

    // ═══ P5 找最近的砖，为 P2 做准备 ═══
    var brick = null, bd = 1e9;
    for (var gy = 0; gy < st.grid.length; gy++) {
      var rt = st.grid[gy];
      for (var gx = 0; gx < rt.length; gx++) {
        if (rt[gx] !== '#') continue;
        var bc = st.col - L.R + gx, br = st.row - L.R + gy;
        var dd = Math.abs(bc - st.col) + Math.abs(br - st.row);
        if (dd < bd) { bd = dd; brick = { col: bc, row: br }; }
      }
    }
    if (brick) {
      // 目标是走到「能炸到这块砖」的格：贴着砖的邻居
      // 简化：朝砖本身走一步（BFS 只走空地，会自然地停在砖边）
      var bStep = stepToward(st, brick.col, brick.row);
      if (bStep) { S.plan = '找砖'; S.lastDir = bStep; return { dir: bStep }; }
    }

    // ═══ P6 兜底：走一条安全路 ═══
    var fb = bestSafeDir(st);
    if (fb) { S.plan = '兜底'; S.lastDir = fb; return { dir: fb }; }

    // 实在无路：任何能走的方向都行（危险格也得走，比站着强）
    var any = L.walkDirs(st, st.col, st.row);
    if (any.length) { S.lastDir = any[0]; return { dir: any[0] }; }

    return null;   // 四面全死 —— 让框架记僵住，不要瞎动
  }

  window.__bomberDecide = decide;

  // ═══ 反馈出口：把「这一拍在想什么」写给外界 ═══
  // 这是给框架看的（client/index.js 会读 __bmDecision 拼进 state、读 __bmReason
  // 拼进僵住警告）。策略只负责写这两样，其余由控制层处理。
  //
  //   window.__bmDecision  这一拍为什么这么做（拼进 state 末尾「决策: ...」）
  //   window.__bmReason    这一拍为什么返回 null（拼进僵住警告「原因: ...」）
  var PLAN_REASON = {
    '逃命': '人在爆炸范围，先跑',
    '换路': '来回摆/卡住，强制换方向',
    '吃道具': '捡道具滚雪球',
    '放雷撤': '脚下能炸到砖，贴砖放雷后撤',
    '追敌': '清敌人才能开门',
    '去门': '门已露出，过去过关',
    '找砖': '朝最近的砖走，为放雷做准备',
    '兜底': '没明确目标，走安全路',
  };
  var _origDecide = decide;
  window.__bomberDecide = function (st) {
    var r = _origDecide(st);
    var plan = S.plan;
    if (r) {
      // 动作上挂 plan，让 botLog 能显示分支；同时写决策文本给 state
      r.plan = plan;
      window.__bmDecision = '[' + plan + '] ' + (PLAN_REASON[plan] || '');
    } else {
      window.__bmReason = '位置 ' + st.col + ',' + st.row + ' 无可用动作（plan=' + plan + '）';
    }
    return r;
  };
})();
