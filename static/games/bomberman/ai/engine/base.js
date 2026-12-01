// ═══════════════════════════════════════════════════════════
// 公共库 · 所有技能和策略共用
// ═══════════════════════════════════════════════════════════
//
// 用法：runBot 会按 engine → skills → bots 的顺序自动加载
//
//   engine/base.js  →  skills/flee.js  →  bots/main.js
//
// 这里只放「纯函数」：输入状态，输出判断，不保留任何游戏内状态。
// 有状态的逻辑放技能里，不放这里 —— 否则两个技能会互相污染。
// ═══════════════════════════════════════════════════════════

(function () {
  window.__bm = window.__bm || {};
  if (window.__bm.lib) return;          // 已加载过

  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };
  var R = 4;                            // grid 半径：9x9

  // ── 取格子字符 ──
  // grid 是以「我」为中心的 9x9：grid[0][0] 就是 (col-4, row-4)
  function chAt(st, col, row) {
    if (!st || !st.grid || !st.grid.length) return ' ';
    var gy = row - (st.row - R);
    var gx = col - (st.col - R);
    if (gy < 0 || gy >= st.grid.length) return ' ';
    var rowText = st.grid[gy];
    if (!rowText || gx < 0 || gx >= rowText.length) return ' ';
    return rowText[gx];
  }

  // ── 能不能走 ──
  // ⚠ ' ' 是越界，不是空地 —— 当成空地会一直往地图外撞
  // ⚠ 'D' 门没露出时其实是砖 —— 当成通路会一直撞墙
  function walkable(st, col, row) {
    var ch = chAt(st, col, row);
    if (ch === '.' || ch === '*' || ch === '+') return true;
    if (ch === 'X') return !!(st.powers && st.powers.indexOf('穿弹') >= 0);
    if (ch === 'D') return !!(st.door && st.door.revealed);
    return false;   // '#' 砖  ' ' 越界  '█' 硬墙  b/o/E 敌人
  }

  // ── 炸弹爆炸范围 ──
  // 火力 = 爆炸半径（格）。游戏用 _explosionLength 表示，吃 fire-up 每颗 +1。
  // 桥已经把当前火力塞进 st.firepower；单独一颗雷的半径等于当时的火力值。
  // 不确定半径时按 st.firepower，没有就保守按 1（毕竟默认也已经是 1 了）。
  function blastCells(st, bc, br, power) {
    var len = (typeof power === 'number') ? power :
              (typeof st.firepower === 'number' ? st.firepower : 1);
    var set = {};
    set[bc + ',' + br] = true;
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var dv = DELTA[d];
      for (var s = 1; s <= len; s++) {
        var c = bc + dv[0] * s, r = br + dv[1] * s;
        if (chAt(st, c, r) === '#') break;     // 砖挡住爆炸
        set[c + ',' + r] = true;
      }
    }
    return set;
  }

  // 把所有炸弹的爆炸范围合起来
  function allBlastCells(st) {
    var set = {};
    var bombs = (st && st.bombs) || [];
    for (var i = 0; i < bombs.length; i++) {
      var b = bombs[i];
      var one = blastCells(st, b.col, b.row, b.power);
      for (var k in one) set[k] = true;
    }
    return set;
  }

  // 这一格危不危险
  function dangerous(st, col, row) {
    if (st && typeof st.inDanger === 'boolean' && col === st.col && row === st.row) {
      return st.inDanger;                     // 游戏自己算好的，直接信
    }
    var set = allBlastCells(st);
    return !!set[col + ',' + row];
  }

  // ── 从某格出发能走的方向（只看格子本身，不看物理） ──
  function walkDirs(st, col, row) {
    var out = [];
    for (var i = 0; i < DIRS.length; i++) {
      var d = DIRS[i];
      var dv = DELTA[d];
      if (walkable(st, col + dv[0], row + dv[1])) out.push(d);
    }
    return out;
  }

  // ── 安全的方向（能走 + 不在爆炸范围） ──
  function safeDirs(st, col, row) {
    var out = [];
    var ds = walkDirs(st, col, row);
    for (var i = 0; i < ds.length; i++) {
      var dv = DELTA[ds[i]];
      if (!dangerous(st, col + dv[0], row + dv[1])) out.push(ds[i]);
    }
    return out;
  }

  // ── BFS：从 (sc,sr) 走几步能到安全格，返回第一步方向 ──
  // 关键：不能只看一步 —— 站在走廊里时，紧邻格常常也在爆炸范围内，
  // 再往外一格才安全。只看一步会误判成「无路可逃」。
  function escapeStep(st, sc, sr) {
    var blast = allBlastCells(st);
    var q = [[sc, sr, null]];
    var seen = {};
    seen[sc + ',' + sr] = true;
    var head = 0;

    while (head < q.length && head < 300) {
      var cur = q[head++];
      var c = cur[0], r = cur[1], first = cur[2];
      // 迈出第一步之后，到了不危险的地方 = 逃出来了
      if (first && !blast[c + ',' + r]) return first;

      var ds = walkDirs(st, c, r);
      for (var i = 0; i < ds.length; i++) {
        var d = ds[i];
        var dv = DELTA[d];
        var nc = c + dv[0], nr = r + dv[1];
        var k = nc + ',' + nr;
        if (seen[k]) continue;
        seen[k] = true;
        q.push([nc, nr, first || d]);
      }
    }
    return null;
  }

  window.__bm.lib = {
    DIRS: DIRS,
    DELTA: DELTA,
    OPP: OPP,
    R: R,
    chAt: chAt,
    walkable: walkable,
    blastCells: blastCells,
    allBlastCells: allBlastCells,
    dangerous: dangerous,
    walkDirs: walkDirs,
    safeDirs: safeDirs,
    escapeStep: escapeStep,
  };
})();
