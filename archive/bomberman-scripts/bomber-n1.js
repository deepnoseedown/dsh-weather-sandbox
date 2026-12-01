// bomber-n1 —— 在 v7-loop 的基础上改
//
// v7 的漏洞：S2 猎杀时「放雷 + 往 escapeDir 跑」，
// 而 escapeDir 只看「离爆区远不远」，完全不看那条路上有没有敌人。
// 于是经常变成：放雷 → 朝敌人脸上冲 → 自己撞死。
//
// n1 的改动：
//   1) escapeDir 加黑名单 avoid：敌人所在格 + 敌人下一步可能到的格，都不许走
//   2) 放雷前先确认「炸完我至少能站到 2 个安全出口的格子上」，否则不放
//   3) 敌人贴身（曼哈顿 1）时，不当猎杀处理，先逃
//   4) 门露出来了且敌人清空时，优先级提到最前

(function () {
  var R = 4;
  var DIRS = ['right', 'down', 'left', 'up'];
  var OPP = { right: 'left', left: 'right', up: 'down', down: 'up' };
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var WORLD = {};
  var BLOWN = {};
  var ACTS = [];
  var ST = { lastPos: '', stuck: 0, hist: [], bombCd: 0, lastDir: null, forceRoam: 0 };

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
  function known(c, r) { return (c + ',' + r) in WORLD || BLOWN[c + ',' + r]; }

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
    while (h < q.length && h < 2500) {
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

  // ==== n1 核心改动 1：敌人黑名单 ====
  function enemyBlock(st, enemies) {
    var a = {};
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      a[e.col + ',' + e.row] = 1;
      // 敌人下一步可能踏到的格（四邻），保守起见也拉黑
      for (var j = 0; j < 4; j++) {
        var d = DELTA[DIRS[j]];
        var nc = e.col + d[0], nr = e.row + d[1];
        if (wwalk(nc, nr)) a[nc + ',' + nr] = 1;
      }
    }
    return a;
  }

  // escapeDir：加 avoid 参数，绕开危险格 + 黑名单
  function escapeDir(st, avoid) {
    avoid = avoid || {};
    var ds = dangerSet(st);
    var mine = blastOf(st.col, st.row);
    for (var k in mine) ds[k] = 1;
    var q = [[st.col, st.row, 0, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0, best = null;
    while (h < q.length && h < 400) {
      var cur = q[h++], c = cur[0], r = cur[1], dist = cur[2], f = cur[3];
      var key = c + ',' + r;
      if (dist > 0 && !ds[key] && free(c, r) >= 2 && !avoid[key]) return f;
      if (dist > 0 && !ds[key] && !avoid[key]) {
        if (!best) best = f;
      }
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = c + d[0], nr = r + d[1], kk = nc + ',' + nr;
        if (seen[kk] || !wwalk(nc, nr)) continue;
        if (avoid[kk] && dist === 0) continue;   // 第一步绝不踩黑名单
        seen[kk] = 1;
        q.push([nc, nr, dist + 1, f || DIRS[i]]);
      }
    }
    return best;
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

  function markBlown(c, r) {
    var m = blastOf(c, r);
    for (var k in m) BLOWN[k] = 1;
  }

  // ==== n1 核心改动 2：放雷前先验算逃生 ====
  function safeToBomb(st, enemies) {
    var avoid = enemyBlock(st, enemies);
    var esc = escapeDir(st, avoid);
    return esc;   // 有安全出口才返回方向，否则 null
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

    function act(a) {
      var sig = st.col + ',' + st.row + ',' + (a.dir || '') + ',' + (a.bomb ? 1 : 0);
      ACTS.push(sig);
      if (ACTS.length > 6) ACTS.shift();
      var cnt = {};
      for (var j = 0; j < ACTS.length; j++) cnt[ACTS[j]] = (cnt[ACTS[j]] || 0) + 1;
      for (var kk in cnt) {
        if (cnt[kk] >= 4) { ST.forceRoam = 12; ACTS = []; break; }
      }
      if (a.dir) ST.lastDir = a.dir;
      return a;
    }

    // S0 危险 —— 逃，同时绕开敌人
    if (inDanger(st, st.col, st.row)) {
      var ed = escapeDir(st, enemyBlock(st, enemies));
      if (ed) return act({ dir: ed });
      var ed2 = escapeDir(st, {});
      if (ed2) return act({ dir: ed2 });
    }

    // S0.5 敌人贴身（曼哈顿 1）—— 不猎杀，先退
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
      }
    }

    // S1 卡住
    if (ST.stuck >= 4) {
      var bd = null, bf = -1;
      for (var d1 = 0; d1 < 4; d1++) {
        var dv = DELTA[DIRS[d1]];
        var nc = st.col + dv[0], nr = st.row + dv[1];
        if (!wwalk(nc, nr) || inDanger(st, nc, nr)) continue;
        if (ST.lastDir && DIRS[d1] === OPP[ST.lastDir]) continue;
        var f = free(nc, nr);
        if (f > bf) { bf = f; bd = DIRS[d1]; }
      }
      if (bd) { ST.stuck = 0; ST.hist = []; return act({ dir: bd }); }
    }

    // S2 猎杀：同线敌人，距离 2，且**先验算逃生**
    if ((st.bombs || []).length === 0 && ST.bombCd === 0 && ST.forceRoam === 0) {
      for (var e = 0; e < enemies.length; e++) {
        var en = enemies[e];
        var dc = en.col - st.col, dr = en.row - st.row;
        var manh = Math.abs(dc) + Math.abs(dr);
        if (manh > 0 && manh <= 2 && (dc === 0 || dr === 0)) {
          var esc = safeToBomb(st, enemies);
          if (esc) { ST.bombCd = 7; markBlown(st.col, st.row); return act({ dir: esc, bomb: true }); }
        }
      }
    }

    // S2.5 强制漫游
    if (ST.forceRoam > 0) {
      var roamDir = null, roamSc = -1e9;
      for (var r1 = 0; r1 < 4; r1++) {
        var dvr = DELTA[DIRS[r1]];
        var nr1 = st.col + dvr[0], rr1 = st.row + dvr[1];
        if (!wwalk(nr1, rr1) || inDanger(st, nr1, rr1)) continue;
        var unk = 0;
        for (var r2 = 0; r2 < 4; r2++) {
          var dvr2 = DELTA[DIRS[r2]];
          if (!known(nr1 + dvr2[0], rr1 + dvr2[1])) unk++;
        }
        var sc1 = unk * 10 + free(nr1, rr1);
        if (sc1 > roamSc) { roamSc = sc1; roamDir = DIRS[r1]; }
      }
      if (roamDir) return act({ dir: roamDir });
    }

    // S3 追敌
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

    // S4 门
    if (enemies.length === 0 && st.door) {
      var pd = findPath(st, st.door.col, st.door.row, { minFree: 0 });
      if (pd) return act({ dir: pd });
    }

    // S5 开路：只炸靠近目标的砖，且必须验算逃生
    if ((st.bombs || []).length === 0 && ST.bombCd === 0) {
      var goal = null;
      if (enemies.length) {
        var bd2 = 1e9;
        for (var m = 0; m < enemies.length; m++) {
          var dm = Math.abs(enemies[m].col - st.col) + Math.abs(enemies[m].row - st.row);
          if (dm < bd2) { bd2 = dm; goal = enemies[m]; }
        }
      } else if (st.door) goal = st.door;

      var hasAdj = false;
      for (var bi = 0; bi < 4; bi++) {
        var dvb = DELTA[DIRS[bi]];
        if (wbrick(st.col + dvb[0], st.row + dvb[1])) { hasAdj = true; break; }
      }
      if (hasAdj && !BLOWN[st.col + ',' + st.row]) {
        var esc2 = safeToBomb(st, enemies);
        if (esc2) { ST.bombCd = 7; markBlown(st.col, st.row); return act({ dir: esc2, bomb: true }); }
      }

      if (goal) {
        var bestAp = null, bestSc = -1e9;
        for (var key in WORLD) {
          if (WORLD[key] !== '#' || BLOWN[key]) continue;
          var p = key.split(','), bc = +p[0], br = +p[1];
          var dMe = Math.abs(bc - st.col) + Math.abs(br - st.row);
          if (dMe > 7) continue;
          for (var a = 0; a < 4; a++) {
            var dva = DELTA[DIRS[a]];
            var ac2 = bc + dva[0], ar2 = br + dva[1];
            if (!wwalk(ac2, ar2)) continue;
            if (free(ac2, ar2) < 2) continue;
            var dG = Math.abs(bc - goal.col) + Math.abs(br - goal.row);
            var sc = -dG * 4 - dMe;
            if (sc > bestSc) { bestSc = sc; bestAp = { col: ac2, row: ar2 }; }
          }
        }
        if (bestAp && !(st.col === bestAp.col && st.row === bestAp.row)) {
          var pp2 = findPath(st, bestAp.col, bestAp.row, { minFree: 2 });
          if (pp2) return act({ dir: pp2 });
        }
      }
    }

    // S6 兜底
    var fbDir = null, fbSc = -1;
    for (var z = 0; z < 4; z++) {
      var dvz = DELTA[DIRS[z]];
      var nz = st.col + dvz[0], nrz = st.row + dvz[1];
      if (!wwalk(nz, nrz) || inDanger(st, nz, nrz)) continue;
      if (ST.lastDir && DIRS[z] === OPP[ST.lastDir]) continue;
      var unk2 = 0;
      for (var zz = 0; zz < 4; zz++) {
        var dvz2 = DELTA[DIRS[zz]];
        if (!known(nz + dvz2[0], nrz + dvz2[1])) unk2++;
      }
      var scz = unk2 * 10 + free(nz, nrz);
      if (scz > fbSc) { fbSc = scz; fbDir = DIRS[z]; }
    }
    if (fbDir) return act({ dir: fbDir });
    return null;
  };
})();
