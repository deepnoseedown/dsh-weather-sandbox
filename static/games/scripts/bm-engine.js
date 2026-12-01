// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-engine —— 炸弹人公共引擎层（纯函数，无状态）
// ============================================================
//  这一层不玩游戏、不做决定。它只回答事实问题：
//    这格能站吗？这格会被炸到吗？从 A 到 B 怎么走？站在 X 放雷能退到哪？
//
//  任何 bot 都直接拿来用，不要重写。改好一次，所有 bot 受益。
//  依赖：全局 window.BM
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };
  var R = 4;

  // ---- 读格子 ----
  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function brick(st, c, r) { return at(st, c, r) === '#'; }
  function outOfBounds(st, c, r) { return at(st, c, r) === ' '; }

  // ---- 火力（一定是数字）----
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    if (typeof st.power === 'number' && st.power > 0) return st.power;
    return 1;
  }
  function maxBombs(st) {
    if (typeof st.bombLimit === 'number' && st.bombLimit > 0) return st.bombLimit;
    if (Array.isArray(st.powers)) return st.powers.length > 0 ? 1 + st.powers.length : 1;
    return 1;
  }

  // ---- 爆区 ----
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
  function inDanger(st, c, r) { return !!danger(st)[c + ',' + r]; }
  function myDanger(st) { return inDanger(st, st.col, st.row); }

  // ---- 站在这格能炸到几块砖 ----
  function bricksAt(st, c, r) {
    var n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= fire(st); k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#') { n++; break; }
        if (ch === ' ' || ch === 'X' || ch === undefined) break;
      }
    }
    return n;
  }

  // ---- 逃生 ----
  // 站在 (c,r) 放雷后，能不能跑到安全处；能就返回第一个方向
  function escapeDir(st, c, r) {
    var forbid = {};
    var d0 = danger(st);
    for (var k0 in d0) forbid[k0] = 1;
    var mine = blast(st, c, r);
    for (var k1 in mine) forbid[k1] = 1;

    var q = [[c, r, null]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) {
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          if (stand(st, cc + DELTA[DIRS[i]][0], rr + DELTA[DIRS[i]][1])) exits++;
        }
        if (exits >= 1) return f;
      }
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  // 从当前位置逃离爆区
  function fleeDir(st) {
    var forbid = danger(st);
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }

  // ---- 寻路 ----
  function pathStep(st, tc, tr, opt) {
    opt = opt || {};
    var forbid = (opt.avoidDanger === false) ? {} : danger(st);
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key]) continue;
        var isT = (nc === tc && nr === tr);
        if (!stand(st, nc, nr)) continue;
        if (forbid[key] && !isT) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function pathLen(st, tc, tr) {
    var forbid = danger(st);
    if (st.col === tc && st.row === tr) return 0;
    var q = [[st.col, st.row, 0]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 800) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (cc === tc && rr === tr) return dd;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr) || forbid[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return Infinity;
  }

  // ---- 扫描 ----
  function findBricks(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '#') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function findEnemies(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        if (ch === 'b' || ch === 'o' || ch === 'E') out.push({ col: st.col - R + gx, row: st.row - R + gy, kind: ch });
      }
    }
    return out;
  }
  function findPickups(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }

  // ---- 安全下一步 ----
  function safeSteps(st) {
    var out = [];
    var ds = danger(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (stand(st, nc, nr) && !ds[nc + ',' + nr]) out.push(DIRS[i]);
    }
    return out;
  }

  window.BM = {
    DIRS: DIRS, DELTA: DELTA, OPP: OPP, R: R,
    at: at, stand: stand, brick: brick, outOfBounds: outOfBounds,
    fire: fire, maxBombs: maxBombs,
    blast: blast, danger: danger, inDanger: inDanger, myDanger: myDanger,
    bricksAt: bricksAt,
    escapeDir: escapeDir, fleeDir: fleeDir,
    pathStep: pathStep, pathLen: pathLen,
    findBricks: findBricks, findEnemies: findEnemies, findPickups: findPickups,
    safeSteps: safeSteps
  };
})();
