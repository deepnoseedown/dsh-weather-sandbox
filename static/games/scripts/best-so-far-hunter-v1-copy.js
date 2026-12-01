// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  目前最好能跑的一版（拿过 150 分）—— 起点就从这个开始
// ============================================================
//  十五版里唯一一次涨分就是这版。
//  结构：逃命 > 等雷 > 贴敌放雷 > 走位。
//
//  为什么它比前十一版强：
//    v2~v11 都在做"拆砖机"，追着砖跑，反而一块都没炸对。
//    这版不管砖，只盯着敌人贴上去 —— 结果顺手炸到了砖，涨了 150。
//
//  已知缺陷：
//    ① 它不做账，不知道自己炸没炸到东西。
//       要记账看 hunter-v3.js，那个结构对，但把行为改坏了。
//    ② 150 分那次有运气成分。
//
//  你要接着改，建议从「给它加记账」开始，
//  但记住手册第十二条：一版只改一处。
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
  function killCount(st, c, r) {
    var b = blast(st, c, r);
    var es = scanEnemies(st), n = 0;
    for (var i = 0; i < es.length; i++) if (b[es[i].col + ',' + es[i].row]) n++;
    return n;
  }

  var bombCd = 0;
  var stats = { bombs: 0 };

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    var ds = danger(st);

    // ① 爆区 → 跑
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

    // ③ 脚下能炸到敌人 → 放雷 + 跑
    if (bombCd === 0 && killCount(st, st.col, st.row) > 0) {
      var e0 = escapeFirst(st, st.col, st.row);
      if (e0) { bombCd = 4; stats.bombs++; return { dir: e0, bomb: true }; }
    }

    var rm = reachMap(st);

    // ④ 找「能炸到敌人 + 炸完能跑」的格子
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p2 = key.split(','), c = +p2[0], r = +p2[1];
      var kc = killCount(st, c, r);
      if (kc === 0) continue;
      if (!escapeFirst(st, c, r)) continue;
      var score = kc * 300 - rm.dist[key] * 10;
      if (score > bestScore) { bestScore = score; best = { dir: rm.first[key] }; }
    }
    if (best && best.dir) return { dir: best.dir };

    // ⑤ 往最近敌人靠
    var es = scanEnemies(st);
    var tgt = null, td = Infinity;
    for (var ei = 0; ei < es.length; ei++) {
      for (var q = 0; q < 4; q++) {
        var dq = DELTA[DIRS[q]];
        var ac = es[ei].col + dq[0], ar = es[ei].row + dq[1];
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

    // ⑦ 兜底：往最远可达点走，绝不原地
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
