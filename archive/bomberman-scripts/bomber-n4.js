// bomber-n4 —— 核心思路大改
//
// 之前三代（v7 → n1 → n2 → n3）都在「省着炸」：
//   只在砖贴脸时才炸，炸完就绕路，尽量避开敌人。
// 但实际规则是：砖里有道具，捡到是永久变强（炸弹数 / 火力）。
// 也就是说「省雷」= 「永远 1 颗雷、火力 2」= 越玩越打不动。
//
// n4 的策略反转：
//   1) 砖是资源，不是障碍。眼睛盯着「砖」，不是「敌人」
//   2) 爆区里砖越多 → 越该炸（不是越少越该炸）
//   3) 道具 '+' 优先级最高 —— 看得见就去吃
//   4) 炸弹数用满：只要身上没有雷，且能安全炸，就炸
//   5) 门只在「敌人清空」或「时间不够」时才去找

(function () {
  var R = 4;
  var DIRS = ['right', 'down', 'left', 'up'];
  var OPP = { right: 'left', left: 'right', up: 'down', down: 'up' };
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var WORLD = {};
  var BLOWN = {};
  var ACTS = [];
  var ST = { lastPos: '', stuck: 0, hist: [], bombCd: 0, lastDir: null, forceRoam: 0, bombMemo: {} };

  function merge(st) {
    for (var gy = 0; gy < st.grid.length; gy++) {
      var row = st.grid[gy];
      for (var gx = 0; gx < row.length; gx++) {
        var c = row[gx];
        if (!c || c === ' ') continue;
        var col = st.col - R + gx, r = st.row - R + gy;
        if (c === '*') c = '.';
        if (c === 'b' || c === 'o' || c === 'E') c = '.';
        WORLD[col + ',' + r] = c;
        delete BLOWN[col + ',' + r];
      }
    }
  }
  function wch(c, r) {
    var k = c + ',' + r;
    if (BLOWN[k]) return '.';
    return (k in WORLD) ? WORLD[k] : '?';
  }
  function wwalk(c, r) {
    var ch = wch(c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function wbrick(c, r) { return wch(c, r) === '#'; }
  function free(c, r) {
    var n = 0;
    for (var i = 0; i < 4; i++) { var d = DELTA[DIRS[i]]; if (wwalk(c + d[0], r + d[1])) n++; }
    return n;
  }

  // 真砖（用 WORLD 原始值，绕过 BLOWN），一格只算一次
  function rawBrick(c, r) { return WORLD[c + ',' + r] === '#'; }

  // 从 (c,r) 放雷，能炸开几块砖
  function bricksHit(c, r) {
    var n = 0, cells = [];
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = WORLD[nc + ',' + nr];
        if (ch === '#') { n++; cells.push(nc + ',' + nr); break; }
        if (ch === undefined || ch === '?') break;   // 未知，保守算没有
        if (ch === 'X') break;
      }
    }
    return { n: n, cells: cells };
  }

  function blastOf(c, r) {
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = wch(nc, nr);
        if (ch === '#' || ch === '?') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function dangerSet(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var b = st.bombs[i];
      var m = blastOf(b.col, b.row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function inDanger(st, c, r) {
    var ds = dangerSet(st);
    return !!ds[c + ',' + r];
  }

  function findPath(st, tc, tr, opt) {
    opt = opt || {};
    var minFree = opt.minFree || 0;
    var avoid = opt.avoidDanger !== false ? dangerSet(st) : {};
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 3000) {
      var cur = q[h++], c = cur[0], r = cur[1], f = cur[2];
      if (c === tc && r === tr) return f;
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = c + d[0], nr = r + d[1], k = nc + ',' + nr;
        if (seen[k]) continue;
        var isT = (nc === tc && nr === tr);
        if (!isT) {
          if (!wwalk(nc, nr)) continue;
          if (minFree && free(nc, nr) < minFree) continue;
        } else if (wbrick(nc, nr)) continue;
        if (avoid[k] && !isT) continue;
        seen[k] = 1;
        q.push([nc, nr, f || DIRS[i]]);
      }
    }
    return null;
  }

  function enemyBlock(st, enemies) {
    var a = {};
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      a[e.col + ',' + e.row] = 1;
      for (var j = 0; j < 4; j++) {
        var d = DELTA[DIRS[j]];
        var nc = e.col + d[0], nr = e.row + d[1];
        if (wwalk(nc, nr)) a[nc + ',' + nr] = 1;
      }
    }
    return a;
  }

  function escapeDir(st, avoid, exitReq) {
    if (exitReq === undefined) exitReq = 1;
    avoid = avoid || {};
    var ds = dangerSet(st);
    var mine = blastOf(st.col, st.row);
    for (var k in mine) ds[k] = 1;
    var q = [[st.col, st.row, 0, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0, bestLoose = null, bestAny = null;
    while (h < q.length && h < 500) {
      var cur = q[h++], c = cur[0], r = cur[1], dist = cur[2], f = cur[3];
      var key = c + ',' + r;
      if (dist > 0 && !ds[key] && !avoid[key]) {
        var fr = free(c, r);
        if (fr >= exitReq) return f;
        if (fr >= 1 && !bestLoose) bestLoose = f;
        if (!bestAny) bestAny = f;
      }
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = c + d[0], nr = r + d[1], kk = nc + ',' + nr;
        if (seen[kk] || !wwalk(nc, nr)) continue;
        if (avoid[kk] && dist === 0) continue;
        seen[kk] = 1;
        q.push([nc, nr, dist + 1, f || DIRS[i]]);
      }
    }
    return bestLoose || bestAny;
  }

  function enemiesNow(st) {
    var list = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      var row = st.grid[gy];
      for (var gx = 0; gx < row.length; gx++) {
        var c = row[gx];
        if (c === 'b' || c === 'o' || c === 'E') list.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return list;
  }
  function pickupsNow(st) {
    var list = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      var row = st.grid[gy];
      for (var gx = 0; gx < row.length; gx++) {
        if (row[gx] === '+') list.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return list;
  }

  function markBlown(c, r) {
    var m = blastOf(c, r);
    for (var k in m) BLOWN[k] = 1;
  }

  // 放雷 + 撤退方向（失败返回 null）
  function safeToBomb(st, enemies) {
    var avoid = enemyBlock(st, enemies);
    var esc = escapeDir(st, avoid, 2);
    if (esc) return esc;
    return escapeDir(st, avoid, 1);
  }

  window.__bomberDecide = function (st) {
    if (!st || !st.grid || !st.grid.length) return null;
    merge(st);

    var me = st.col + ',' + st.row;
    if (ST.lastPos === me) ST.stuck++;
    else { ST.stuck = 0; ST.hist.push(me); if (ST.hist.length > 5) ST.hist.shift(); }
    ST.lastPos = me;
    if (ST.hist.length >= 4) {
      var u = {};
      for (var i = 0; i < ST.hist.length; i++) u[ST.hist[i]] = 1;
      if (Object.keys(u).length <= 2) ST.stuck = Math.max(ST.stuck, 4);
    }
    if (ST.bombCd > 0) ST.bombCd--;
    if (ST.forceRoam > 0) ST.forceRoam--;

    var enemies = enemiesNow(st);
    var pickups = pickupsNow(st);
    var hasBombs = (st.bombs || []).length > 0;
    var timeLeft = (st.time !== undefined) ? st.time : 999;

    function act(a) {
      var sig = st.col + ',' + st.row + ',' + (a.dir || '') + ',' + (a.bomb ? 1 : 0);
      ACTS.push(sig);
      if (ACTS.length > 6) ACTS.shift();
      var cnt = {};
      for (var j = 0; j < ACTS.length; j++) cnt[ACTS[j]] = (cnt[ACTS[j]] || 0) + 1;
      for (var kk in cnt) {
        if (cnt[kk] >= 4) { ST.forceRoam = 10; ACTS = []; break; }
      }
      if (a.dir) ST.lastDir = a.dir;
      if (a.bomb) ST.bombMemo[me] = (ST.bombMemo[me] || 0) + 1;
      return a;
    }

    // ===== 放雷决策：标准改成「能炸到砖就炸」 =====
    function tryBomb(forceTarget) {
      if (hasBombs || ST.bombCd !== 0) return null;
      if ((ST.bombMemo[me] || 0) >= 4) return null;
      var hit = bricksHit(st.col, st.row);
      var enemyNear = false;
      for (var i = 0; i < enemies.length; i++) {
        var d = Math.abs(enemies[i].col - st.col) + Math.abs(enemies[i].row - st.row);
        if (d <= 2) enemyNear = true;
      }
      if (hit.n === 0 && !enemyNear && !forceTarget) return null;
      var esc = safeToBomb(st, enemies);
      if (!esc) return null;
      ST.bombCd = 5;
      markBlown(st.col, st.row);
      return act({ dir: esc, bomb: true });
    }

    // ---- S0 保命 ----
    if (inDanger(st, st.col, st.row)) {
      var ed = escapeDir(st, enemyBlock(st, enemies), 2);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, enemyBlock(st, enemies), 1);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, {}, 0);
      if (ed) return act({ dir: ed });
    }

    // ---- S1 敌人贴身：先撤，撤不掉就拼一雷 ----
    for (var t0 = 0; t0 < enemies.length; t0++) {
      var e0 = enemies[t0];
      var md0 = Math.abs(e0.col - st.col) + Math.abs(e0.row - st.row);
      if (md0 <= 1) {
        var blk = enemyBlock(st, enemies);
        var bestD = null, bestS = -1e9;
        for (var z0 = 0; z0 < 4; z0++) {
          var dv0 = DELTA[DIRS[z0]];
          var nc0 = st.col + dv0[0], nr0 = st.row + dv0[1];
          if (!wwalk(nc0, nr0) || blk[nc0 + ',' + nr0]) continue;
          if (inDanger(st, nc0, nr0)) continue;
          var s0 = free(nc0, nr0) * 10 - (Math.abs(e0.col - nc0) + Math.abs(e0.row - nr0));
          if (s0 > bestS) { bestS = s0; bestD = DIRS[z0]; }
        }
        if (bestD) return act({ dir: bestD });
        var bpe = tryBomb(true);
        if (bpe) return bpe;
        var escE = safeToBomb(st, enemies);
        if (escE) return act({ dir: escE, bomb: true });
      }
    }

    // ---- S2 站着的这格能炸到砖 → 立刻炸（n4 的核心）----
    // 加了条件：只有「炸完不会掉进只剩一条路的死角」才炸
    if (!hasBombs && ST.bombCd === 0) {
      var here = bricksHit(st.col, st.row);
      if (here.n > 0) {
        var escS = safeToBomb(st, enemies);
        if (escS) { ST.bombCd = 5; markBlown(st.col, st.row); return act({ dir: escS, bomb: true }); }
      }
    }

    // ---- S3 道具：看得见就去吃 ----
    if (pickups.length) {
      var tgtP = null, bestPD = 1e9;
      for (var pi = 0; pi < pickups.length; pi++) {
        var dpp = Math.abs(pickups[pi].col - st.col) + Math.abs(pickups[pi].row - st.row);
        if (dpp < bestPD) { bestPD = dpp; tgtP = pickups[pi]; }
      }
      if (tgtP) {
        var ppP = findPath(st, tgtP.col, tgtP.row, { minFree: 0 });
        if (ppP) return act({ dir: ppP });
      }
    }

    // ---- S4 找砖：找「站上去能炸最多砖」的点，走过去 ----
    if (!hasBombs && ST.bombCd === 0) {
      var bestCell = null, bestVal = -1e9;
      for (var key in WORLD) {
        if (WORLD[key] !== '.') continue;
        var p = key.split(','), bc = +p[0], br = +p[1];
        var dMe = Math.abs(bc - st.col) + Math.abs(br - st.row);
        if (dMe === 0 || dMe > 9) continue;
        var bh = bricksHit(bc, br);
        if (bh.n === 0) continue;
        if ((ST.bombMemo[key] || 0) >= 4) continue;
        // 砖越多越好，路越近越好
        var val = bh.n * 10 - dMe * 2;
        if (val > bestVal) { bestVal = val; bestCell = { col: bc, row: br }; }
      }
      // 自己脚下也算
      var hereH = bricksHit(st.col, st.row);
      if (hereH.n > 0) {
        var vHere = hereH.n * 10;
        if (vHere > bestVal) bestCell = null;
      }
      if (bestCell) {
        var pb = findPath(st, bestCell.col, bestCell.row, { minFree: 0 });
        if (pb) return act({ dir: pb });
      }
    }

    // ---- S5 只有没砖可炸了，才去骚扰敌人 ----
    if (enemies.length) {
      var tgt = null, bestD = 1e9;
      for (var k2 = 0; k2 < enemies.length; k2++) {
        var d2 = Math.abs(enemies[k2].col - st.col) + Math.abs(enemies[k2].row - st.row);
        if (d2 < bestD) { bestD = d2; tgt = enemies[k2]; }
      }
      if (tgt) {
        var blk3 = enemyBlock(st, enemies);
        var cand = [];
        for (var q = 0; q < 4; q++) {
          var dvq = DELTA[DIRS[q]];
          var ac = tgt.col + dvq[0], ar = tgt.row + dvq[1];
          if (!wwalk(ac, ar) || blk3[ac + ',' + ar]) continue;
          cand.push({ col: ac, row: ar, d: Math.abs(ac - st.col) + Math.abs(ar - st.row) });
        }
        cand.sort(function (a, b) { return a.d - b.d; });
        for (var ci = 0; ci < cand.length; ci++) {
          var pp = findPath(st, cand[ci].col, cand[ci].row, { minFree: 0 });
          if (pp) return act({ dir: pp });
        }
      }
    }

    // ---- S6 门 ----
    if (st.door && (enemies.length === 0 || timeLeft < 40)) {
      var pd = findPath(st, st.door.col, st.door.row, { minFree: 0 });
      if (pd) return act({ dir: pd });
      // 门还没开，往门的方向炸
      if (!hasBombs) {
        var dd = Math.abs(st.door.col - st.col) + Math.abs(st.door.row - st.row);
        if (dd <= 3) {
          var escD = safeToBomb(st, enemies);
          if (escD) { ST.bombCd = 5; markBlown(st.col, st.row); return act({ dir: escD, bomb: true }); }
        }
      }
    }

    // ---- S7 兜底：往未知走，绝不停 ----
    var fbDir = null, fbSc = -1e9;
    for (var z = 0; z < 4; z++) {
      var dvz = DELTA[DIRS[z]];
      var nz = st.col + dvz[0], nrz = st.row + dvz[1];
      if (!wwalk(nz, nrz) || inDanger(st, nz, nrz)) continue;
      var scz = free(nz, nrz) - (ST.lastDir && DIRS[z] === OPP[ST.lastDir] ? 5 : 0);
      if (scz > fbSc) { fbSc = scz; fbDir = DIRS[z]; }
    }
    if (fbDir) return act({ dir: fbDir });
    for (var z3 = 0; z3 < 4; z3++) {
      var dvz3 = DELTA[DIRS[z3]];
      if (wwalk(st.col + dvz3[0], st.row + dvz3[1])) return act({ dir: DIRS[z3] });
    }
    return act({ dir: ST.lastDir && OPP[ST.lastDir] ? OPP[ST.lastDir] : 'down' });
  };
})();
