// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bomber-v6 —— 放弃"选砖再找站脚点"，改成"直接选可执行格"
// ============================================================
// v5 六轮实测：16 拍走 14 格，不死了，但 0 分——在"逛街"。
// 原因：bestBreakSpot 先选砖、再找能站的位置。但那张图上
//       大部分砖旁边根本没有"站得住 + 炸完能跑"的格子，
//       候选全被否掉，最后全靠兜底"找最开阔方向"在推。
//
// v6 换个顺序：
//   不再问"哪块砖值得炸"，而是问"我现在能站哪儿、站上去就炸"。
//   遍历所有可达格 → 筛出「站这就炸得开 + 炸完跑得掉」→ 按砖数/距离排序。
//   同时把"可达"用同一个 BFS 一起算掉，避免选到走不到的点。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };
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

  // 从 (c,r) 放雷，第一步往哪跑（必须真的能出爆区）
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

  // 从当前位置 BFS，同时返回「能到哪」+「第一步怎么走」
  function reachMap(st) {
    var ds = danger(st);
    var dist = {}, first = {};
    dist[st.col + ',' + st.row] = 0;
    var q = [[st.col, st.row, null]];
    var h = 0;
    while (h < q.length && h < 500) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], key = cc + ',' + rr;
      var dcur = dist[key];
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], k2 = nc + ',' + nr;
        if (dist[k2] !== undefined) continue;
        if (!stand(st, nc, nr)) continue;
        if (ds[k2]) continue;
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
        if (chars.indexOf(st.grid[gy][gx]) >= 0) {
          out.push({ col: st.col - R + gx, row: st.row - R + gy });
        }
      }
    }
    return out;
  }

  var bombCd = 0;
  var dirHist = [];
  var lastPos = '';

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    lastPos = me;
    var ds = danger(st);

    function go(dir) {
      dirHist.push(dir);
      if (dirHist.length > 8) dirHist.shift();
      return { dir: dir };
    }

    // ① 在爆区 → 立刻跑
    if (ds[me]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return go(DIRS[i]);
      }
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(st, st.col + dj[0], st.row + dj[1])) return go(DIRS[j]);
      }
      return go('down');
    }

    // ② 场上有雷 → 只走开
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return go(DIRS[a]);
      }
      return go('down');
    }

    // ③ 脚下就能炸 → 炸
    if (bombCd === 0) {
      var here = bricksAt(st, st.col, st.row);
      if (here > 0) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) { bombCd = 4; return { dir: e0, bomb: true }; }
      }
    }

    // ④ 扫一遍所有可达格，找「站上去就能炸」的（v6 核心）
    var rm = reachMap(st);
    var best = null, bestScore = -1e9;
    for (var key in rm.dist) {
      if (key === me) continue;
      var p = key.split(','), c = +p[0], r = +p[1];
      var nb = bricksAt(st, c, r);
      var ne = enemiesAt(st, c, r);
      if (nb === 0 && ne === 0) continue;
      if (!escapeFirst(st, c, r)) continue;      // 站这儿炸完要有退路
      var score = nb * 50 + ne * 80 - rm.dist[key] * 8;
      if (score > bestScore) { bestScore = score; best = { col: c, row: r, dir: rm.first[key] }; }
    }
    if (best && best.dir) return go(best.dir);

    // ⑤ 捡道具
    var ps = scan(st, '+');
    var pk = null, pkd = Infinity;
    for (var qi = 0; qi < ps.length; qi++) {
      var dk = rm.dist[ps[qi].col + ',' + ps[qi].row];
      if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[qi]; }
    }
    if (pk) {
      var fp = rm.first[pk.col + ',' + pk.row];
      if (fp) return go(fp);
    }

    // ⑥ 往最近的可达空地走（扩大视野）
    var awayDir = null, awayD = -1;
    for (var kk in rm.dist) {
      if (rm.dist[kk] > awayD) { awayD = rm.dist[kk]; awayDir = rm.first[kk]; }
    }
    if (awayDir) return go(awayDir);

    // ⑦ 兜底
    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (stand(st, st.col + dy[0], st.row + dy[1])) return go(DIRS[y]);
    }
    return go('down');
  };
})();
