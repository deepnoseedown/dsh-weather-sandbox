// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  hunter-v2 —— 开始记账：哪一格炸得值，记住它
// ============================================================
// hunter-v1 实测拿到 150 分，且区分出因果：
//   t2  (1,0) 放雷 → t8 分数 +150（炸砖给的）
//   t12 (2,1) 放雷 → t13 敌人 5→4（炸死一只，但没加分）
//
// 结论：炸砖给分，杀敌不给分（至少这次没给）。
// 但更重要的是——我现在有三个数能对齐了：
//   score（总分）/ 敌N（敌人数）/ scriptStats（自己记的账）
//   → 每次放雷的产出，可以精确定账。
//
// v2 加的唯一东西：记分账。
//   放雷时记下位置和当前分数；
//   下一拍如果分数涨了，这格 +10 分信用；
//   如果敌人少了，这格 +5 分信用（也有价值）；
//   如果两样都没变 → 这格 -5，信用低于阈值就避开。
//
// 走位时，信用高的格子优先。就这么简单。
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
    while (h < q.length && h < 600) {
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
  function scanEnemies(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        if (ch === 'b' || ch === 'o' || ch === 'E') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function scanPickups(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function bricksIn(st, c, r) {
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
  function enemiesIn(st, c, r) {
    var b = blast(st, c, r);
    var es = scanEnemies(st), n = 0;
    for (var i = 0; i < es.length; i++) if (b[es[i].col + ',' + es[i].row]) n++;
    return n;
  }

  // ===== 记账 =====
  var credit = {};          // "c,r" -> 信用分
  var lastBomb = null;      // { key, score, enemies }
  var bombCd = 0;
  var stats = { bombs: 0, gains: 0, duds: 0, kills: 0 };

  function curScore(st) {
    if (typeof st.stageScore === 'number') return st.stageScore;
    if (typeof st.score === 'number') return st.score;
    return 0;
  }
  function curEnemies(st) { return scanEnemies(st).length; }

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    // ==== 结算上一颗雷 ====
    if (lastBomb && (st.bombs || []).length === 0) {
      var sc2 = curScore(st), en2 = curEnemies(st);
      var gained = sc2 - lastBomb.score;
      var killed = lastBomb.enemies - en2;
      if (gained > 0) {
        credit[lastBomb.key] = (credit[lastBomb.key] || 0) + 10;
        stats.gains++;
      } else if (killed > 0) {
        credit[lastBomb.key] = (credit[lastBomb.key] || 0) + 5;
        stats.kills++;
      } else {
        credit[lastBomb.key] = (credit[lastBomb.key] || 0) - 5;
        stats.duds++;
      }
      lastBomb = null;
    }

    var me = st.col + ',' + st.row;
    var ds = danger(st);

    // ① 在爆区 → 跑
    if (ds[me]) {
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

    function tryBomb(c, r) {
      if (bombCd !== 0) return null;
      var nb = bricksIn(st, c, r);
      var ne = enemiesIn(st, c, r);
      if (nb === 0 && ne === 0) return null;
      var esc = escapeFirst(st, c, r);
      if (!esc) return null;
      bombCd = 4;
      stats.bombs++;
      lastBomb = { key: c + ',' + r, score: curScore(st), enemies: curEnemies(st) };
      return { dir: esc, bomb: true };
    }

    // ③ 脚下值得炸 → 炸
    var tb = tryBomb(st.col, st.row);
    if (tb) return tb;

    // ④ 找可达点，按「产出 + 信用 - 距离」排序
    var rm = reachMap(st);
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p2 = key.split(','), c = +p2[0], r = +p2[1];
      var nb2 = bricksIn(st, c, r);
      var ne2 = enemiesIn(st, c, r);
      var cr = credit[key] || 0;
      if (nb2 === 0 && ne2 === 0 && cr <= 0) continue;
      if (cr < -10) continue;                     // 反复白炸的点，别去
      if (!escapeFirst(st, c, r)) continue;
      var sc = nb2 * 40 + ne2 * 60 + cr * 8 - rm.dist[key] * 8;
      if (sc > bestScore) { bestScore = sc; best = { dir: rm.first[key] }; }
    }
    if (best && best.dir) return { dir: best.dir };

    // ⑤ 追最近敌人
    var es2 = scanEnemies(st);
    var tgt = null, td = Infinity;
    for (var ei = 0; ei < es2.length; ei++) {
      for (var q = 0; q < 4; q++) {
        var dq = DELTA[DIRS[q]];
        var ac = es2[ei].col + dq[0], ar = es2[ei].row + dq[1];
        var dk = rm.dist[ac + ',' + ar];
        if (dk !== undefined && dk < td) { td = dk; tgt = { col: ac, row: ar }; }
      }
    }
    if (tgt) {
      var fp = rm.first[tgt.col + ',' + tgt.row];
      if (fp) return { dir: fp };
    }

    // ⑥ 道具
    var ps = scanPickups(st);
    var pk = null, pkd = Infinity;
    for (var pi = 0; pi < ps.length; pi++) {
      var dk2 = rm.dist[ps[pi].col + ',' + ps[pi].row];
      if (dk2 !== undefined && dk2 < pkd) { pkd = dk2; pk = ps[pi]; }
    }
    if (pk) {
      var fp2 = rm.first[pk.col + ',' + pk.row];
      if (fp2) return { dir: fp2 };
    }

    // ⑦ 兜底
    var farDir = null, farD = -1;
    for (var kk in rm.dist) {
      if (rm.dist[kk] > farD) { farD = rm.dist[kk]; farDir = rm.first[kk]; }
    }
    if (farDir) return { dir: farDir };

    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (stand(st, st.col + dy[0], st.row + dy[1])) return { dir: DIRS[y] };
    }
    return { dir: 'down' };
  };

  window.__bmStats = function () { return stats; };
})();
