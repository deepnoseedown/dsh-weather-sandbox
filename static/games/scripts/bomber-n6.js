// bomber-n6 —— 加「听指挥」接口
//
// 前面几版都是全自动：脚本自己决定去哪、炸哪、开门。
// 问题是那样就没有「我」了，只剩一个爬虫在跑。
//
// n6 加一个 intent 通道：
//   window.__bmIntent = { goal: 'clear' | 'door' | 'goto' | 'retreat' | 'auto',
//                         col: 12, row: 1,       // goto 用
//                         area: 'BR' }           // clear 用：区域优先
//
//   意图是"人"下的，脚本只负责：
//     - 把意图翻译成动作（找路、绕砖、放雷、撤退）
//     - 遇险无条件自保（这个不要人管）
//     - 每个 tick 把结果写回 window.__bmStatus 供人读
//
// 没设意图时退回 auto（= n5 的行为）。

(function () {
  var R = 4;
  var DIRS = ['right', 'down', 'left', 'up'];
  var OPP = { right: 'left', left: 'right', up: 'down', down: 'up' };
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  var WORLD = {};
  var BLOWN = {};
  var LEAVE = {};
  var BOMBCOUNT = {};
  var ACTS = [];
  var ST = { lastPos: '', stuck: 0, hist: [], bombCd: 0, lastDir: null, forceRoam: 0, tick: 0, recent: [], status: '' };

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
  function bricksHit(c, r) {
    var n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = WORLD[nc + ',' + nr];
        if (ch === '#') { n++; break; }
        if (ch === undefined || ch === '?') break;
        if (ch === 'X') break;
      }
    }
    return n;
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
  function inDanger(st, c, r) { return !!dangerSet(st)[c + ',' + r]; }

  function findPath(st, tc, tr, opt) {
    opt = opt || {};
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
        if (!isT && !wwalk(nc, nr)) continue;
        if (isT && wbrick(nc, nr)) continue;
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
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') list.push({ col: st.col - R + gx, row: st.row - R + gy });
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

  // 区域筛选：goal='clear' 时只考虑某个象限里的砖
  function inArea(c, r, area) {
    if (!area) return true;
    var midC = 9, midR = 3;
    if (area === 'L') return c < midC;
    if (area === 'R') return c >= midC;
    if (area === 'U') return r < midR;
    if (area === 'D') return r >= midR;
    if (area === 'TL') return c < midC && r < midR;
    if (area === 'TR') return c >= midC && r < midR;
    if (area === 'BL') return c < midC && r >= midR;
    if (area === 'BR') return c >= midC && r >= midR;
    return true;
  }

  window.__bomberDecide = function (st) {
    if (!st || !st.grid || !st.grid.length) return null;
    merge(st);
    ST.tick++;

    var me = st.col + ',' + st.row;
    if (ST.lastPos && ST.lastPos !== me) delete LEAVE[ST.lastPos];
    if (ST.lastPos === me) ST.stuck++;
    else { ST.stuck = 0; ST.hist.push(me); if (ST.hist.length > 5) ST.hist.shift(); }
    ST.lastPos = me;

    ST.recent.push(me);
    if (ST.recent.length > 12) ST.recent.shift();
    if (ST.recent.length === 12) {
      var uniq = {};
      for (var ui = 0; ui < ST.recent.length; ui++) uniq[ST.recent[ui]] = 1;
      if (Object.keys(uniq).length <= 2) { ST.forceRoam = 8; ST.recent = []; }
    }
    if (ST.bombCd > 0) ST.bombCd--;
    if (ST.forceRoam > 0) ST.forceRoam--;

    var enemies = enemiesNow(st);
    var pickups = pickupsNow(st);
    var hasBombs = (st.bombs || []).length > 0;
    var timeLeft = (st.time !== undefined) ? st.time : 999;

    // ==== 意图：人设的 ====
    var INT = window.__bmIntent || { goal: 'auto' };
    if (INT.expire && ST.tick > INT.expire) INT = window.__bmIntent = { goal: 'auto' };

    function act(a) {
      var sig = me + ',' + (a.dir || '') + ',' + (a.bomb ? 1 : 0);
      ACTS.push(sig);
      if (ACTS.length > 6) ACTS.shift();
      var cnt = {};
      for (var j = 0; j < ACTS.length; j++) cnt[ACTS[j]] = (cnt[ACTS[j]] || 0) + 1;
      for (var kk in cnt) {
        if (cnt[kk] >= 4) { ST.forceRoam = 8; ACTS = []; break; }
      }
      if (a.dir) ST.lastDir = a.dir;
      if (a.bomb) {
        BOMBCOUNT[me] = (BOMBCOUNT[me] || 0) + 1;
        LEAVE[me] = 1;
      }
      return a;
    }

    function canBombHere() {
      if (LEAVE[me]) return false;
      if ((BOMBCOUNT[me] || 0) >= 2) return false;
      return true;
    }

    // ---------- 无条件自保（人不参与）----------
    if (inDanger(st, st.col, st.row)) {
      var ed = escapeDir(st, enemyBlock(st, enemies), 2);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, enemyBlock(st, enemies), 1);
      if (ed) return act({ dir: ed });
      ed = escapeDir(st, {}, 0);
      if (ed) return act({ dir: ed });
    }

    // ---------- 意图：撤退 ----------
    if (INT.goal === 'retreat') {
      var tr = escapeDir(st, enemyBlock(st, enemies), 2);
      if (tr) return act({ dir: tr });
    }

    // ---------- 意图：去某个坐标 ----------
    if (INT.goal === 'goto' && INT.col !== undefined && INT.row !== undefined) {
      var pg = findPath(st, INT.col, INT.row, { minFree: 0 });
      if (pg) return act({ dir: pg });
    }

    // ---------- 意图：开某个方向的砖 ----------
    if (INT.goal === 'break') {
      if (canBombHere() && !hasBombs && ST.bombCd === 0) {
        var escB = safeToBomb(st, enemies);
        if (escB) { ST.bombCd = 5; markBlown(st.col, st.row); return act({ dir: escB, bomb: true }); }
      }
    }

    // ---------- 通用：脚下能炸到砖就炸 ----------
    if (canBombHere() && !hasBombs && ST.bombCd === 0) {
      var here = bricksHit(st.col, st.row);
      if (here > 0) {
        var escS = safeToBomb(st, enemies);
        if (escS) { ST.bombCd = 5; markBlown(st.col, st.row); return act({ dir: escS, bomb: true }); }
      }
    }

    // ---------- 道具优先（除非意图是纯开门）----------
    if (pickups.length && INT.goal !== 'door') {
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

    // ---------- 意图：开门 ----------
    if (INT.goal === 'door' && st.door) {
      var pd = findPath(st, st.door.col, st.door.row, { minFree: 0 });
      if (pd) return act({ dir: pd });
      var dd = Math.abs(st.door.col - st.col) + Math.abs(st.door.row - st.row);
      if (dd <= 3 && canBombHere() && !hasBombs && ST.bombCd === 0) {
        var escD = safeToBomb(st, enemies);
        if (escD) { ST.bombCd = 5; markBlown(st.col, st.row); return act({ dir: escD, bomb: true }); }
      }
    }

    // ---------- 找砖：可以按 area 过滤 ----------
    if (!hasBombs && ST.bombCd === 0) {
      var bestCell = null, bestVal = -1e9;
      for (var key in WORLD) {
        if (WORLD[key] !== '.') continue;
        if (LEAVE[key] || (BOMBCOUNT[key] || 0) >= 2) continue;
        var p = key.split(','), bc = +p[0], br = +p[1];
        if (!inArea(bc, br, INT.area)) continue;
        var dMe = Math.abs(bc - st.col) + Math.abs(br - st.row);
        if (dMe === 0 || dMe > 10) continue;
        var bh = bricksHit(bc, br);
        if (bh === 0) continue;
        var val = bh * 10 - dMe * 2;
        if (val > bestVal) { bestVal = val; bestCell = { col: bc, row: br }; }
      }
      if (bestCell) {
        var pb = findPath(st, bestCell.col, bestCell.row, { minFree: 0 });
        if (pb) return act({ dir: pb });
      }
    }

    // ---------- 门（auto 模式）----------
    if (st.door && (enemies.length === 0 || timeLeft < 40)) {
      var pd2 = findPath(st, st.door.col, st.door.row, { minFree: 0 });
      if (pd2) return act({ dir: pd2 });
    }

    // ---------- 兜底 ----------
    var fbDir = null, fbSc = -1e9;
    for (var z = 0; z < 4; z++) {
      var dvz = DELTA[DIRS[z]];
      var nz = st.col + dvz[0], nrz = st.row + dvz[1];
      if (!wwalk(nz, nrz) || inDanger(st, nz, nrz)) continue;
      var scz = free(nz, nrz);
      if (LEAVE[nz + ',' + nrz]) scz -= 20;
      if (ST.lastDir && DIRS[z] === OPP[ST.lastDir]) scz -= 5;
      if (scz > fbSc) { fbSc = scz; fbDir = DIRS[z]; }
    }
    if (fbDir) return act({ dir: fbDir });
    for (var z3 = 0; z3 < 4; z3++) {
      var dvz3 = DELTA[DIRS[z3]];
      if (wwalk(st.col + dvz3[0], st.row + dvz3[1])) return act({ dir: DIRS[z3] });
    }
    return act({ dir: 'down' });
  };
})();
