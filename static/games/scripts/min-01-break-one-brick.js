// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-01 —— 最小验证：能不能炸开一块砖
// ============================================================
//  目标只有一个：让 breaks 从 0 变成 ≥1。
//
//  只有两条规则，没有搜索、没有基因、没有随机：
//
//    1. 右边是砖 → 放雷 → 往左退 → 等炸
//    2. 否则     → 往右走
//
//  如果这个都炸不开砖，说明我对规则的理解错了
//  （火力 / 引信 / 砖判定 / 撤离距离），
//  那后面所有复杂策略都建在错误的地基上。
//
//  用的都是 STATE-SCHEMA 里写的字段，不猜。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  var STAT = window.__bmMin || (window.__bmMin = {
    bombs: 0, bricksSeen: -1, breaks: 0, ticks: 0, log: []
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

  // 等雷阶段的倒计时（用调用次数，不用时钟）
  var waitCounter = 0;
  var lastDir = '';

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    STAT.ticks++;

    var me = s.col + ',' + s.row;

    // ===== 账：砖变少就是炸开了 =====
    var bricks = countBricks(s);
    if (STAT.bricksSeen >= 0 && bricks < STAT.bricksSeen) {
      STAT.breaks++;
      STAT.log.push('t' + STAT.ticks + ' BRICK BROKEN (' + STAT.bricksSeen + '->' + bricks + ')');
    }
    STAT.bricksSeen = bricks;

    // ===== 场上有雷 → 不动，等它炸 =====
    if ((s.bombs || []).length > 0) {
      waitCounter++;
      // 站着等，返回一个方向让引擎自己判阻挡（原地）
      return { dir: lastDir || 'left' };
    }
    waitCounter = 0;

    // ===== 规则 1：右边是砖 → 放雷，往左退 =====
    var rightCh = at(s, s.col + 1, s.row);
    if (rightCh === '#') {
      // 放雷 + 立刻往左退（同一拍做完，这是 combo 语义）
      var canLeft = stand(s, s.col - 1, s.row);
      if (canLeft) {
        STAT.bombs++;
        STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' (brick right), retreat left');
        lastDir = 'left';
        return { dir: 'left', bomb: true };
      }
      // 左边退不了 → 试上/下
      var up = stand(s, s.col, s.row - 1);
      var down = stand(s, s.col, s.row + 1);
      if (up) {
        STAT.bombs++;
        STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' (brick right), retreat up');
        lastDir = 'up';
        return { dir: 'up', bomb: true };
      }
      if (down) {
        STAT.bombs++;
        STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' (brick right), retreat down');
        lastDir = 'down';
        return { dir: 'down', bomb: true };
      }
      // 四面都不通，别炸
      STAT.log.push('t' + STAT.ticks + ' want bomb but no retreat');
    }

    // ===== 规则 2：往右走 =====
    if (stand(s, s.col + 1, s.row)) {
      lastDir = 'right';
      return { dir: 'right' };
    }
    // 右边走不了 → 换个方向走
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      if (stand(s, s.col + dd[0], s.row + dd[1])) {
        lastDir = d;
        return { dir: d };
      }
    }
    return { dir: 'right' };
  };

  window.__bmStats = function () {
    return {
      ticks: STAT.ticks,
      bricksNow: STAT.bricksSeen,
      breaks: STAT.breaks,
      bombs: STAT.bombs,
      verdict: STAT.breaks > 0 ? 'SUCCESS: brick broken' : 'no brick broken yet',
      log: STAT.log.slice(-12)
    };
  };

  window.__bmResetMin = function () {
    STAT.bricksSeen = -1; STAT.breaks = 0; STAT.bombs = 0; STAT.ticks = 0; STAT.log = [];
    return 'cleared';
  };
})();
