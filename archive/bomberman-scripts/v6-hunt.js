// bot-v6：在 bot-v5 基础上，核心改动 = 主动猎杀 + 全局记忆
//
// 与 v5 的差别：
//   v5 只会「炸最近砖 → 开路」，从不主动找敌人，一局 0 分。
//   v6 加入：
//     S_KILL   敌人与我在同一条线且距离 <= 2 → 放雷（直接得分）
//     S_HUNT   能走到敌人旁边 → 走过去（优先于炸砖）
//     S_DOOR   敌人清空 → 走门
//     S_OPEN   实在走不到 → 炸朝目标方向的砖
//
// 已知规则（来自踩坑）：
//   grid 9x9 局部图，中心 [4][4]
//   ' ' 越界不可走；'D' 门未露出=砖
//   动作 { dir:'down' } / { dir:'down', bomb:true }
//   tick > 533ms

(function () {
  var R = 4;
  var DIRS = ['right', 'down', 'left', 'up'];
  var OPP = { right: 'left', left: 'right', up: 'down', down: 'up' };
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var WORLD = {};   // 全局记忆 "c,r" -> 字符
  var ST = { lastPos: '', stuck: 0, hist: [], bombCd: 0, lastDir: null };

  // ── 合并视野到全局地图 ──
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
      }
    }
  }
  function wch(c, r) { var k = c + ',' + r; return (k in WORLD) ? WORLD[k] : '?'; }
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

  // ── 爆炸范围 ──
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
  function inDanger(st, c, r) { return !!dangerSet(st)[c + ',' + r]; }

  // ── BFS 寻路 ──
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

  // ── 找安全撤离点（放雷后跑） ──
  function escapeDir(st) {
    var ds = dangerSet(st);
    var mine = blastOf(st.col, st.row);
    for (var k in mine) ds[k] = 1;
    var q = [[st.col, st.row, 0, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0, best = null;
    while (h < q.length && h < 400) {
      var cur = q[h++], c = cur[0], r = cur[1], dist = cur[2], f = cur[3];
      if (dist > 0 && !ds[c + ',' + r]) {
        var fr = free(c, r);
        if (fr >= 2) return f;
        if (!best) best = f;
      }
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = c + d[0], nr = r + d[1], k = nc + ',' + nr;
        if (seen[k] || !wwalk(nc, nr)) continue;
        seen[k] = 1;
        q.push([nc, nr, dist + 1, f || DIRS[i]]);
      }
    }
    return best;
  }

  // ── 敌人在哪（局部图实时） ──
  function enemiesNow(st) {
    var list = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      var row = st.grid[gy];
      for (var gx = 0; gx < row.length; gx++) {
        var c = row[gx];
        if (c === 'b' || c === 'o' || c === 'E') {
          list.push({ col: st.col - R + gx, row: st.row - R + gy, ch: c });
        }
      }
    }
    return list;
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

    var enemies = enemiesNow(st);

    // ═══ S0：危险，先跑 ═══
    if (inDanger(st, st.col, st.row)) {
      var ed = escapeDir(st);
      if (ed) { ST.lastDir = ed; return { dir: ed }; }
    }

    // ═══ S1：卡住，换向 ═══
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
      if (bd) { ST.stuck = 0; ST.hist = []; ST.lastDir = bd; return { dir: bd }; }
    }

    // ═══ S2：猎杀 —— 敌人同侧近距离，直接放雷 ═══
    if ((st.bombs || []).length === 0 && ST.bombCd === 0) {
      for (var e = 0; e < enemies.length; e++) {
        var en = enemies[e];
        var dc = en.col - st.col, dr = en.row - st.row;
        var manh = Math.abs(dc) + Math.abs(dr);
        // 同一行或同一列，距离 <= 2 → 一颗雷就够
        if (manh > 0 && manh <= 2 && (dc === 0 || dr === 0)) {
          var esc = escapeDir(st);
          if (esc) {
            ST.bombCd = 7; ST.lastDir = esc;
            return { dir: esc, bomb: true };
          }
        }
      }
    }

    // ═══ S3：猎杀 —— 走到敌人旁边 ═══
    if (enemies.length) {
      var tgt = null, bestD = 1e9;
      for (var k2 = 0; k2 < enemies.length; k2++) {
        var d2 = Math.abs(enemies[k2].col - st.col) + Math.abs(enemies[k2].row - st.row);
        if (d2 < bestD) { bestD = d2; tgt = enemies[k2]; }
      }
      if (tgt) {
        // 敌人四邻，找能站的
        var cand = [];
        for (var q = 0; q < 4; q++) {
          var dvq = DELTA[DIRS[q]];
          var ac = tgt.col + dvq[0], ar = tgt.row + dvq[1];
          if (!wwalk(ac, ar)) continue;
          var dd = Math.abs(ac - st.col) + Math.abs(ar - st.row);
          cand.push({ col: ac, row: ar, d: dd });
        }
        cand.sort(function (a, b) { return a.d - b.d; });
        for (var ci = 0; ci < cand.length; ci++) {
          var pp = findPath(st, cand[ci].col, cand[ci].row, { minFree: 0 });
          if (pp) { ST.lastDir = pp; return { dir: pp }; }
        }
      }
    }

    // ═══ S4：敌人清空 → 门 ═══
    if (enemies.length === 0 && st.door) {
      var pd = findPath(st, st.door.col, st.door.row, { minFree: 0 });
      if (pd) { ST.lastDir = pd; return { dir: pd }; }
    }

    // ═══ S5：开路 —— 炸朝目标方向的砖 ═══
    if ((st.bombs || []).length === 0 && ST.bombCd === 0) {
      // 目标：最近敌人，没有则门
      var goal = null;
      if (enemies.length) {
        var bd2 = 1e9;
        for (var m = 0; m < enemies.length; m++) {
          var dm = Math.abs(enemies[m].col - st.col) + Math.abs(enemies[m].row - st.row);
          if (dm < bd2) { bd2 = dm; goal = enemies[m]; }
        }
      } else if (st.door) goal = st.door;

      // 身边有砖 → 优先炸（但要确认有退路）
      var hasAdjBrick = false;
      for (var bi = 0; bi < 4; bi++) {
        var dvb = DELTA[DIRS[bi]];
        if (wbrick(st.col + dvb[0], st.row + dvb[1])) { hasAdjBrick = true; break; }
      }
      if (hasAdjBrick) {
        var esc2 = escapeDir(st);
        if (esc2) { ST.bombCd = 7; ST.lastDir = esc2; return { dir: esc2, bomb: true }; }
      }

      // 走向朝目标方向的砖
      if (goal) {
        var bestAp = null, bestSc = -1e9;
        for (var key in WORLD) {
          if (WORLD[key] !== '#') continue;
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
          if (pp2) { ST.lastDir = pp2; return { dir: pp2 }; }
        }
      }
    }

    // ═══ S6：兜底，走向未知 ═══
    var fbDir = null, fbSc = -1;
    for (var z = 0; z < 4; z++) {
      var dvz = DELTA[DIRS[z]];
      var nz = st.col + dvz[0], nrz = st.row + dvz[1];
      if (!wwalk(nz, nrz) || inDanger(st, nz, nrz)) continue;
      if (ST.lastDir && DIRS[z] === OPP[ST.lastDir]) continue;
      var unk = 0;
      for (var zz = 0; zz < 4; zz++) {
        var dvz2 = DELTA[DIRS[zz]];
        if (!(nz + dvz2[0] + ',' + (nrz + dvz2[1]) in WORLD)) unk++;
      }
      var scz = unk * 10 + free(nz, nrz);
      if (scz > fbSc) { fbSc = scz; fbDir = DIRS[z]; }
    }
    if (fbDir) { ST.lastDir = fbDir; return { dir: fbDir }; }
    return null;
  };
})();
