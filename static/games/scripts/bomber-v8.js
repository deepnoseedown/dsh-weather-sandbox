// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v8 —— 加自检：炸完到底有没有效果
//
// v7 实测：会炸了、会走了，但分数一直 0，我判断不了爆炸有没有炸到砖。
//
// v8 加两个东西：
//   ① 前后对比：记住上一拍地图里的砖数量，这拍变少了就说明炸开了
//   ② 无效点黑名单：在某格炸过、砖数没变 → 那格拉黑 30 拍，不再去
//   ③ 每次有效摧毁，把累计数放进 window.__bmStats，供外部读
// ============================================================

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
  function stand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    if (typeof st.firepower === 'number' && st.firepower > 0) return st.firepower;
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
  function escapeFirst(st, c, r) {
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) return f;
      if (dd >= 3) continue;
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
  function reachMap(st) {
    var ds = danger(st);
    var dist = {}, first = {};
    dist[st.col + ',' + st.row] = 0;
    var q = [[st.col, st.row, null]];
    var h = 0;
    while (h < q.length && h < 500) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      var key = cc + ',' + rr, dcur = dist[key];
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], k2 = nc + ',' + nr;
        if (dist[k2] !== undefined) continue;
        if (!stand(st, nc, nr) || ds[k2]) continue;
        dist[k2] = dcur + 1;
        first[k2] = f || DIRS[n];
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return { dist: dist, first: first };
  }
  function bricksAt(st, c, r) {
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
  function enemiesAt(st, c, r) {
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
  function countBricks(st) {
    var n = 0;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '#') n++;
      }
    }
    return n;
  }
  function scan(st, chars) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (chars.indexOf(st.grid[gy][gx]) >= 0) out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }

  var bombCd = 0;
  var roamDir = null, roamLeft = 0;
  var lastBrickCount = -1;
  var bombedAt = null;          // 上次放雷的格子
  var deadSpots = {};           // 炸了没效果的格子 -> 剩余拍
  var stats = { breaks: 0, bombs: 0, duds: 0 };

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;
    if (roamLeft > 0) roamLeft--;

    // ==== 自检：砖变少了吗 ====
    var bc = countBricks(st);
    if (lastBrickCount >= 0 && bombedAt) {
      if (bc < lastBrickCount) {
        stats.breaks += (lastBrickCount - bc);
        delete deadSpots[bombedAt];
      } else if (bc === lastBrickCount && (st.bombs || []).length === 0) {
        // 炸了但砖数没变 → 这格白炸
        stats.duds++;
        deadSpots[bombedAt] = 30;
        bombedAt = null;
      }
    }
    lastBrickCount = bc;
    if (bombedAt && (st.bombs || []).length > 0) { /* 雷还在，继续等 */ }
    else if (bombedAt) { /* 已结算 */ }

    for (var dk in deadSpots) { if (--deadSpots[dk] <= 0) delete deadSpots[dk]; }

    var me = st.col + ',' + st.row;
    var ds = danger(st);

    // ① 爆区 → 逃
    if (ds[me]) {
      roamDir = null; roamLeft = 0;
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i] };
      }
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(st, st.col + dj[0], st.row + dj[1])) return { dir: DIRS[j] };
      }
      return { dir: 'down' };
    }

    // ② 有雷 → 走开
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    // ③ 脚下能炸 → 炸（黑名单里的不炸）
    if (bombCd === 0 && !deadSpots[me] && bricksAt(st, st.col, st.row) > 0) {
      var e0 = escapeFirst(st, st.col, st.row);
      if (e0) {
        bombCd = 4; roamDir = null; bombedAt = me; stats.bombs++;
        return { dir: e0, bomb: true };
      }
    }

    // ④ 找可达且有效的炸点
    var rm = reachMap(st);
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      if (deadSpots[key]) continue;
      var p = key.split(','), c = +p[0], r = +p[1];
      var nb = bricksAt(st, c, r);
      var ne = enemiesAt(st, c, r);
      if (nb === 0 && ne === 0) continue;
      if (!escapeFirst(st, c, r)) continue;
      var score = nb * 50 + ne * 80 - rm.dist[key] * 8;
      if (score > bestScore) { bestScore = score; best = { dir: rm.first[key] }; }
    }
    if (best && best.dir) { roamDir = null; return { dir: best.dir }; }

    // ⑤ 捡道具
    var ps = scan(st, '+');
    var pk = null, pkd = Infinity;
    for (var qi = 0; qi < ps.length; qi++) {
      var dk2 = rm.dist[ps[qi].col + ',' + ps[qi].row];
      if (dk2 !== undefined && dk2 < pkd) { pkd = dk2; pk = ps[qi]; }
    }
    if (pk) {
      var fp = rm.first[pk.col + ',' + pk.row];
      if (fp) { roamDir = null; return { dir: fp }; }
    }

    // ⑥ 开拓：锁方向走 3 拍
    if (roamLeft > 0 && roamDir) {
      var dd0 = DELTA[roamDir];
      var r0c = st.col + dd0[0], r0r = st.row + dd0[1];
      if (stand(st, r0c, r0r) && !ds[r0c + ',' + r0r]) return { dir: roamDir };
      roamLeft = 0; roamDir = null;
    }
    var bestRoam = null, bestDepth = -1;
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      var nz = st.col + dz[0], nzr = st.row + dz[1];
      if (!stand(st, nz, nzr) || ds[nz + ',' + nzr]) continue;
      var depth = 0, cc2 = st.col, rr2 = st.row;
      for (var step = 0; step < 6; step++) {
        var ds2 = DELTA[DIRS[z]];
        var n2c = cc2 + ds2[0], n2r = rr2 + ds2[1];
        if (!stand(st, n2c, n2r)) break;
        depth++; cc2 = n2c; rr2 = n2r;
      }
      if (depth > bestDepth) { bestDepth = depth; bestRoam = DIRS[z]; }
    }
    if (bestRoam) { roamDir = bestRoam; roamLeft = 3; return { dir: bestRoam }; }

    return null;
  };

  window.__bmStats = function () { return stats; };
})();
