// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  实验 03：两个碱基 + 撤离约束 + 目标
// ============================================================
//  实验 01：僵住（3,5），撤离判定只看一步。
//  实验 02：不死了，但也不炸了 —— 在 (5,5)↔(6,5) 横跳。
//            原因：身边没砖（brickNear 全 false），就一直走，
//            而"走"没有目标，只在两个格子间来回。
//
//  结论：MOVE + BOMB 两个碱基「动作」够了，但**缺一个选择器**。
//        动作本身不含"往哪去"，那是目标层的事。
//
//  实验 03 加入第三层（不是碱基，是选择）：
//        TARGET(st) → 一个坐标。没有目标，走就是在原地画圈。
//
//  目标优先级（这层才该由 AI 定）：
//        道具 > 砖 > 敌人 > 门
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;
  var SAFE_BUDGET = 2;

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function walk(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(st) {
    var v = st.fire;
    if (typeof v === 'number' && v > 0) return v;
    return 1;
  }
  function blast(st, c, r) {
    var p = fire(st);
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function danger(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blast(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function escapePlan(st, c, r) {
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (walk(st, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (exits >= 1 && dd <= SAFE_BUDGET) return { dir: f, steps: dd };
      }
      if (dd >= SAFE_BUDGET) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !walk(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return null;
  }

  function brickNear(st) {
    var p = fire(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, st.col + d[0] * k, st.row + d[1] * k);
        if (ch === '#') return true;
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return false;
  }

  // ==== BFS：到目标的第一步 ====
  function stepTo(st, tc, tr) {
    var ds = danger(st);
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 600) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !walk(st, nc, nr)) continue;
        if (ds[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function distTo(st, tc, tr) {
    var ds = danger(st);
    if (st.col === tc && st.row === tr) return 0;
    var q = [[st.col, st.row, 0]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 600) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (cc === tc && rr === tr) return dd;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !walk(st, nc, nr) || ds[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return Infinity;
  }

  // ==== 选择器：挑一个目标 ====
  function pickTarget(st) {
    var cands = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        var c = st.col - R + gx, r = st.row - R + gy;
        var pri = -1;
        if (ch === '+') pri = 100;
        else if (ch === '#') pri = 60;
        else if (ch === 'b' || ch === 'o' || ch === 'E') pri = 40;
        else if (ch === 'D') pri = 20;
        if (pri < 0) continue;

        // 砖和敌人：要走到它旁边的可站格
        if (ch === '#' || ch === 'b' || ch === 'o' || ch === 'E') {
          for (var a = 0; a < 4; a++) {
            var d = DELTA[DIRS[a]];
            var tc = c + d[0], tr = r + d[1];
            if (!walk(st, tc, tr)) continue;
            if (!escapePlan(st, tc, tr)) continue;
            var dd = distTo(st, tc, tr);
            if (dd === Infinity) continue;
            cands.push({ col: tc, row: tr, score: pri * 100 - dd * 10 });
          }
        } else {
          var dd2 = distTo(st, c, r);
          if (dd2 === Infinity) continue;
          cands.push({ col: c, row: r, score: pri * 100 - dd2 * 10 });
        }
      }
    }
    if (!cands.length) return null;
    cands.sort(function (a, b) { return b.score - a.score; });
    return cands[0];
  }

  var bombCd = 0;
  var lastTarget = null;
  var stuckCount = 0;
  var lastPos = '';

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    if (lastPos === me) stuckCount++; else stuckCount = 0;
    lastPos = me;

    var ds = danger(st);

    // 1. 逃生
    if (ds[me]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (walk(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i] };
      }
      for (var j = 0; j < 4; j++) {
        var d2 = DELTA[DIRS[j]];
        if (walk(st, st.col + d2[0], st.row + d2[1])) return { dir: DIRS[j] };
      }
      return { dir: 'down' };
    }

    // 2. 有雷 → 只走，往目标方向
    if ((st.bombs || []).length > 0) {
      var tg = pickTarget(st);
      if (tg) {
        var s1 = stepTo(st, tg.col, tg.row);
        if (s1) return { dir: s1 };
      }
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (walk(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    // 3. 身边有砖 + 能撤 → 炸
    if (bombCd === 0 && brickNear(st)) {
      var plan = escapePlan(st, st.col, st.row);
      if (plan) { bombCd = 4; return { dir: plan.dir, bomb: true }; }
    }

    // 4. 朝目标走
    var tgt = pickTarget(st);
    if (tgt) {
      if (tgt.col === st.col && tgt.row === st.row) return { dir: 'down' };
      var s2 = stepTo(st, tgt.col, tgt.row);
      if (s2) { lastTarget = tgt; return { dir: s2 }; }
    }

    // 5. 兜底
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      var nz = st.col + dz[0], nrz = st.row + dz[1];
      if (walk(st, nz, nrz) && !ds[nz + ',' + nrz]) return { dir: DIRS[z] };
    }
    return { dir: 'down' };
  };
})();
