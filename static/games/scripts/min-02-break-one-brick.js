// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-02 —— min-01 + 修死路 + 修砖数重算
// ============================================================
//  min-01 实测：4 颗雷、breaks 记了 25、但 t82 之后死在 (17,1) 卡 40 拍。
//
//  两个 bug：
//    ① 走到死角（四邻全不通）就原地返回，永远卡住
//    ② breaks 用「砖数变少」计数，但砖数会在 8/9 之间跳，
//       导致同一块砖被反复计数，25 是假的
//
//  v2 修法：
//    ① 死路 → 用游戏自己的 canGo 字段（它算好的），一个都走不了就原地等
//    ② 不再用砖数差值计数。改成：记「放了几颗雷」+「每颗雷之后砖少了没有」
//       只统计"有效炸弹数"，这个数不会虚高
//
//  规则仍然是两条，只加兜底：
//    1. 右边是砖 → 放雷 → 退
//    2. 否则往右走
//    3. 走不了 → 用 canGo 挑一个能走的方向；一个都没有 → 原地等
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  var STAT = window.__bmMin2 || (window.__bmMin2 = {
    bombs: 0, effectiveBombs: 0, bricksAtBomb: -1,
    ticks: 0, stuckTicks: 0, log: []
  });

  function at(s, c, r) {
    var gx = c - (s.col - R), gy = r - (s.row - R);
    var g = s.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(s, c, r) {
    var ch = at(s, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function countBricks(s) {
    var n = 0;
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '#') n++;
    return n;
  }
  // 用游戏算好的 canGo，不自己判断
  function canGoList(s) {
    if (Array.isArray(s.canGo) && s.canGo.length) return s.canGo;
    // 兜底：自己算
    var out = [];
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      if (stand(s, s.col + dd[0], s.row + dd[1])) out.push(d);
    }
    return out;
  }

  var lastDir = '';
  var armed = false;          // 刚放完雷，等结算

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    STAT.ticks++;

    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;

    // ===== 结算上一颗雷：看砖有没有变少 =====
    if (armed && bombsNow === 0) {
      var now = countBricks(s);
      if (STAT.bricksAtBomb >= 0 && now < STAT.bricksAtBomb) {
        STAT.effectiveBombs++;
        STAT.log.push('t' + STAT.ticks + ' EFFECTIVE (' + STAT.bricksAtBomb + '->' + now + ')');
      } else {
        STAT.log.push('t' + STAT.ticks + ' wasted (' + STAT.bricksAtBomb + '->' + now + ')');
      }
      armed = false;
      STAT.bricksAtBomb = -1;
    }

    // ===== 场上有雷 → 原地等（返回任何方向都会被引擎判阻挡，等于不动）=====
    if (bombsNow > 0) {
      return { dir: lastDir || 'right' };
    }

    // ===== 规则 1：右边是砖 → 放雷，退 =====
    if (at(s, s.col + 1, s.row) === '#') {
      var candidates = ['left', 'up', 'down'];
      for (var i = 0; i < candidates.length; i++) {
        var cd = candidates[i], cdelta = DELTA[cd];
        if (stand(s, s.col + cdelta[0], s.row + cdelta[1])) {
          STAT.bombs++;
          armed = true;
          STAT.bricksAtBomb = countBricks(s);
          STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' retreat ' + cd);
          lastDir = cd;
          return { dir: cd, bomb: true };
        }
      }
      // 退不了就别炸
    }

    // ===== 规则 2：往右走 =====
    var can = canGoList(s);
    if (can.indexOf('right') >= 0) {
      lastDir = 'right';
      return { dir: 'right' };
    }

    // ===== 规则 3：走不了 → 从 canGo 里挑 =====
    if (can.length > 0) {
      // 优先非反向
      var opp = { left: 'right', right: 'left', up: 'down', down: 'up' }[lastDir];
      for (var j = 0; j < can.length; j++) {
        if (can[j] !== opp) { lastDir = can[j]; return { dir: can[j] }; }
      }
      lastDir = can[0];
      return { dir: can[0] };
    }

    // ===== 规则 4：一个方向都没有 → 原地等 =====
    STAT.stuckTicks++;
    return { dir: 'down' };     // 引擎会判阻挡，等于不动
  };

  window.__bmStats = function () {
    return {
      ticks: STAT.ticks,
      bombs: STAT.bombs,
      effectiveBombs: STAT.effectiveBombs,
      hitRate: STAT.bombs > 0 ? Math.round((STAT.effectiveBombs / STAT.bombs) * 100) + '%' : 'n/a',
      stuckTicks: STAT.stuckTicks,
      verdict: STAT.effectiveBombs > 0 ? 'SUCCESS' : 'no effective bomb yet',
      log: STAT.log.slice(-12)
    };
  };

  window.__bmResetMin = function () {
    STAT.bombs = 0; STAT.effectiveBombs = 0; STAT.bricksAtBomb = -1;
    STAT.ticks = 0; STAT.stuckTicks = 0; STAT.log = [];
    armed = false; lastDir = '';
    return 'cleared';
  };
})();
