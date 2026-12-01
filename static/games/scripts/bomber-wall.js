// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// 拆墙 第 3 版。上一版一颗雷不放，原因是逻辑绕太远。
// 这一版回到最笨的做法：
//   A. 脚下四邻有砖 → 原地放雷 + 立刻退（能退就炸，退不了就换方向找）
//   B. 脚下没有 → 往最近的砖走
//   C. 在雷区 → 逃
// 就这么三条。不多做。

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var R = 4;

  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function canStand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }

  // 火力（数字）
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    if (Array.isArray(st.powers) && st.powers.length) return 2;   // 有道具就当火力 2
    return 1;
  }

  // 某格放雷的爆区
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

  function inDanger(st, c, r) {
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blast(st, b.col, b.row);
      if (m[c + ',' + r]) return true;
    }
    return false;
  }

  // 站在 (c,r) 放雷后能不能跑出去
  function canEscape(st, c, r) {
    var forbid = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blast(st, b.col, b.row);
      for (var k in m) forbid[k] = 1;
    }
    var mine = blast(st, c, r);
    for (var k2 in mine) forbid[k2] = 1;

    var q = [[c, r, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (dd > 0 && !forbid[cc + ',' + rr]) {
        var exits = 0;
        for (var j = 0; j < 4; j++) {
          if (canStand(st, cc + DELTA[DIRS[j]][0], rr + DELTA[DIRS[j]][1])) exits++;
        }
        if (exits >= 1) return true;
      }
      for (var n = 0; n < 4; n++) {
        var d2 = DELTA[DIRS[n]];
        var nc = cc + d2[0], nr = rr + d2[1], key = nc + ',' + nr;
        if (seen[key] || !canStand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return false;
  }

  // 逃的方向
  function fleeDir(st, c, r) {
    var forbid = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blast(st, b.col, b.row);
      for (var k in m) forbid[k] = 1;
    }
    var q = [[c, r, null]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (!forbid[cc + ',' + rr]) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !canStand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  // 往目标格走一步（BFS，避开爆区）
  function stepToward(st, tc, tr) {
    var forbid = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blast(st, b.col, b.row);
      for (var k in m) forbid[k] = 1;
    }
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !canStand(st, nc, nr)) continue;
        if (forbid[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  var cool = 0;

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (cool > 0) cool--;
    var sc = st.col, sr = st.row;

    // C. 在雷区 → 跑
    if (inDanger(st, sc, sr)) {
      var fd = fleeDir(st, sc, sr);
      if (fd) return { dir: fd };
      return null;
    }

    // 场上还有雷 → 不退不放，往安全处走
    if ((st.bombs || []).length > 0) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = sc + d[0], nr = sr + d[1];
        if (canStand(st, nc, nr) && !inDanger(st, nc, nr)) return { dir: DIRS[i] };
      }
      return null;
    }

    // A. 脚下四邻有砖 → 炸
    var hasBrick = false;
    for (var b = 0; b < 4; b++) {
      var db = DELTA[DIRS[b]];
      if (at(st, sc + db[0], sr + db[1]) === '#') { hasBrick = true; break; }
    }
    if (hasBrick && cool === 0) {
      var fd2 = fleeDir(st, sc, sr);
      if (fd2) { cool = 6; return { dir: fd2, bomb: true }; }
    }

    // B. 走向最近的砖（相邻可站的格子）
    var bestD = null, bestLen = 1e9;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] !== '#') continue;
        var bc = sc - R + gx, br = sr - R + gy;
        for (var a = 0; a < 4; a++) {
          var da = DELTA[DIRS[a]];
          var tc = bc + da[0], tr = br + da[1];
          if (!canStand(st, tc, tr)) continue;
          if (!canEscape(st, tc, tr)) continue;
          var dd = Math.abs(tc - sc) + Math.abs(tr - sr);
          if (dd < bestLen) { bestLen = dd; bestD = { c: tc, r: tr }; }
        }
      }
    }
    if (bestD) {
      if (bestD.c === sc && bestD.r === sr) return null;   // 应该被 A 抓到
      var sdir = stepToward(st, bestD.c, bestD.r);
      if (sdir) return { dir: sdir };
    }

    // 实在没砖：安全方向随便走
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      var nz = sc + dz[0], nrz = sr + dz[1];
      if (canStand(st, nz, nrz) && !inDanger(st, nz, nrz)) return { dir: DIRS[z] };
    }
    return null;
  };
})();
