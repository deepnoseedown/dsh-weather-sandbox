// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// bomber-v3 —— 一次只改一个假设
//
// v2 测出：120 步 0 分、死；v1 同场景 150 分、超时。
// 差别在第一步：v1 走 down（捡道具），v2 直接 right+bomb。
//
// v2 把「脚下能炸就炸」排在「选目标」前面，抢跑了。
// v3 只改这一处：把主动炸砖挪到选目标之后 —— 先奔目标，路上能炸才炸。
// 其余逻辑与 v2 完全一致，不动。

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
  function escapeFirst(st, c, r, budget) {
    budget = budget || 2;
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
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
          out.push({ col: st.col - R + gx, row: st.row - R + gy, ch: st.grid[gy][gx] });
        }
      }
    }
    return out;
  }
  function bestTarget(st) {
    var cands = [];
    var ps = scan(st, '+');
    for (var i = 0; i < ps.length; i++) {
      var d = dist(st, ps[i].col, ps[i].row);
      if (d !== Infinity) cands.push({ col: ps[i].col, row: ps[i].row, kind: 'pickup', w: 1000 - d });
    }
    var es = scan(st, 'boE');
    for (var j = 0; j < es.length; j++) {
      for (var a = 0; a < 4; a++) {
        var d1 = DELTA[DIRS[a]];
        var tc = es[j].col + d1[0], tr = es[j].row + d1[1];
        if (!stand(st, tc, tr)) continue;
        if (!escapeFirst(st, tc, tr)) continue;
        var dd = dist(st, tc, tr);
        if (dd === Infinity) continue;
        cands.push({ col: tc, row: tr, kind: 'kill', w: 800 - dd });
      }
    }
    var bs = scan(st, '#');
    for (var k = 0; k < bs.length; k++) {
      for (var b = 0; b < 4; b++) {
        var d2 = DELTA[DIRS[b]];
        var bc = bs[k].col + d2[0], br = bs[k].row + d2[1];
        if (!stand(st, bc, br)) continue;
        if (!escapeFirst(st, bc, br)) continue;
        var d3 = dist(st, bc, br);
        if (d3 === Infinity) continue;
        cands.push({ col: bc, row: br, kind: 'break', w: 500 - d3 });
      }
    }
    if (!cands.length) return null;
    cands.sort(function (x, y) { return y.w - x.w; });
    return cands[0];
  }

  var lastPos = '', sameCount = 0, bombCd = 0, banned = {};

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    if (lastPos === me) sameCount++; else sameCount = 0;
    lastPos = me;
    for (var bk in banned) { if (--banned[bk] <= 0) delete banned[bk]; }

    var ds = danger(st);

    // ① 爆区 → 逃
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

    // ② 有雷 → 只走
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + na]) { }
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    // ③ 先选目标并走过去（v3 的改动：这里提到炸砖之前）
    var tgt = bestTarget(st);
    if (tgt && !banned[tgt.col + ',' + tgt.row]) {
      var s1 = stepTo(st, tgt.col, tgt.row);
      if (s1) return { dir: s1 };
      banned[tgt.col + ',' + tgt.row] = 12;
    }

    // ④ 目标走不到 → 原地能炸就炸
    if (bombCd === 0 && (bricksAt(st, st.col, st.row) > 0 || enemiesAt(st, st.col, st.row) > 0)) {
      var esc = escapeFirst(st, st.col, st.row, 2);
      if (esc) { bombCd = 4; return { dir: esc, bomb: true }; }
    }

    // ⑤ 防循环
    if (sameCount >= 3) {
      for (var z = 0; z < 4; z++) {
        var idx = (z + st.col) % 4;
        var dz = DELTA[DIRS[idx]];
        var nz = st.col + dz[0], nrz = st.row + dz[1];
        if (stand(st, nz, nrz) && !ds[nz + ',' + nrz]) { sameCount = 0; return { dir: DIRS[idx] }; }
      }
    }

    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      var ny = st.col + dy[0], nry = st.row + dy[1];
      if (stand(st, ny, nry) && !ds[ny + ',' + nry]) return { dir: DIRS[y] };
    }
    return { dir: 'down' };
  };
})();
