// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// 这是「手」的最小版：只走路，永不主动放雷。
// 目的：确认放雷到底是谁在放。
// 如果跑起来还有炸弹，那就不是这个脚本干的。

(function () {
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var DIRS = ['right', 'down', 'left', 'up'];
  var R = 4;

  function cellAt(grid, st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    if (!grid || !grid[gy] || grid[gy][gx] === undefined) return ' ';
    return grid[gy][gx];
  }
  function solid(grid, st, c, r) {
    var ch = cellAt(grid, st, c, r);
    if (ch === ' ' || ch === '#' || ch === 'X') return true;
    if (ch === 'b' || ch === 'o' || ch === 'E') return true;
    return false;
  }
  function blastAt(grid, st, c, r) {
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= 2; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = cellAt(grid, st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === '?') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function danger(grid, st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blastAt(grid, st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function safeStep(grid, st, dir) {
    var d = DELTA[dir];
    if (!d) return false;
    var nc = st.col + d[0], nr = st.row + d[1];
    if (solid(grid, st, nc, nr)) return false;
    if (danger(grid, st)[nc + ',' + nr]) return false;
    return true;
  }

  // 逃出当前爆区
  function escapeStep(grid, st) {
    var ds = danger(grid, st);
    var best = null, bestD = 1e9;
    var q = [[st.col, st.row, 0, null]], seen = {};
    seen[st.col + ',' + st.row] = 1;
    var h = 0;
    while (h < q.length && h < 200) {
      var cur = q[h++], c = cur[0], r = cur[1], dist = cur[2], f = cur[3];
      if (dist > 0 && !ds[c + ',' + r]) return f;
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = c + d[0], nr = r + d[1], kk = nc + ',' + nr;
        if (seen[kk] || solid(grid, st, nc, nr)) continue;
        seen[kk] = 1;
        q.push([nc, nr, dist + 1, f || DIRS[i]]);
      }
    }
    return null;
  }

  var last = null;

  window.__bmDecide = function (st) {
    if (!st || !st.grid) return null;
    var grid = st.grid;

    // 在爆区 → 跑
    if (danger(grid, st)[st.col + ',' + st.row]) {
      var esc = escapeStep(grid, st);
      if (esc) return { dir: esc };
    }

    // 朝一个方向走，走不动就换。永远不返回 bomb。
    var order = ['right', 'down', 'up', 'left'];
    var start = st.col % 4;
    for (var i = 0; i < 4; i++) {
      var d = order[(start + i) % 4];
      if (safeStep(grid, st, d)) return { dir: d };
    }
    return null;
  };
})();
