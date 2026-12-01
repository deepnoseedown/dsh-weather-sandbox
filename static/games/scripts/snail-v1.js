// snail-v1.js — 我的第一版
// 核心改动：
//   1. 用 st.canGo / st.around 判断可走性（不再自己解析 grid）
//   2. 方向锁定：同一方向走满 3 拍才换（治横跳）
//   3. 优先级：逃命 > 吃道具 > 贴敌放雷 > 拆砖 > 追敌 > 兜底
//   4. 放雷前必须确认有退路（用 canGo 判断，不用 grid）

(function () {
  var DELTA = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  var DIRS = ['right','down','left','up'];

  // ===== 可走性：直接信 st.canGo =====
  function canWalk(st, dir) {
    return st.canGo && st.canGo.indexOf(dir) !== -1;
  }

  // ===== 爆炸范围（只用来判断"我会不会死"）=====
  function blastSet(st, c, r) {
    var p = (typeof st.fire === 'number' && st.fire > 0) ? st.fire : 1;
    var s = {}; s[c+','+r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        s[(c+d[0]*k)+','+(r+d[1]*k)] = 1;
      }
    }
    return s;
  }

  // 场上所有危险格
  function dangerSet(st) {
    var a = {};
    (st.bombs||[]).forEach(function(b){
      var bl = blastSet(st, b.col, b.row);
      for (var k in bl) a[k] = 1;
    });
    return a;
  }

  // ===== 方向锁定（治横跳）=====
  var lockDir = null;
  var lockCount = 0;
  var bombCd = 0;
  var lastBombCell = null;

  // ===== 主决策 =====
  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    var ds = dangerSet(st);

    // ---- P0: 我在爆炸范围内 → 逃 ----
    if (ds[me] || st.inDanger) {
      // 找一条能走且不在危险区的路
      var safe = null;
      for (var i = 0; i < 4; i++) {
        var d = DIRS[i];
        var nc = st.col + DELTA[d][0], nr = st.row + DELTA[d][1];
        if (canWalk(st, d) && !ds[nc+','+nr]) { safe = d; break; }
      }
      if (safe) { lockDir = safe; lockCount = 0; return { dir: safe }; }
      // 全堵 → 随便走
      for (var j = 0; j < 4; j++) {
        if (canWalk(st, DIRS[j])) { lockDir = DIRS[j]; lockCount = 0; return { dir: DIRS[j] }; }
      }
      return { dir: 'down' };
    }

    // ---- P1: 场上有雷 → 远离雷 ----
    if ((st.bombs||[]).length > 0) {
      var away = null;
      for (var a = 0; a < 4; a++) {
        var da = DIRS[a];
        var na = st.col + DELTA[da][0], nra = st.row + DELTA[da][1];
        if (canWalk(st, da) && !ds[na+','+nra]) { away = da; break; }
      }
      if (away) { lockDir = away; lockCount = 0; return { dir: away }; }
      // 走不动就停
      return null;
    }

    // ---- P2: 吃道具（优先，永久变强）----
    var pk = null, pkd = 999;
    if (st.powerUp && typeof st.powerUp.col === 'number') {
      var pd = Math.abs(st.powerUp.col - st.col) + Math.abs(st.powerUp.row - st.row);
      if (pd > 0 && pd < 8) { pk = st.powerUp; pkd = pd; }
    }
    // 也在 grid 里找 '+'
    if (st.grid) {
      for (var gy = 0; gy < st.grid.length; gy++) {
        for (var gx = 0; gx < st.grid[gy].length; gx++) {
          if (st.grid[gy][gx] === '+') {
            var cc = st.col - 4 + gx, rr = st.row - 4 + gy;
            if (cc === st.col && rr === st.row) continue;
            var d2 = Math.abs(cc - st.col) + Math.abs(rr - st.row);
            if (d2 < pkd) { pk = {col:cc, row:rr}; pkd = d2; }
          }
        }
      }
    }
    if (pk) {
      // BFS 找第一步
      var step = bfsFirst(st, pk.col, pk.row);
      if (step) { lockDir = step; lockCount = 0; return { dir: step }; }
    }

    // ---- P3: 贴敌放雷（核心得分手段）----
    var enemies = st.enemies || [];
    if (bombCd === 0 && me !== lastBombCell) {
      for (var ei = 0; ei < enemies.length; ei++) {
        var e = enemies[ei];
        var ed = Math.abs(e.col - st.col) + Math.abs(e.row - st.row);
        if (ed <= 2) {
          // 敌人够近 → 放雷，然后跑
          var flee = findFlee(st, st.col, st.row);
          if (flee) {
            bombCd = 5;
            lastBombCell = me;
            lockDir = flee; lockCount = 0;
            return { dir: flee, bomb: true };
          }
        }
      }
    }

    // ---- P4: 拆砖（给分 + 开路）----
    if (bombCd === 0 && me !== lastBombCell) {
      // 四个方向有没有砖
      var hasBrick = false;
      for (var b = 0; b < 4; b++) {
        var db = DELTA[DIRS[b]];
        var ch = st.around ? st.around[DIRS[b]] : null;
        if (ch === '砖') { hasBrick = true; break; }
      }
      if (hasBrick) {
        var flee2 = findFlee(st, st.col, st.row);
        if (flee2) {
          bombCd = 5;
          lastBombCell = me;
          lockDir = flee2; lockCount = 0;
          return { dir: flee2, bomb: true };
        }
      }
    }

    // ---- P5: 追最近敌人 ----
    if (enemies.length > 0) {
      var tgt = null, td = 999;
      for (var ti = 0; ti < enemies.length; ti++) {
        var e2 = enemies[ti];
        var d3 = Math.abs(e2.col - st.col) + Math.abs(e2.row - st.row);
        if (d3 < td) { td = d3; tgt = e2; }
      }
      if (tgt && td > 0 && td < 6) {
        var step2 = bfsFirst(st, tgt.col, tgt.row);
        if (step2) { lockDir = step2; lockCount = 0; return { dir: step2 }; }
      }
    }

    // ---- P6: 兜底——沿锁定方向走 ----
    if (lockDir && lockCount < 3 && canWalk(st, lockDir)) {
      lockCount++;
      return { dir: lockDir };
    }

    // 换一个方向
    for (var f = 0; f < 4; f++) {
      var df = DIRS[f];
      if (canWalk(st, df)) { lockDir = df; lockCount = 0; return { dir: df }; }
    }
    return { dir: 'down' };
  };

  // ===== BFS 第一步 =====
  function bfsFirst(st, tc, tr) {
    var q = [[st.col, st.row, null]];
    var seen = {}; seen[st.col+','+st.row] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++];
      var cc = cur[0], rr = cur[1], first = cur[2];
      if (cc === tc && rr === tr) return first;
      for (var n = 0; n < 4; n++) {
        var d = DIRS[n];
        var nc = cc + DELTA[d][0], nr = rr + DELTA[d][1];
        var key = nc+','+nr;
        if (seen[key]) continue;
        if (!canWalkFrom(st, cc, rr, d)) continue;
        seen[key] = 1;
        q.push([nc, nr, first || d]);
      }
    }
    return null;
  }

  // 从 (c,r) 朝 dir 能不能走
  function canWalkFrom(st, c, r, dir) {
    // 用 grid 判断目标格是否可站
    var nc = c + DELTA[dir][0], nr = r + DELTA[dir][1];
    if (st.grid) {
      var gx = nc - (st.col - 4), gy = nr - (st.row - 4);
      if (gx >= 0 && gx < 9 && gy >= 0 && gy < st.grid.length && st.grid[gy]) {
        var ch = st.grid[gy][gx];
        if (ch === '.' || ch === '+' || ch === 'D') return true;
        return false;
      }
    }
    // fallback: 用 around（只对当前格有效）
    if (c === st.col && r === st.row) return canWalk(st, dir);
    return true; // 远处格子信不过，乐观假设
  }

  // ===== 找退路 =====
  function findFlee(st, c, r) {
    var ds = dangerSet(st);
    var mine = blastSet(st, c, r);
    for (var k in mine) ds[k] = 1;
    // 找不在危险区、且能走的邻居
    var best = null, bestD = -1;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i];
      var nc = c + DELTA[d][0], nr = r + DELTA[d][1];
      var key = nc+','+nr;
      if (!ds[key] && canWalkFrom(st, c, r, d)) {
        var dist = Math.abs(nc-c) + Math.abs(nr-r);
        if (dist > bestD) { bestD = dist; best = d; }
      }
    }
    return best;
  }

  window.__bmStats = function() { return { version: 'snail-v1' }; };
})();
