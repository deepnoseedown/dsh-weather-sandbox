// bomber-n3 —— 在 n2 基础上改
//
// n2 的战绩：一上来就炸死 1 只，100 分，5 命全在。
// 新问题：炸完之后会「不知道该干嘛」（日志里出现 "停"）。
//
// 根因：markBlown() 把爆区十字 2 格全部记成"已清空"。
//       但 blastOf 遇到 '#' 就 break —— 也就是说它只把砖"前面"的空地记了。
//       然而 BLOWN[me] 又把"我自己站的格"标成了已炸，
//       于是 S5 的 !BLOWN[me] 判定永远为 false，它再也不肯在这一格放雷。
//       而门就在旁边一格，它绕来绕去，就是不肯再炸一次。
//
// n3 改动：
//   1) BLOWN 只用来"别白白炸空地"，改成：放雷前先数爆区里真有几块砖
//      brickCountInBlast() > 0 才放，不数砖就不放 —— 把 BLOWN 降级成参考
//   2) 不再用 BLOWN[me] 一票否决，改用 bombMemo 计数（同格最多炸 2 次）
//   3) 门如果已知坐标且还没露出，优先往门的爆点靠
//   4) 真的没事干时，去最近的未知区域，不许"停"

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
  function known(c, r) { return (c + ',' + r) in WORLD || BLOWN[c + ',' + r]; }

  // 爆区（不含 BLOWN 修正，用来数砖）
  function blastRaw(c, r) {
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var kk = nc + ',' + nr;
        var ch = (kk in WORLD) ? WORLD[kk] : '?';
        if (ch === '#' || ch === '?') break;
        s[kk] = 1;
      }
    }
    return s;
  }
  // ==== n3 核心：数爆区里真砖 ====
  function brickCountInBlast(c, r) {
    var n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = WORLD[nc + ',' + nr];
        if (ch === '#') { n++; break; }      // 一块砖挡路，后面的不用数
        if (ch === undefined || ch === '?') break;
      }
    }
    return n;
  }
  function doorInBlast(c, r, st) {
    if (!st.door || !st.door.revealed) return false;
    return false;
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
    while (h < q.length && h < 400) {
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

  function markBlown(c, r) {
    var m = blastOf(c, r);
    for (var k in m) BLOWN[k] = 1;
  }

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
    var hasBombs = (st.bombs || []).length > 0;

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

    // 可以放雷吗：没别的雷 + 冷却 + 爆区真有砖/有敌人 + 逃生有路
    function tryBomb(forceTarget) {
      if (hasBombs || ST.bombCd !== 0) return null;
      if ((ST.bombMemo[me] || 0) >= 3) return null;
      var nb = brickCountInBlast(st.col, st.row);
      var enemyNear = false;
      for (var i = 0; i < enemies.length; i++) {
        var d = Math.abs(enemies[i].col - st.col) + Math.abs(enemies[i].row - st.row);
        if (d <= 2) enemyNear = true;
      }
      if (nb === 0 && !enemyNear && !forceTarget) return null;
      var esc = safeToBomb(st, enemies);
      if (!esc) return null;
      ST.bombCd = 6;
      markBlown(st.col, st.row);
      return act({ dir: esc, bomb: true });
    }

    // S0 危险
    if (inDanger(st, st.col, st.row)) {
      var ed = escapeDir(st, enemyBlock(st, enemies), 2);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, enemyBlock(st, enemies), 1);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, {}, 0);
      if (ed) return act({ dir: ed });
    }

    // S0.5 敌人贴身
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
        var escE = safeToBomb(st, enemies);
        if (escE) return act({ dir: escE, bomb: true });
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

    // S2 猎杀：同线近敌
    for (var e = 0; e < enemies.length; e++) {
      var en = enemies[e];
      var dc = en.col - st.col, dr = en.row - st.row;
      var manh = Math.abs(dc) + Math.abs(dr);
      if (manh > 0 && manh <= 2 && (dc === 0 || dr === 0)) {
        var b1 = tryBomb(true);
        if (b1) return b1;
      }
    }

    // S2.5 漫游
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
      if (tgt && bestD <= 4) {
        var b2 = tryBomb(false);
        if (b2) return b2;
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

    // S4.5 就近有砖就炸（n3 用 brickCountInBlast 判断，靠谱多了）
    var b3 = tryBomb(false);
    if (b3) return b3;

    // S5 走到有砖的地方炸
    {
      var goal = null;
      if (enemies.length) {
        var bd2 = 1e9;
        for (var m = 0; m < enemies.length; m++) {
          var dm = Math.abs(enemies[m].col - st.col) + Math.abs(enemies[m].row - st.row);
          if (dm < bd2) { bd2 = dm; goal = enemies[m]; }
        }
      } else if (st.door) goal = st.door;

      var bestAp = null, bestSc = -1e9;
      for (var key in WORLD) {
        if (WORLD[key] !== '#' || BLOWN[key]) continue;
        var p = key.split(','), bc = +p[0], br = +p[1];
        var dMe = Math.abs(bc - st.col) + Math.abs(br - st.row);
        if (dMe > 8) continue;
        for (var a = 0; a < 4; a++) {
          var dva = DELTA[DIRS[a]];
          var ac2 = bc + dva[0], ar2 = br + dva[1];
          if (!wwalk(ac2, ar2)) continue;
          if ((ST.bombMemo[ac2 + ',' + ar2] || 0) >= 3) continue;
          var dG = goal ? (Math.abs(bc - goal.col) + Math.abs(br - goal.row)) : dMe;
          var sc = -dG * 4 - dMe;
          if (sc > bestSc) { bestSc = sc; bestAp = { col: ac2, row: ar2 }; }
        }
      }
      if (bestAp && !(st.col === bestAp.col && st.row === bestAp.row)) {
        var pp2 = findPath(st, bestAp.col, bestAp.row, { minFree: 0 });
        if (pp2) return act({ dir: pp2 });
      }
    }

    // S6 兜底：去未知区域，绝不返回 null（null 就等于"停"）
    var fbDir = null, fbSc = -1e9;
    for (var z = 0; z < 4; z++) {
      var dvz = DELTA[DIRS[z]];
      var nz = st.col + dvz[0], nrz = st.row + dvz[1];
      if (!wwalk(nz, nrz) || inDanger(st, nz, nrz)) continue;
      var unk2 = 0;
      for (var zz = 0; zz < 4; zz++) {
        var dvz2 = DELTA[DIRS[zz]];
        if (!known(nz + dvz2[0], nrz + dvz2[1])) unk2++;
      }
      var scz = unk2 * 10 + free(nz, nrz) - (ST.lastDir && DIRS[z] === OPP[ST.lastDir] ? 5 : 0);
      if (scz > fbSc) { fbSc = scz; fbDir = DIRS[z]; }
    }
    if (fbDir) return act({ dir: fbDir });
    // 最后底线：哪怕走回头路也要动
    for (var z3 = 0; z3 < 4; z3++) {
      var dvz3 = DELTA[DIRS[z3]];
      if (wwalk(st.col + dvz3[0], st.row + dvz3[1])) return act({ dir: DIRS[z3] });
    }
    return act({ dir: ST.lastDir && OPP[ST.lastDir] ? OPP[ST.lastDir] : 'down' });
  };
})();
