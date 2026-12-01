// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  先吃道具 · v2
// ============================================================
//  hunter-v1 四局实测：道具一个没吃，`道具: 无` 从头到尾。
//
//  根因：道具在优先级 ⑥，比"追敌"还靠后。
//        敌人永远在场上 → 永远轮不到道具。
//
//  而道具是永久变强（火力 1→2 格，雷上限 1→2）。
//  火力 1 格时，放雷只能炸身边一圈，效率极低；
//  火力 2 格，一雷能开两格路、多炸一片砖。
//
//  这跟"雷数≥2 的局都涨分"是同一件事：
//  不是炸得准，是根本炸得不够。
//
//  v2 只改一处：把吃道具提到逃命之后、其它一切之前。
//  其余逻辑跟 hunter-v1 完全一致，不动。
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
    // 也把 st.powerUp 算进来（视野外但状态里给了坐标）
    if (st.powerUp && typeof st.powerUp.col === 'number') {
      out.push({ col: st.powerUp.col, row: st.powerUp.row });
    }
    return out;
  }
  function killCount(st, c, r) {
    var b = blast(st, c, r);
    var es = scanEnemies(st), n = 0;
    for (var i = 0; i < es.length; i++) if (b[es[i].col + ',' + es[i].row]) n++;
    return n;
  }
  function brickCount(st, c, r) {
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

  var bombCd = 0;
  var stats = { bombs: 0, pickups: 0 };

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    var ds = danger(st);

    // ① 爆区 → 跑（最高优先，不许被任何事打断）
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

    var rm = reachMap(st);

    // ★ ③ 吃道具 —— 提到最前面（v2 唯一改动）
    var ps = scanPickups(st);
    var pk = null, pkd = Infinity;
    for (var pi = 0; pi < ps.length; pi++) {
      var key = ps[pi].col + ',' + ps[pi].row;
      if (key === me) { stats.pickups++; continue; }      // 已经站上去了，让它吃掉
      var dk = rm.dist[key];
      if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[pi]; }
    }
    if (pk) {
      var fp = rm.first[pk.col + ',' + pk.row];
      if (fp) return { dir: fp };
    }

    // ④ 脚下能炸到敌人 → 放雷 + 跑
    if (bombCd === 0 && killCount(st, st.col, st.row) > 0) {
      var e0 = escapeFirst(st, st.col, st.row);
      if (e0) { bombCd = 4; stats.bombs++; return { dir: e0, bomb: true }; }
    }

    // ⑤ 找「能炸到敌人 + 炸完能跑」的格子
    var best = null, bestScore = -1e9;
    for (var k2 in rm.dist) {
      if (k2 === me) continue;
      var p2 = k2.split(','), c = +p2[0], r = +p2[1];
      var kc = killCount(st, c, r);
      var bc = brickCount(st, c, r);
      if (kc === 0 && bc === 0) continue;
      if (!escapeFirst(st, c, r)) continue;
      var score = kc * 300 + bc * 40 - rm.dist[k2] * 10;
      if (score > bestScore) { bestScore = score; best = { dir: rm.first[k2] }; }
    }
    if (best && best.dir) return { dir: best.dir };

    // ⑥ 往最近敌人靠
    var es = scanEnemies(st);
    var tgt = null, td = Infinity;
    for (var ei = 0; ei < es.length; ei++) {
      for (var q = 0; q < 4; q++) {
        var dq = DELTA[DIRS[q]];
        var ac = es[ei].col + dq[0], ar = es[ei].row + dq[1];
        var dk2 = rm.dist[ac + ',' + ar];
        if (dk2 !== undefined && dk2 < td) { td = dk2; tgt = { col: ac, row: ar }; }
      }
    }
    if (tgt) {
      var fp2 = rm.first[tgt.col + ',' + tgt.row];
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
