// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v5 —— 砍掉"追敌"，只做拆砖和捡道具
//
// v4 实测：60 拍原地打转 (0,0)↔(0,1)，一颗雷不放。
// 诊断：③ 段 bestTarget 把「贴身的 onil」选成了目标，
//       然后 stepTo 每一步都成功（敌人也在动），永远进不了 ④ 段炸砖。
//       它不是在死循环，是在「追一个追不上的敌人」。
//
// v5 决定：这一版放弃杀敌。原因——
//   火力 1 格、1 颗雷，杀敌 = 贴身放雷 = 自杀边缘。
//   正确顺序是先拆砖换火力/雷数，再杀敌。
//   所以 v5 只做两件事：捡道具、拆砖。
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
  function escapeFirst(st, c, r, budget) {
    budget = budget || 3;
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 300) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) return f;
      if (dd >= budget) continue;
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
  function dist(st, tc, tr) {
    var ds = danger(st);
    if (st.col === tc && st.row === tr) return 0;
    var q = [[st.col, st.row, 0]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 700) {
      var cur = q[h++], cc = cur[0], rr = cur[1], dd = cur[2];
      if (cc === tc && rr === tr) return dd;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr) || ds[key]) continue;
        seen[key] = 1;
        q.push([nc, nr, dd + 1]);
      }
    }
    return Infinity;
  }
  function stepTo(st, tc, tr) {
    var ds = danger(st);
    if (st.col === tc && st.row === tr) return null;
    var q = [[st.col, st.row, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 700) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        if (ds[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return null;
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
  function scan(st, chars) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (chars.indexOf(st.grid[gy][gx]) >= 0) {
          out.push({ col: st.col - R + gx, row: st.row - R + gy, ch: st.grid[gy][gx] });
        }
      }
    }
    return out;
  }

  // 选一个「站脚点」：站上去能炸到砖，且炸完跑得掉
  function bestBreakSpot(st) {
    var best = null, bestScore = -1e9;
    var bs = scan(st, '#');
    for (var i = 0; i < bs.length; i++) {
      for (var a = 0; a < 4; a++) {
        var d = DELTA[DIRS[a]];
        var tc = bs[i].col + d[0], tr = bs[i].row + d[1];
        if (!stand(st, tc, tr)) continue;
        if (!escapeFirst(st, tc, tr, 3)) continue;
        var dd = dist(st, tc, tr);
        if (dd === Infinity) continue;
        var n = bricksAt(st, tc, tr);
        var score = n * 40 - dd * 10;
        if (score > bestScore) { bestScore = score; best = { col: tc, row: tr }; }
      }
    }
    return best;
  }

  // 只捡道具，不追敌
  function bestPickup(st) {
    var ps = scan(st, '+');
    var best = null, bestD = Infinity;
    for (var i = 0; i < ps.length; i++) {
      var d = dist(st, ps[i].col, ps[i].row);
      if (d < bestD) { bestD = d; best = ps[i]; }
    }
    return bestD === Infinity ? null : best;
  }

  var lastPos = '';
  var sameCount = 0;
  var dirHist = [];
  var bombCd = 0;
  var blacklist = {};     // 炸不开的站脚点，"c,r" -> 剩余拍

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    if (lastPos === me) sameCount++; else sameCount = 0;
    lastPos = me;
    for (var bk in blacklist) { if (--blacklist[bk] <= 0) delete blacklist[bk]; }

    var ds = danger(st);

    function go(dir) {
      dirHist.push(dir);
      if (dirHist.length > 6) dirHist.shift();
      return { dir: dir };
    }

    // ① 在爆区 → 逃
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

    // ② 有雷 → 走开
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return go(DIRS[a]);
      }
      return go('down');
    }

    // ③ 脚下能炸到砖 → 炸（最高优先，先攒火力）
    if (bombCd === 0 && bricksAt(st, st.col, st.row) > 0) {
      var esc0 = escapeFirst(st, st.col, st.row, 3);
      if (esc0) { bombCd = 4; return { dir: esc0, bomb: true }; }
    }

    // ④ 去捡道具
    var pk = bestPickup(st);
    if (pk && !(pk.col === st.col && pk.row === st.row)) {
      var s0 = stepTo(st, pk.col, pk.row);
      if (s0) return go(s0);
    }

    // ⑤ 去炸砖
    var spot = bestBreakSpot(st);
    if (spot && !blacklist[spot.col + ',' + spot.row]) {
      if (spot.col === st.col && spot.row === st.row) {
        var esc1 = escapeFirst(st, st.col, st.row, 3);
        if (esc1) { bombCd = 4; return { dir: esc1, bomb: true }; }
        blacklist[spot.col + ',' + spot.row] = 20;
      } else {
        var s1 = stepTo(st, spot.col, spot.row);
        if (s1) return go(s1);
        blacklist[spot.col + ',' + spot.row] = 20;
      }
    }

    // ⑥ 防循环
    if (dirHist.length >= 2) {
      var last = dirHist[dirHist.length - 1];
      var prev = dirHist[dirHist.length - 2];
      if (prev && last && OPP[last] === prev) {
        for (var z = 0; z < 4; z++) {
          var cand = DIRS[z];
          if (cand === last || cand === prev) continue;
          var dz = DELTA[cand];
          var nz = st.col + dz[0], nrz = st.row + dz[1];
          if (stand(st, nz, nrz) && !ds[nz + ',' + nrz]) return go(cand);
        }
      }
    }

    // ⑦ 兜底
    var bestDir = null, bestOpen = -1;
    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      var ny = st.col + dy[0], nry = st.row + dy[1];
      if (!stand(st, ny, nry) || ds[ny + ',' + nry]) continue;
      var open = 0;
      for (var w = 0; w < 4; w++) {
        var dw = DELTA[DIRS[w]];
        if (stand(st, ny + dw[0], nry + dw[1])) open++;
      }
      if (open > bestOpen) { bestOpen = open; bestDir = DIRS[y]; }
    }
    if (bestDir) return go(bestDir);
    return go('down');
  };
})();
