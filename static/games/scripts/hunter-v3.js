// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  hunter-v3 —— 回到 v1 的行为，只修记账的时机
// ============================================================
// v1：拿到 150 分（t2 在 (1,0) 放雷，t8 到账）。
// v2：加了记账，把 v1 改坏了，0 分。
//     根因：用 (bombs.length === 0) 判断"炸完了"，
//     但放雷那一拍 bombs 里可能还没登记 → 立刻误判成 dud → 记 -5。
//
// v3：行为完全照抄 v1，只改记账时机：
//   放雷后，必须先「见过」这颗雷（bombs 里出现过），
//   再等到 bombs 空了，才结算。否则一直挂着。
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

  // ===== 记账（v3 修好的版本）=====
  var credit = {};
  var pending = null;       // { key, score, enemies, seen }
  var bombCd = 0;
  var stats = { bombs: 0, gains: 0, duds: 0, kills: 0 };

  function curScore(st) {
    if (typeof st.stageScore === 'number') return st.stageScore;
    if (typeof st.score === 'number') return st.score;
    return 0;
  }

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;
    var nb = (st.bombs || []).length;

    // ==== 结算：必须先见过雷，再等到它消失 ====
    if (pending) {
      if (nb > 0) pending.seen = true;                    // 确认雷在场
      else if (pending.seen) {
        var sc2 = curScore(st), en2 = scanEnemies(st).length;
        var gain = sc2 - pending.score;
        var kill = pending.enemies - en2;
        if (gain > 0) { credit[pending.key] = (credit[pending.key] || 0) + 10; stats.gains++; }
        else if (kill > 0) { credit[pending.key] = (credit[pending.key] || 0) + 5; stats.kills++; }
        else { credit[pending.key] = (credit[pending.key] || 0) - 5; stats.duds++; }
        pending = null;
      }
    }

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
    if (nb > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    // ③ 脚下能炸到敌/砖 → 炸
    if (bombCd === 0) {
      var kc = killCount(st, st.col, st.row);
      var bc = brickCount(st, st.col, st.row);
      if (kc > 0 || bc > 0) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) {
          bombCd = 4; stats.bombs++;
          pending = { key: me, score: curScore(st), enemies: scanEnemies(st).length, seen: false };
          return { dir: e0, bomb: true };
        }
      }
    }

    var rm = reachMap(st);

    // ④ 找可达的炸点（敌人优先，其次砖，再叠信用）
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p2 = key.split(','), c = +p2[0], r = +p2[1];
      var kc2 = killCount(st, c, r);
      var bc2 = brickCount(st, c, r);
      var cr = credit[key] || 0;
      if (kc2 === 0 && bc2 === 0 && cr <= 0) continue;
      if (cr < -10) continue;
      if (!escapeFirst(st, c, r)) continue;
      var sc = kc2 * 200 + bc2 * 40 + cr * 8 - rm.dist[key] * 8;
      if (sc > bestScore) { bestScore = sc; best = { dir: rm.first[key] }; }
    }
    if (best && best.dir) return { dir: best.dir };

    // ⑤ 靠近最近敌人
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

  window.__bmStats = function () {
    var c = {};
    for (var k in credit) c[k] = credit[k];
    return { bombs: stats.bombs, gains: stats.gains, kills: stats.kills, duds: stats.duds, credit: c };
  };
})();
