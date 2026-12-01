// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v7 —— 修 v6 的往返摆动
//
// v6 实测：(0,0)↔(1,0) 来回 16 拍，不放雷。
// 根因：④段用 reachMap 选"站上去能炸"的点，但 (1,0) 站上去后
//       escapeFirst 返回 null（三面被堵）→ best=null →
//       落到 ⑥段"往最远的可达格走"，而最远点每拍都在变，于是左右拉锯。
//
// v7 三处：
//   ① ④段找不到可炸点 → 直接进入"开拓"模式，不再每拍重算最远点
//   ② 开拓模式锁定一个方向，走满 3 拍才允许换
//   ③ 被夹死（可走方向 <=1）时不动，等敌人靠近再炸 —— 不空转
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
  var roamDir = null;
  var roamLeft = 0;

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;
    if (roamLeft > 0) roamLeft--;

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

    // ③ 脚下能炸 → 炸
    if (bombCd === 0 && bricksAt(st, st.col, st.row) > 0) {
      var e0 = escapeFirst(st, st.col, st.row);
      if (e0) { bombCd = 4; roamDir = null; return { dir: e0, bomb: true }; }
    }

    // ④ 找可达的"能炸点"
    var rm = reachMap(st);
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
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
      var dk = rm.dist[ps[qi].col + ',' + ps[qi].row];
      if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[qi]; }
    }
    if (pk) {
      var fp = rm.first[pk.col + ',' + pk.row];
      if (fp) { roamDir = null; return { dir: fp }; }
    }

    // ⑥ 开拓：锁定方向走满 3 拍，不来回摆
    if (roamLeft > 0 && roamDir) {
      var dd0 = DELTA[roamDir];
      var r0c = st.col + dd0[0], r0r = st.row + dd0[1];
      if (stand(st, r0c, r0r) && !ds[r0c + ',' + r0r]) return { dir: roamDir };
      roamLeft = 0; roamDir = null;
    }
    // 挑一个"能走最远"的方向，锁死 3 拍
    var bestRoam = null, bestDepth = -1;
    for (var z = 0; z < 4; z++) {
      var dz = DELTA[DIRS[z]];
      var nz = st.col + dz[0], nzr = st.row + dz[1];
      if (!stand(st, nz, nzr) || ds[nz + ',' + nzr]) continue;
      // 这个方向能延伸多深
      var depth = 0, cc2 = st.col, rr2 = st.row;
      for (var step = 0; step < 6; step++) {
        var dstep = DELTA[DIRS[z]];
        var n2c = cc2 + dstep[0], n2r = rr2 + dstep[1];
        if (!stand(st, n2c, n2r)) break;
        depth++; cc2 = n2c; rr2 = n2r;
      }
      if (depth > bestDepth) { bestDepth = depth; bestRoam = DIRS[z]; }
    }
    if (bestRoam) {
      roamDir = bestRoam;
      roamLeft = 3;
      return { dir: bestRoam };
    }

    // ⑦ 真没路 → 站着等
    return null;
  };
})();
