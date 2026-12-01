// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v10 —— 只炸「炸完能进新地」的砖
//
// v9 实测：18 拍 3 雷，砖一块没开。
// 根因：brickTargets 只判断"四邻有砖"，可走廊两边全是砖，
//       所以每格都"有砖"，它炸的全是走廊旁的空气。
//       选择本身没有意义 —— 会炸，但炸哪都一样。
//
// v10 唯一改动：
//   一块砖值不值得炸，看「炸开它之后，能不能走到它背后」。
//   砖背后（对面那格）如果本来走不到、炸开后就能走到 → 有价值。
//   砖背后是墙/砖/界外 → 炸了也开不了路 → 跳过。
//
// 这条规则一句话：只炸"挡路"的砖，不炸"边上"的砖。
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

  // ==== v10 核心：这块砖背后有没有新地方 ====
  function blastCells(st, c, r) {
    var p = fire(st), out = [];
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        out.push({ col: nc, row: nr });
      }
    }
    return out;
  }

  // 这块砖被炸开之后，对面那格是不是"能站但原本走不到"
  function openingValue(st, bc, br, reach) {
    var gained = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      var oc = bc + d[0], or_ = br + d[1];
      var och = at(st, oc, or_);
      // 对面必须是"像空地"的东西：. + D 都算，或者再往里一格是
      if (och === '.' || och === '+' || och === 'D') {
        if (reach.dist[oc + ',' + or_] === undefined) gained += 2;   // 炸开能进新地
      } else if (och === '#') {
        gained += 0;   // 后面还是砖，暂时开不了路
      }
    }
    return gained;
  }

  // 这格放雷能炸到哪些砖，其中哪些值得炸
  function worthyTargets(st, c, r, reach) {
    var p = fire(st), out = [], score = 0;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#') {
          var v = openingValue(st, nc, nr, reach);
          if (v > 0) { out.push(nc + ',' + nr); score += v; }
          break;
        }
        if (ch === ' ' || ch === 'X' || ch === undefined) break;
      }
    }
    return { targets: out, score: score };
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

    // ③ 脚下：能炸开通路 / 附近有敌人 → 炸
    if (bombCd === 0) {
      var wh = worthyTargets(st, st.col, st.row, rm);
      var live = 0;
      for (var hi = 0; hi < wh.targets.length; hi++) if (!deadBricks[wh.targets[hi]]) live++;
      var ene = enemyNear(st, st.col, st.row);
      if (live > 0 || ene) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) {
          bombCd = 4; roamDir = null; roamLeft = 0;
          pending = { targets: wh.targets };
          stats.bombs++;
          return { dir: e0, bomb: true };
        }
      }
    }

    // ④ 找可达 + 能开通路的点
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p2 = key.split(','), c = +p2[0], r = +p2[1];
      var w2 = worthyTargets(st, c, r, rm);
      var lv = 0;
      for (var gi = 0; gi < w2.targets.length; gi++) if (!deadBricks[w2.targets[gi]]) lv++;
      if (lv === 0 && !enemyNear(st, c, r)) continue;
      if (!escapeFirst(st, c, r)) continue;
      var score = lv * 60 - rm.dist[key] * 8;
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

    // ⑥ 开拓：锁方向，优先走向「外侧」——边界附近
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
