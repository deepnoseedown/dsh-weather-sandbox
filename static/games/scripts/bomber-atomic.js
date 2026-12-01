// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  炸弹人 · 原子招式表  v3
// ============================================================
//  五个原子：FLEE / WAIT / BREAK / KILL / FETCH，其余是走位。
//
//  ---- v1 → v2 → v3 的三次翻车 ----
//  v1：escapeDir 只看终点安全，路上穿爆区 → 放完雷自己炸死自己。
//  v2：改成「途经格也不能在爆区」→ 结果 1 格火力时，第一步必然在爆区，
//      BFS 一步都走不出去，escapeDir 永远返回 null，BREAK 永不触发，
//      实测 12 步 0 颗雷。
//  v3（本版）：理解了一件事 —— 撤离不是"不穿爆区"，而是"数步数跑出去"。
//      火力 1 格 → 退 1 步就出爆区（3 秒引信，533ms/步，够跑 5 步）。
//      所以：允许穿过爆区，但必须算出「第几步离开」，且 ≤ 安全步数。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  // 3 秒引信，一格 533ms → 最多 5 步。留余量按 3 步算。
  var SAFE_STEPS = 3;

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
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    return 1;
  }
  function bombLimit(st) {
    if (typeof st.bombLimit === 'number' && st.bombLimit > 0) return st.bombLimit;
    return 1;
  }

  function blastOf(st, c, r) {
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
  function dangerSet(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blastOf(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function hot(st, c, r) { return !!dangerSet(st)[c + ',' + r]; }

  function bricksAround(st, c, r) {
    var p = fire(st), n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, c + d[0] * k, r + d[1] * k);
        if (ch === '#') { n++; break; }
        if (ch === ' ' || ch === 'X') break;
      }
    }
    return n;
  }
  function enemiesAround(st, c, r) {
    var p = fire(st), n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, c + d[0] * k, r + d[1] * k);
        if (ch === 'b' || ch === 'o' || ch === 'E') { n++; break; }
        if (ch === '#' || ch === ' ' || ch === 'X') break;
      }
    }
    return n;
  }

  // ===== v3：允许穿爆区，但必须在 SAFE_STEPS 步内出去，且落点有出口 =====
  function escapeDir(st, c, r) {
    var forbid = dangerSet(st);
    var mine = blastOf(st, c, r);
    for (var k in mine) forbid[k] = 1;

    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 500) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        // 落点得有出口（避免退进死角）
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (stand(st, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (exits >= 1) return f;
      }
      if (dd >= SAFE_STEPS) continue;   // 超过安全步数就不再深入
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return null;
  }

  function stepTo(st, tc, tr, avoidHot) {
    if (avoidHot === undefined) avoidHot = true;
    var forbid = avoidHot ? dangerSet(st) : {};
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
        if (seen[key] || !stand(st, nc, nr)) continue;
        if (forbid[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
  }
  function distTo(st, tc, tr) {
    var forbid = dangerSet(st);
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

  function FLEE(st) {
    if (!hot(st, st.col, st.row)) return null;
    var forbid = dangerSet(st);
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (f && !forbid[cc + ',' + rr]) return { dir: f, skill: 'FLEE' };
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

  function WAIT(st) {
    if (!(st.bombs && st.bombs.length)) return null;
    var ds = dangerSet(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var nc = st.col + d[0], nr = st.row + d[1];
      if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i], skill: 'WAIT' };
    }
    return { dir: null, skill: 'WAIT' };
  }

  function BREAK(st) {
    if (st.bombs && st.bombs.length >= bombLimit(st)) return null;
    if (bricksAround(st, st.col, st.row) === 0) return null;
    var esc = escapeDir(st, st.col, st.row);
    if (!esc) return null;
    return { dir: esc, bomb: true, skill: 'BREAK' };
  }

  function KILL(st) {
    if (st.bombs && st.bombs.length >= bombLimit(st)) return null;
    if (enemiesAround(st, st.col, st.row) === 0) return null;
    var esc = escapeDir(st, st.col, st.row);
    if (!esc) return null;
    return { dir: esc, bomb: true, skill: 'KILL' };
  }

  function FETCH(st) {
    var targets = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') targets.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    if (st.door && st.door.revealed) targets.push({ col: st.door.col, row: st.door.row });
    if (!targets.length) return null;
    var best = null, bestD = Infinity;
    for (var i = 0; i < targets.length; i++) {
      var dd = distTo(st, targets[i].col, targets[i].row);
      if (dd < bestD) { bestD = dd; best = targets[i]; }
    }
    if (!best || bestD === Infinity) return null;
    var dir = stepTo(st, best.col, best.row);
    if (dir) return { dir: dir, skill: 'FETCH' };
    return null;
  }

  function ADVANCE(st, wantBrick) {
    if (st.bombs && st.bombs.length) return null;
    var best = null, bestD = Infinity;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        var c = st.col - R + gx, r = st.row - R + gy;
        if (wantBrick) { if (ch !== '#') continue; }
        else { if (!(ch === 'b' || ch === 'o' || ch === 'E')) continue; }
        for (var a = 0; a < 4; a++) {
          var d = DELTA[DIRS[a]];
          var tc = c + d[0], tr = r + d[1];
          if (!stand(st, tc, tr)) continue;
          if (!escapeDir(st, tc, tr)) continue;
          var dd = distTo(st, tc, tr);
          if (dd < bestD) { bestD = dd; best = { col: tc, row: tr }; }
        }
      }
    }
    if (!best) return null;
    if (best.col === st.col && best.row === st.row) return null;
    var dir = stepTo(st, best.col, best.row);
    if (dir) return { dir: dir, skill: wantBrick ? 'SEEK-BRICK' : 'SEEK-ENEMY' };
    return null;
  }

  var lastSkill = '';
  var log = [];

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;

    var seq = [FLEE, WAIT, KILL, BREAK, FETCH,
      function (s) { return ADVANCE(s, false); },
      function (s) { return ADVANCE(s, true); },
      function (s) {
        var ds = dangerSet(s);
        for (var i = 0; i < 4; i++) {
          var d = DELTA[DIRS[i]];
          var nc = s.col + d[0], nr = s.row + d[1];
          if (stand(s, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i], skill: 'WALK' };
        }
        return null;
      }];

    for (var i = 0; i < seq.length; i++) {
      var act = seq[i](st);
      if (act && act.dir) {
        if (act.skill !== lastSkill) {
          lastSkill = act.skill;
          log.push(act.skill);
          if (log.length > 24) log.shift();
        }
        return { dir: act.dir, bomb: !!act.bomb };
      }
      if (act && act.skill === 'WAIT' && act.dir === null) return null;
    }
    return null;
  };

  window.__bomberSkillLog = function () { return log.slice(); };
})();
