// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-05 —— 带着防横跳，重新加吃道具
// ============================================================
//  min-03 单独加「吃道具」失败：(3,2)↔(4,2) 横跳。
//  min-04 加了防横跳，不破坏任何东西，通过。
//  min-05 = min-04 + 吃道具。这是验证「先加防护再加功能」这个顺序对不对。
//
//  验证标准：
//    ① pickups ≥ 1       （吃到道具了）
//    ② effectiveBombs ≥ 1（炸砖没退步）
//    ③ abandonCount ≤ 3  （横跳被压住了）
//    ④ stuckTicks = 0    （没卡死）
//
//  四条全过 = 顺序正确，可以继续往上加。
//  有任何一条不过 = 这一层有问题，回退。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };
  var R = 4;

  var STAT = window.__bmMin5 || (window.__bmMin5 = {
    bombs: 0, effectiveBombs: 0, bricksAtBomb: -1,
    ticks: 0, stuckTicks: 0, abandonCount: 0,
    pickups: 0, lastPowers: -1, log: []
  });

  var BLACKLIST = {};
  var dirHist = [];
  var lastDir = '';
  var armed = false;
  var currentTarget = null;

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
  function stepToward(s, tc, tr) {
    var ds = {};
    for (var i = 0; i < (s.bombs || []).length; i++) {
      var b = s.bombs[i];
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

  function recordDir(d) {
    dirHist.push(d);
    if (dirHist.length > 5) dirHist.shift();
    lastDir = d;
  }
  function isPingPong() {
    if (dirHist.length < 4) return false;
    var n = dirHist.length;
    return dirHist[n - 1] === dirHist[n - 3] && dirHist[n - 2] === dirHist[n - 4];
  }
  function abandonCurrentTarget() {
    if (currentTarget) {
      BLACKLIST[currentTarget] = 30;
      STAT.abandonCount++;
      STAT.log.push('t' + STAT.ticks + ' ABANDON ' + currentTarget);
      currentTarget = null;
    }
    dirHist = [];
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    STAT.ticks++;

    for (var bk in BLACKLIST) { if (--BLACKLIST[bk] <= 0) delete BLACKLIST[bk]; }

    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    // 吃到道具
    if (STAT.lastPowers >= 0 && powers > STAT.lastPowers) {
      STAT.pickups += (powers - STAT.lastPowers);
      STAT.log.push('t' + STAT.ticks + ' PICKUP (' + STAT.lastPowers + '->' + powers + ')');
    }
    STAT.lastPowers = powers;

    // 结算雷
    if (armed && bombsNow === 0) {
      var now = countBricks(s);
      if (STAT.bricksAtBomb >= 0 && now < STAT.bricksAtBomb) {
        STAT.effectiveBombs++;
        STAT.log.push('t' + STAT.ticks + ' EFFECTIVE (' + STAT.bricksAtBomb + '->' + now + ')');
      }
      armed = false;
      STAT.bricksAtBomb = -1;
    }

    if (bombsNow > 0) return { dir: lastDir || 'right' };

    if (isPingPong()) abandonCurrentTarget();

    // 规则 1：吃道具
    var ps = findPickups(s);
    if (ps.length) {
      var best = null, bestLen = 1e9;
      for (var i = 0; i < ps.length; i++) {
        var pk = ps[i].col + ',' + ps[i].row;
        if (BLACKLIST[pk]) continue;
        var d = Math.abs(ps[i].col - s.col) + Math.abs(ps[i].row - s.row);
        if (d < bestLen) { bestLen = d; best = ps[i]; }
      }
      if (best && !(best.col === s.col && best.row === s.row)) {
        currentTarget = best.col + ',' + best.row;
        var stp = stepToward(s, best.col, best.row);
        if (stp) { recordDir(stp); return { dir: stp }; }
        BLACKLIST[currentTarget] = 30;
        STAT.abandonCount++;
        STAT.log.push('t' + STAT.ticks + ' NO-PATH ' + currentTarget);
        currentTarget = null;
        dirHist = [];
      }
    }

    // 规则 2：右边是砖 → 炸
    if (at(s, s.col + 1, s.row) === '#') {
      var cands = ['left', 'up', 'down'];
      for (var j = 0; j < cands.length; j++) {
        var cd = cands[j], cdl = DELTA[cd];
        if (stand(s, s.col + cdl[0], s.row + cdl[1])) {
          STAT.bombs++;
          armed = true;
          STAT.bricksAtBomb = countBricks(s);
          STAT.log.push('t' + STAT.ticks + ' BOMB at ' + me + ' retreat ' + cd);
          recordDir(cd);
          return { dir: cd, bomb: true };
        }
      }
    }

    // 规则 3：走
    var can = canGoList(s);
    if (can.indexOf('right') >= 0) { recordDir('right'); return { dir: 'right' }; }
    if (can.length > 0) {
      var opp = OPP[lastDir];
      for (var k = 0; k < can.length; k++) {
        if (can[k] !== opp) { recordDir(can[k]); return { dir: can[k] }; }
      }
      recordDir(can[0]);
      return { dir: can[0] };
    }
    STAT.stuckTicks++;
    return { dir: 'down' };
  };

  window.__bmStats = function () {
    var p1 = STAT.pickups >= 1;
    var p2 = STAT.effectiveBombs >= 1;
    var p3 = STAT.abandonCount <= 3;
    var p4 = STAT.stuckTicks === 0;
    var allPass = p1 && p2 && p3 && p4;
    return {
      ticks: STAT.ticks,
      bombs: STAT.bombs,
      effectiveBombs: STAT.effectiveBombs,
      pickups: STAT.pickups,
      abandonCount: STAT.abandonCount,
      stuckTicks: STAT.stuckTicks,
      checks: {
        pickups_ge1: p1,
        effectiveBombs_ge1: p2,
        abandon_le3: p3,
        stuck_eq0: p4
      },
      verdict: allPass ? 'ALL PASS — 可以继续加层'
             : ('FAIL: ' + [
                 !p1 ? 'no pickup' : '',
                 !p2 ? 'no effective bomb' : '',
                 !p3 ? 'too many abandons' : '',
                 !p4 ? 'stuck' : ''
               ].filter(Boolean).join(', ')),
      log: STAT.log.slice(-14)
    };
  };

  window.__bmResetMin = function () {
    STAT.bombs = 0; STAT.effectiveBombs = 0; STAT.bricksAtBomb = -1;
    STAT.ticks = 0; STAT.stuckTicks = 0; STAT.abandonCount = 0;
    STAT.pickups = 0; STAT.lastPowers = -1; STAT.log = [];
    BLACKLIST = {}; dirHist = []; lastDir = ''; armed = false; currentTarget = null;
    return 'cleared';
  };
})();
