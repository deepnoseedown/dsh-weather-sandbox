// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v11 —— 修正 v10 的"只炸挡路砖"
//
// v10 实测：会挑点了，但一次没炸；规则太严，整张图没一块砖合格。
// 原因：openingValue 要求砖背后是空地，可砖是成片叠的，
//       第一块砖背后必然是砖 —— 于是永远没有"值得炸"的砖。
//
// v11 的规则回到最朴素的一条：
//   贴着「我已经能走到的地方」的那一层砖，就是最该炸的。
//   炸开它，我的可走范围就往外扩一格。
//
// 具体打分：
//   这块砖的邻居里，有几个是我现在站得到的空地 → 分数
//   越多越好（说明它就在边界上）
//   再叠上：离我多近
//
// 一句话：永远往外推边界，不往里、不原地。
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

  // 这块砖挨着几个「我现在就能站到的空地」
  function borderScore(st, bc, br, reach) {
    var n = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var oc = bc + d[0], orr = br + d[1];
      if (reach.dist[oc + ',' + orr] !== undefined) n++;
    }
    return n;
  }

  // 这格放雷能炸到哪些砖（只要在爆区里就算）
  function bricksInBlast(st, c, r) {
    var p = fire(st), out = [];
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#') { out.push({ col: nc, row: nr }); break; }
        if (ch === ' ' || ch === 'X' || ch === undefined) break;
      }
    }
    return out;
  }

  function enemyNear(st, c, r) {
    var p = fire(st);
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var ch = at(st, c + d[0] * k, r + d[1] * k);
        if (ch === 'b' || ch === 'o' || ch === 'E') return true;
        if (ch === '#' || ch === ' ' || ch === 'X') break;
      }
    }
    return false;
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
  function still(st, key) {
    var p = key.split(',');
    return at(st, +p[0], +p[1]) === '#';
  }

  var bombCd = 0;
  var roamDir = null, roamLeft = 0;
  var pending = null;
  var deadBricks = {};
  var stats = { bombs: 0, breaks: 0, duds: 0 };

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    if (pending) {
      var hit = 0, miss = 0;
      for (var ti = 0; ti < pending.targets.length; ti++) {
        if (still(st, pending.targets[ti])) { miss++; deadBricks[pending.targets[ti]] = 1; }
        else hit++;
      }
      stats.breaks += hit;
      stats.duds += miss;
      pending = null;
    }

    var me = st.col + ',' + st.row;
    var ds = danger(st);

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

    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    var rm = reachMap(st);

    function pickBombs(c, r) {
      var bs2 = bricksInBlast(st, c, r);
      var list = [], score = 0;
      for (var bi = 0; bi < bs2.length; bi++) {
        var bk = bs2[bi].col + ',' + bs2[bi].row;
        if (deadBricks[bk]) continue;
        var bv = borderScore(st, bs2[bi].col, bs2[bi].row, rm);
        list.push(bk);
        score += (bv + 1) * 10;
      }
      return { targets: list, score: score };
    }

    // ③ 脚下能炸开边界 → 炸
    if (bombCd === 0) {
      var here = pickBombs(st.col, st.row);
      var ene = enemyNear(st, st.col, st.row);
      if (here.score > 0 || ene) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) {
          bombCd = 4; roamDir = null; roamLeft = 0;
          pending = { targets: here.targets };
          stats.bombs++;
          return { dir: e0, bomb: true };
        }
      }
    }

    // ④ 找可达且能炸开边界的点
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p2 = key.split(','), c = +p2[0], r = +p2[1];
      var pb = pickBombs(c, r);
      if (pb.score === 0) continue;
      if (!escapeFirst(st, c, r)) continue;
      var score = pb.score - rm.dist[key] * 6;
      if (score > bestScore) { bestScore = score; best = { dir: rm.first[key] }; }
    }
    if (best && best.dir) { roamDir = null; roamLeft = 0; return { dir: best.dir }; }

    // ⑤ 道具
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

    // ⑥ 开拓
    if (roamLeft > 0 && roamDir) {
      var dd0 = DELTA[roamDir];
      var r0c = st.col + dd0[0], r0r = st.row + dd0[1];
      if (stand(st, r0c, r0r) && !ds[r0c + ',' + r0r]) { roamLeft--; return { dir: roamDir }; }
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
    if (bestRoam) { roamDir = bestRoam; roamLeft = 2; return { dir: bestRoam }; }

    return null;
  };

  window.__bmStats = function () { return stats; };
})();
