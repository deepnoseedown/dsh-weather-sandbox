// ═══════════════════════════════════════════════════════════
// 策略 v2：分技能决策
// ═══════════════════════════════════════════════════════════
//
// 与 bot-live.js 的区别：那个不会躲自己的炸弹、不找门、撞墙不换方向。
// 这一版按「技能」分层，每拍只选一个技能：
//
//   SKILL 0  逃命   —— 站在危险格 / 敌人贴身 → 优先跑
//   SKILL 1  炸砖   —— 贴砖且安全 → 放雷 + 立刻退到安全格
//   SKILL 2  找门   —— 没砖可炸 → 朝门走
//   SKILL 3  追敌   —— 门没露出时清敌人
//
// 关键：每个动作都先问「这一步安全吗」，否则就是自爆。
//
// 输出：{ dir, bomb } 或 null
// ═══════════════════════════════════════════════════════════

window.__bomberDecide = (function () {
  var R = 4;                       // grid 半径（bridge 给 9x9）
  var DIRS = ['up', 'down', 'left', 'right'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };

  // 上一拍状态，用来检测「卡住」
  var last = { col: -1, row: -1, stuck: 0, dir: null };
  // 离家出走：放下炸弹后锁定逃跑方向，跑到安全为止。
  // 不锁定的话，下一拍又重新算路，方向来回改，走不出去就被自己炸死。
  // 引信 3 秒（1000ms × (2+1)），角色 0.53 秒走一格，够走 5 格。
  var flee = { dir: null, until: 0 };
  // 去过多少次（坐标 → 次数）。兜底走位时用它避免原地打转。
  var visitCount = {};

  function passable(ch) {
    // '*' 是我自己，'.' 空地，'D' 门，'+' 道具
    // '#' 砖 '█' 硬墙 都不通。
    // ⚠ ' ' 是「越界」的返回值（cell() 出 9x9 窗口时返回空格），
    //   绝不能当可通路 —— 否则会在角落一直朝地图外撞。
    return ch === '.' || ch === '*' || ch === 'D' || ch === '+';
  }

  function cell(st, c, r) {
    var dy = r - (st.row - R);
    var dx = c - (st.col - R);
    if (dy < 0 || dy >= st.grid.length) return ' ';
    var rowText = st.grid[dy];
    if (!rowText || dx < 0 || dx >= rowText.length) return ' ';
    return rowText[dx];
  }

  // 炸弹爆炸范围：上下左右各 2 格（默认火力），遇砖停
  function blastCells(st, bc, br) {
    var out = [{ col: bc, row: br }];
    for (var i = 0; i < DIRS.length; i++) {
      var dv = DELTA[DIRS[i]];
      for (var step = 1; step <= 2; step++) {
        var c = bc + dv[0] * step, r = br + dv[1] * step;
        var ch = cell(st, c, r);
        if (ch === '#') break;            // 砖挡住爆炸
        out.push({ col: c, row: r });
      }
    }
    return out;
  }

  function isDangerous(st, c, r) {
    var i;
    // 已有炸弹的爆炸范围
    for (i = 0; i < st.bombs.length; i++) {
      var b = st.bombs[i];
      var bl = blastCells(st, b.col, b.row);
      for (var j = 0; j < bl.length; j++) {
        if (bl[j].col === c && bl[j].row === r) return true;
      }
    }
    return false;
  }

  // 从 (c,r) 走一步能不能离开危险区（简单一层判断，够用）
  function safeMoves(st, c, r) {
    var out = [];
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var dv = DELTA[d];
      var nc = c + dv[0], nr = r + dv[1];
      if (!passable(cell(st, nc, nr))) continue;
      if (isDangerous(st, nc, nr)) continue;
      out.push(d);
    }
    return out;
  }

  // 敌人占的格子
  function enemyAt(st, c, r) {
    for (var i = 0; i < st.enemies.length; i++) {
      if (st.enemies[i].col === c && st.enemies[i].row === r) return true;
    }
    return false;
  }

  // 朝「最近的砖的邻格」走一步。
  // 用途：门被砖围住时，planToward 找不到路（砖不可通行），
  // 于是需要先走到某块砖旁边，下一拍才能触发 SKILL 2 去炸它。
  function planTowardBrick(st) {
    // 找最近的砖
    var bestBrick = null, bestD = 1e9;
    for (var gy = 0; gy < st.grid.length; gy++) {
      var rowText = st.grid[gy];
      for (var gx = 0; gx < rowText.length; gx++) {
        if (rowText[gx] !== '#') continue;
        var bc = st.col - R + gx, br = st.row - R + gy;
        var dd = Math.abs(bc - st.col) + Math.abs(br - st.row);
        if (dd < bestD) { bestD = dd; bestBrick = { col: bc, row: br }; }
      }
    }
    if (!bestBrick) return null;

    // 找这块砖的邻格中最可达的一个，作为路点
    var routes = [];
    for (var i = 0; i < DIRS.length; i++) {
      var dv = DELTA[DIRS[i]];
      var ac = bestBrick.col + dv[0], ar = bestBrick.row + dv[1];
      if (!passable(cell(st, ac, ar))) continue;
      routes.push({ col: ac, row: ar });
    }
    if (!routes.length) return null;

    // 用 planToward 走向其中最近的一个（注意：用完要清 plan，别污染门的计划）
    var pick = routes[0], pd = 1e9;
    for (var j = 0; j < routes.length; j++) {
      var d2 = Math.abs(routes[j].col - st.col) + Math.abs(routes[j].row - st.row);
      if (d2 < pd) { pd = d2; pick = routes[j]; }
    }
    plan.targetKey = ''; // 强制为砖重新规划，不沿用门的计划
    return planToward(st, pick);
  }

  // 找一个能走出危险区域的路径，返回第一步方向。
  // 光看邻格不够：很多时候紧邻格也在爆炸范围内，再往外一格才安全。
  function findEscape(st, sc, sr, dangerSet) {
    var q = [[sc, sr, null]];
    var seen = {};
    seen[sc + ',' + sr] = true;
    var head = 0;

    while (head < q.length && head < 300) {
      var cur = q[head++];
      var c = cur[0], r = cur[1], firstDir = cur[2];

      // 到达安全格（且已经迈出第一步）
      if (firstDir && !dangerSet[c + ',' + r]) return firstDir;

      for (var i = 0; i < DIRS.length; i++) {
        var d = DIRS[i];
        var dv = DELTA[d];
        var nc = c + dv[0], nr = r + dv[1];
        var key = nc + ',' + nr;
        if (seen[key]) continue;
        if (!passable(cell(st, nc, nr))) continue;
        // 别的炸弹范围也别踩
        if (isDangerous(st, nc, nr) && !dangerSet[nc + ',' + nr]) continue;
        seen[key] = true;
        q.push([nc, nr, firstDir || d]);
      }
    }
    return null;
  }

  // 往目标走一步（广度优先，绕开危险格）
  //
  // ⚠ 不能每拍重新 BFS：在两个等距格之间，最短路会在两个方向间来回翻，
  //   表现就是原地震荡（实测 (0,0)↔(0,1) 抖了 20 拍）。
  //
  // 做法：计划里存「出路方向 + 期望到达的格子」。
  // 每拍检查：如果已经站在期望格子上，就弹掉这一步继续；否则照计划走。
  // 用「位置」判断是否走完，比用「方向」可靠。
  var plan = { path: [], targetKey: '' };

  function planToward(st, target) {
    if (!target) return null;
    var tKey = target.col + ',' + target.row;

    // 已经在目标上
    if (st.col === target.col && st.row === target.row) { plan.path = []; plan.targetKey = ''; return null; }

    // 计划还有效：目标没变、下一步还通、没踩雷
    if (plan.targetKey === tKey && plan.path.length) {
      var head0 = plan.path[0];
      var dv0 = DELTA[head0.dir];
      var nc0 = st.col + dv0[0], nr0 = st.row + dv0[1];
      // 如果当前位置已经是这一步的终点，弹掉它看下一步
      if (head0.to === st.col + ',' + st.row) {
        plan.path = plan.path.slice(1);
      }
      if (plan.path.length) {
        var h = plan.path[0];
        var dvh = DELTA[h.dir];
        var nch = st.col + dvh[0], nrh = st.row + dvh[1];
        if (passable(cell(st, nch, nrh)) && !isDangerous(st, nch, nrh)) return h.dir;
      }
      plan.path = [];
    }

    // 重新 BFS：把路径存成 [{dir, to}]
    var q = [[st.col, st.row, []]];
    var seen = {};
    seen[st.col + ',' + st.row] = true;
    var head = 0;

    while (head < q.length && head < 500) {
      var cur = q[head++];
      var c = cur[0], r = cur[1], pth = cur[2];

      if (c === target.col && r === target.row) {
        if (pth.length) {
          plan.targetKey = tKey;
          plan.path = pth;           // pth 里每项是 {dir, to}
          return pth[0].dir;
        }
        break;
      }
      if (pth.length > 40) continue;

      for (var i = 0; i < DIRS.length; i++) {
        var d = DIRS[i];
        var dv = DELTA[d];
        var nc = c + dv[0], nr = r + dv[1];
        var key = nc + ',' + nr;
        if (seen[key]) continue;
        if (!passable(cell(st, nc, nr))) continue;
        if (isDangerous(st, nc, nr)) continue;
        if (enemyAt(st, nc, nr)) continue;
        seen[key] = true;
        q.push([nc, nr, pth.concat([{ dir: d, to: key }])]);
      }
    }
    plan.path = [];
    return null;
  }

  return function decide(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    var me = { col: st.col, row: st.row };

    // ── 卡住检测：这拍没动、上拍也没动 → 强制换方向
    if (last.col === me.col && last.row === me.row) last.stuck += 1;
    else { last.stuck = 0; last.col = me.col; last.row = me.row; }

    // ── 逃跑锁定：刚放完炸弹，还没跑出爆炸范围
    //    一旦脚下安全就解除。逃跑期间不重新决策，避免方向来回改走不出去。
    if (flee.dir && st.bombs.length > 0) {
      if (isDangerous(st, me.col, me.row)) {
        // 还在危险区：优先按锁定的方向跑，跑不动就重新找
        var dv = DELTA[flee.dir];
        var nc = me.col + dv[0], nr = me.row + dv[1];
        if (passable(cell(st, nc, nr))) return { dir: flee.dir };
        var re = findEscape(st, me.col, me.row, (function () {
          var set = {};
          for (var i2 = 0; i2 < st.bombs.length; i2++) {
            var bl2 = blastCells(st, st.bombs[i2].col, st.bombs[i2].row);
            for (var j2 = 0; j2 < bl2.length; j2++) set[bl2[j2].col + ',' + bl2[j2].row] = true;
          }
          return set;
        })());
        if (re) { flee.dir = re; return { dir: re }; }
        return null; // 无处可逃
      }
      // 脚下安全了：解除锁定，继续其他技能
      flee.dir = null;
    }

    // ── SKILL 0：脚下危险 → 立刻逃
    if (isDangerous(st, me.col, me.row)) {
      var esc = safeMoves(st, me.col, me.row);
      if (esc.length) {
        // 优先跑向离炸弹远的
        last.dir = esc[0];
        return { dir: esc[0] };
      }
    }

    // ── SKILL 1：敌人贴身（1 格内）→ 往反方向跑
    var nd = 99, near = null;
    for (var i = 0; i < st.enemies.length; i++) {
      var e = st.enemies[i];
      var d = Math.abs(e.col - me.col) + Math.abs(e.row - me.row);
      if (d < nd) { nd = d; near = e; }
    }
    if (near && nd <= 1) {
      var away = safeMoves(st, me.col, me.row);
      if (away.length) {
        // 挑离敌人更远的
        var bestD = null, bestDist = -1;
        for (var k = 0; k < away.length; k++) {
          var dv = DELTA[away[k]];
          var dd = Math.abs(me.col + dv[0] - near.col) + Math.abs(me.row + dv[1] - near.row);
          if (dd > bestDist) { bestDist = dd; bestD = away[k]; }
        }
        if (bestD) { last.dir = bestD; return { dir: bestD }; }
      }
    }

    // ── SKILL 2：贴砖 + 有退路 → 放雷并退到安全格
    //    条件：旁边是砖、脚下没有自家炸弹、有至少一条「走得出去」的退路。
    //    注意：退路不能只看一步 —— 常见情况是紧邻格也在爆炸范围内，
    //    但再往外一格就安全了。所以用 BFS 找「能走出爆炸范围的路径」。
    if (st.bombs.length === 0) {
      var brickDir = null;
      for (var b = 0; b < DIRS.length; b++) {
        var bd = DELTA[DIRS[b]];
        if (cell(st, me.col + bd[0], me.row + bd[1]) === '#') { brickDir = DIRS[b]; break; }
      }
      if (brickDir) {
        // 假装在这里放雷，算爆炸格
        var blast = blastCells(st, me.col, me.row);
        var dangerSet = {};
        for (var q2 = 0; q2 < blast.length; q2++) dangerSet[blast[q2].col + ',' + blast[q2].row] = true;

        // BFS：从脚下出发，找一条「走出爆炸范围」的路径，返回第一步方向
        var exitDir = findEscape(st, me.col, me.row, dangerSet);
        if (exitDir) {
          flee.dir = exitDir;        // 锁定逃跑方向，跑到安全为止
          last.dir = exitDir;
          return { dir: exitDir, bomb: true };
        }
      }
    }

    // ── SKILL 3：朝门走
    //    门在砖下面时是不可达的（passable('#')===false），
    //    所以找不到路很正常 —— 这时要回头去炸砖，不能在这里硬等。
    if (st.door) {
      var dStep = planToward(st, st.door);
      if (dStep) {
        last.dir = dStep;
        return { dir: dStep };
      }
    }

    // ── SKILL 4：门不可达 → 走到最近的砖旁边，下一拍 SKILL 2 会炸它
    //    这一步是把「炸砖」和「到门」连起来的关键：
    //    没有它，门被砖围住时策略会原地不动。
    var brickStep = planTowardBrick(st);
    if (brickStep) {
      last.dir = brickStep;
      return { dir: brickStep };
    }

    // ── SKILL 5：朝道具走
    if (st.powerUp) {
      var pStep = planToward(st, st.powerUp);
      if (pStep) {
        last.dir = pStep;
        return { dir: pStep };
      }
    }

    // ── 兜底：挑一条安全路。优先「没走过的格子」，避免原地打转
    var cand = safeMoves(st, me.col, me.row);
    if (!cand.length) {
      cand = DIRS.filter(function (d) {
        var dv = DELTA[d];
        return passable(cell(st, me.col + dv[0], me.row + dv[1]));
      });
    }
    if (!cand.length) return null;

    // 排除反向（刚过来的方向），剩下里面按「离左上角远」排一下，
    // 避免总往角落钻
    var back = last.dir ? OPP[last.dir] : null;
    var fwd = cand.filter(function (x) { return x !== back; });
    if (!fwd.length) fwd = cand;

    // 选「离走过的格子最小」的方向：用 visitCount 记忆粗略实现
    var pick = fwd[0];
    var bestScore = -1;
    for (var f2 = 0; f2 < fwd.length; f2++) {
      var dv2 = DELTA[fwd[f2]];
      var kc = me.col + dv2[0], kr = me.row + dv2[1];
      var vk = kc + ',' + kr;
      var visits = visitCount[vk] || 0;
      var score = -visits;                 // 没去过的优先
      if (score > bestScore) { bestScore = score; pick = fwd[f2]; }
    }

    var dvp = DELTA[pick];
    var nk = (me.col + dvp[0]) + ',' + (me.row + dvp[1]);
    visitCount[nk] = (visitCount[nk] || 0) + 1;
    if (Object.keys(visitCount).length > 400) visitCount = {};  // 防无限增长

    last.dir = pick;
    return { dir: pick };
  };
})();
