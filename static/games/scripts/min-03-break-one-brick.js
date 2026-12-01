// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-03 —— 在 min-02 上加第一层：吃道具
// ============================================================
//  min-02 实测：1 颗雷炸开 12 块砖、hitRate 100%、stuckTicks 0。
//  地基是实的。现在加一层，只加一层。
//
//  加：吃道具。
//  为什么是它：道具是永久变强（火力 1→2，雷上限 1→2）。
//  火力 1 格时一颗雷只能炸周围一圈；火力 2 格能炸两圈。
//  这是唯一一个「加上去之后，后面所有事都变容易」的东西。
//
//  规则变成三条（顺序就是优先级）：
//    1. 看到 '+' → 走过去吃
//    2. 右边是砖 → 放雷 → 退
//    3. 否则往右走 / 走不了换方向 / 都走不了原地等
//
//  验证标准：pickups 从 0 变成 ≥1，其他指标不退步。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  var STAT = window.__bmMin3 || (window.__bmMin3 = {
    bombs: 0, effectiveBombs: 0, bricksAtBomb: -1,
    ticks: 0, stuckTicks: 0, pickups: 0, lastPowers: -1, log: []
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
  function canGoList(s) {
    if (Array.isArray(s.canGo) && s.canGo.length) return s.canGo;
    var out = [];
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      if (stand(s, s.col + dd[0], s.row + dd[1])) out.push(d);
    }
    return out;
  }
  function findPickups(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '+') out.push({ col: s.col - R + gx, row: s.row - R + gy });
    return out;
  }
  // BFS 找第一步（避开爆区）
  function stepToward(s, tc, tr) {
    var ds = {};
    for (var i = 0; i < (s.bombs || []).length; i++) {
      var b = s.bombs[i];
      // 简化：炸弹周围 1 格算危险
      ds[b.col + ',' + b.row] = 1;
      for (var k = 0; k < 4; k++) {
        var dd = DELTA[DIRS[k]];
        ds[(b.col + dd[0]) + ',' + (b.row + dd[1])] = 1;
      }
    }
    var q = [[s.col, s.row, null]], seen = {};
    seen[s.col + ',' + s.row] = 1;
    var h = 0;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      if (cc === tc && rr === tr) return f;
      for (var n = 0; n < 4; n++) {
        var d = DIRS[n], dl = DELTA[d];
        var nc = cc + dl[0], nr = rr + dl[1], key = nc + ',' + nr;
        if (seen[key] || !stand(s, nc, nr)) continue;
        if (ds[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || d]);
      }
    }
    return null;
  }

  var lastDir = '';
  var armed = false;

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    STAT.ticks++;

    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    // 吃到道具：powers 变多
    if (STAT.lastPowers >= 0 && powers > STAT.lastPowers) {
      STAT.pickups += (powers - STAT.lastPowers);
      STAT.log.push('t' + STAT.ticks + ' PICKUP (' + STAT.lastPowers + '->' + powers + ')');
    }
    STAT.lastPowers = powers;

    // 结算上一颗雷
    if (armed && bombsNow === 0) {
      var now = countBricks(s);
      if (STAT.bricksAtBomb >= 0 && now < STAT.bricksAtBomb) {
        STAT.effectiveBombs++;
        STAT.log.push('t' + STAT.ticks + ' EFFECTIVE (' + STAT.bricksAtBomb + '->' + now + ')');
      }
      armed = false;
      STAT.bricksAtBomb = -1;
    }

    // 场上有雷 → 等
    if (bombsNow > 0) return { dir: lastDir || 'right' };

    // ===== 规则 1：看到道具 → 去吃 =====
    var ps = findPickups(s);
    if (ps.length) {
      var best = null, bestLen = 1e9;
      for (var i = 0; i < ps.length; i++) {
        var d = Math.abs(ps[i].col - s.col) + Math.abs(ps[i].row - s.row);
        if (d < bestLen) { bestLen = d; best = ps[i]; }
      }
      if (best) {
        if (best.col === s.col && best.row === s.row) {
          // 已经站上去了，等引擎自己吃
        } else {
          var stp = stepToward(s, best.col, best.row);
          if (stp) { lastDir = stp; return { dir: stp }; }
        }
      }
    }

    // ===== 规则 2：右边是砖 → 放雷 + 退 =====
    if (at(s, s.col + 1, s.row) === '#') {
      var cands = ['left', 'up', 'down'];
      for (var j = 0; j < cands.length; j++) {
        var cd = cands[j], cdl = DELTA[cd];
        if (stand(s, s.col + cdl[0], s.row + cdl[1])) {
          STAT.bombs++;
          armed = true;
          STAT.bricksAtBomb = countBricks(s);
          STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' retreat ' + cd);
          lastDir = cd;
          return { dir: cd, bomb: true };
        }
      }
    }

    // ===== 规则 3：往右走 / 换方向 / 原地 =====
    var can = canGoList(s);
    if (can.indexOf('right') >= 0) { lastDir = 'right'; return { dir: 'right' }; }
    if (can.length > 0) {
      var opp = { left: 'right', right: 'left', up: 'down', down: 'up' }[lastDir];
      for (var k = 0; k < can.length; k++) {
        if (can[k] !== opp) { lastDir = can[k]; return { dir: can[k] }; }
      }
      lastDir = can[0];
      return { dir: can[0] };
    }
    STAT.stuckTicks++;
    return { dir: 'down' };
  };

  window.__bmStats = function () {
    return {
      ticks: STAT.ticks,
      bombs: STAT.bombs,
      effectiveBombs: STAT.effectiveBombs,
      hitRate: STAT.bombs > 0 ? Math.round((STAT.effectiveBombs / STAT.bombs) * 100) + '%' : 'n/a',
      pickups: STAT.pickups,
      stuckTicks: STAT.stuckTicks,
      verdict: (STAT.effectiveBombs > 0 && STAT.pickups > 0) ? 'SUCCESS: bombed + picked'
             : (STAT.effectiveBombs > 0 ? 'bombing works, no pickup yet' : 'no effective bomb yet'),
      log: STAT.log.slice(-12)
    };
  };

  window.__bmResetMin = function () {
    STAT.bombs = 0; STAT.effectiveBombs = 0; STAT.bricksAtBomb = -1;
    STAT.ticks = 0; STAT.stuckTicks = 0; STAT.pickups = 0; STAT.lastPowers = -1; STAT.log = [];
    armed = false; lastDir = '';
    return 'cleared';
  };
})();
