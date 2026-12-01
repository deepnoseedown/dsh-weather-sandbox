// ═══════════════════════════════════════════════════════════
// 策略 v3：单技能 + 简单状态机
// ═══════════════════════════════════════════════════════════
//
// 教训：v2 把所有逻辑（寻路/爆炸/逃跑/卡住/访问计数）塞进一个函数，
// 每拍互相覆盖，结果方向完全没有意图 —— 原地打转几十秒。
//
// 这一版反着来：**每个技能内部只有一个固定动作，不重新规划。**
// 外层只做一件事：判断「现在切哪个技能」，切了就执行到完。
//
//   IDLE → 找一块砖 → WALK_TO_BRICK（朝它走，不回头）
//   WALK_TO_BRICK → 到了砖旁 → BOMB（放下+定死逃跑方向）
//   BOMB → 逃到安全 → 回 IDLE
//
// 关键约束：
//   1. 技能一旦选定，中途不换目标（除非危险）
//   2. 走不动就换方向，但不在两个方向间来回
//   3. 放炸弹前必须确认「有路可以跑出爆炸范围」
// ═══════════════════════════════════════════════════════════

window.__bomberDecide = (function () {
  var DIRS = ['right', 'down', 'left', 'up'];   // 优先向右向下（远离左上角）
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };

  var G = {
    mode: 'idle',        // idle | walk | bomb | flee
    target: null,        // 要去的砖 {col,row}
    fleeDir: null,       // 逃跑方向（锁定）
    lastPos: '',
    prevDir: null,       // 上一拍走的方向（用来避免原地来回）
    stuckN: 0,
  };

  function reset(g) {
    G.mode = 'idle';
    G.target = null;
    G.fleeDir = null;
    G.prevDir = null;
    G.stuckN = 0;
  }

  // ⚠ 关键：'D' 是「门的位置标记」，门没露出时它所在格其实是砖，不可通行。
  //   之前把 D 当可走，导致策略一直往门钻、撞墙、来回震荡。
  //   只有 revealed（已露出）才可走。
  function passable(ch, st, c, r) {
    if (ch === '.' || ch === '*' || ch === '+') return true;
    if (ch === 'D') {
      return !!(st && st.door && st.door.revealed &&
                c === st.door.col && r === st.door.row);
    }
    return false;   // '#' 砖  '█' 硬墙  ' ' 越界  b/o/E 敌人 都不走
  }

  // 包装：给定格子坐标，问能不能走
  function canGo(st, c, r) {
    return passable(cell(st, c, r), st, c, r);
  }

  function cell(st, c, r) {
    var dy = r - (st.row - 4);
    var dx = c - (st.col - 4);
    if (dy < 0 || dy >= st.grid.length) return ' ';
    var rowText = st.grid[dy];
    if (!rowText || dx < 0 || dx >= rowText.length) return ' ';
    return rowText[dx];
  }

  // 炸弹爆炸格（火力 2）
  function blast(st, bc, br) {
    var set = {};
    set[bc + ',' + br] = true;
    for (var i = 0; i < DIRS.length; i++) {
      var dv = DELTA[DIRS[i]];
      for (var s = 1; s <= 2; s++) {
        var c = bc + dv[0] * s, r = br + dv[1] * s;
        if (cell(st, c, r) === '#') break;
        set[c + ',' + r] = true;
      }
    }
    return set;
  }

  function inDanger(st, c, r) {
    for (var i = 0; i < st.bombs.length; i++) {
      var b = st.bombs[i];
      var bs = blast(st, b.col, b.row);
      if (bs[c + ',' + r]) return true;
    }
    return false;
  }

  // 找最近的砖（只看 9x9 窗口里）
  function nearestBrick(st) {
    var best = null, bd = 1e9;
    for (var gy = 0; gy < st.grid.length; gy++) {
      var rowText = st.grid[gy];
      for (var gx = 0; gx < rowText.length; gx++) {
        if (rowText[gx] !== '#') continue;
        var c = st.col - 4 + gx, r = st.row - 4 + gy;
        var d = Math.abs(c - st.col) + Math.abs(r - st.row);
        if (d < bd) { bd = d; best = { col: c, row: r }; }
      }
    }
    return best;
  }

  // 朝目标走一步：非常简单 —— 先走横，再走竖，走不动就换。
  // 不做 BFS，因为 BFS 在两个等距格之间会翻来翻去。
  function stepSimple(st, target) {
    var dx = target.col - st.col;
    var dy = target.row - st.row;

    var order = [];
    if (dx !== 0) order.push(dx > 0 ? 'right' : 'left');
    if (dy !== 0) order.push(dy > 0 ? 'down' : 'up');
    // 补上剩下的方向，保证总能找到一条
    for (var a = 0; a < DIRS.length; a++) {
      if (order.indexOf(DIRS[a]) < 0) order.push(DIRS[a]);
    }

    // 优先：不是上一拍的反向
    var back = G.prevDir ? OPP[G.prevDir] : null;

    for (var i = 0; i < order.length; i++) {
      var d = order[i];
      if (d === back) continue;
      var dv = DELTA[d];
      if (!canGo(st, st.col + dv[0], st.row + dv[1])) continue;
      return d;
    }
    // 只剩反向可走，也只能走
    for (var j = 0; j < order.length; j++) {
      var d2 = order[j];
      var dv2 = DELTA[d2];
      if (canGo(st, st.col + dv2[0], st.row + dv2[1])) return d2;
    }
    return null;
  }

  return function decide(st) {
    if (!st || !st.grid || !st.grid.length) return null;

    var me = st.col + ',' + st.row;

    // 卡住检测：位置没变就累计。卡住时清掉目标、换方向，但**不封死格子**。
    if (G.lastPos === me) G.stuckN += 1;
    else { G.stuckN = 0; G.lastPos = me; }
    if (G.stuckN >= 3) {
      G.prevDir = null;      // 允许回头
      G.target = null;       // 换个目标
      G.stuckN = 0;
    }

    // ── 优先级 1：脚下有炸弹危险 → 逃
    if (inDanger(st, st.col, st.row)) {
      if (G.mode !== 'flee') { G.mode = 'flee'; G.fleeDir = null; }

      // 找一个安全的方向
      if (G.fleeDir) {
        var fv = DELTA[G.fleeDir];
        var fc = st.col + fv[0], fr = st.row + fv[1];
        if (canGo(st, fc, fr) && !inDanger(st, fc, fr)) return { dir: G.fleeDir };
        G.fleeDir = null;
      }
      for (var q = 0; q < DIRS.length; q++) {
        var fd = DIRS[q];
        var fdv = DELTA[fd];
        var fnc = st.col + fdv[0], fnr = st.row + fdv[1];
        if (!canGo(st, fnc, fnr)) continue;
        if (inDanger(st, fnc, fnr)) continue;
        G.fleeDir = fd;
        return { dir: fd };
      }
      return null; // 无处可逃
    }

    // 安全了：从 flee 退出
    if (G.mode === 'flee') { G.mode = 'idle'; G.fleeDir = null; }

    // ── 优先级 2：正在放炸弹后的逃跑
    if (G.mode === 'bomb') { G.mode = 'idle'; }

    // ── 优先级 3：脚下没炸弹、但旁边有砖 → 放炸弹
    if (st.bombs.length === 0) {
      var adjBrick = null;
      for (var b = 0; b < DIRS.length; b++) {
        var bdv = DELTA[DIRS[b]];
        if (cell(st, st.col + bdv[0], st.row + bdv[1]) === '#') { adjBrick = DIRS[b]; break; }
      }
      if (adjBrick) {
        // 必须在放之前确认有逃路（跑出爆炸范围）
        var bs = blast(st, st.col, st.row);
        var escapeDir = null;
        for (var e = 0; e < DIRS.length; e++) {
          var ed = DIRS[e];
          if (ed === adjBrick) continue;
          var edv = DELTA[ed];
          var ec = st.col + edv[0], er = st.row + edv[1];
          if (!canGo(st, ec, er)) continue;
          if (bs[ec + ',' + er]) {
            // 再往外一格看看
            var ec2 = ec + edv[0], er2 = er + edv[1];
            if (!canGo(st, ec2, er2) || bs[ec2 + ',' + er2]) continue;
          }
          escapeDir = ed;
          break;
        }
        if (escapeDir) {
          G.mode = 'bomb';
          G.fleeDir = escapeDir;
          return { dir: escapeDir, bomb: true };
        }
      }
    }

    // ── 优先级 4：朝最近的砖走
    if (!G.target) G.target = nearestBrick(st);
    if (G.target) {
      // 到达砖的邻格就清掉目标（下一拍会触发炸弹）
      var d2target = Math.abs(G.target.col - st.col) + Math.abs(G.target.row - st.row);
      if (d2target <= 1) { G.target = null; }

      if (G.target) {
        var step = stepSimple(st, G.target);
        if (step) { G.mode = 'walk'; G.prevDir = step; return { dir: step }; }
        // 这个目标走不到，换一个
        G.target = null;
      }
    }

    // ── 兜底：找一个不是「上一拍反向」的可走方向
    var backDir = G.prevDir ? OPP[G.prevDir] : null;
    for (var z = 0; z < DIRS.length; z++) {
      var zd = DIRS[z];
      if (zd === backDir) continue;
      var zdv = DELTA[zd];
      if (!canGo(st, st.col + zdv[0], st.row + zdv[1])) continue;
      G.prevDir = zd;
      return { dir: zd };
    }
    // 只剩反向
    for (var z2 = 0; z2 < DIRS.length; z2++) {
      var zd2 = DIRS[z2];
      var zdv2 = DELTA[zd2];
      if (canGo(st, st.col + zdv2[0], st.row + zdv2[1])) {
        G.prevDir = zd2;
        return { dir: zd2 };
      }
    }

    return null;
  };
})();
