// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-04 —— 只加一个东西：防横跳
// ============================================================
//  min-03 加「吃道具」失败：(3,2)↔(4,2) 来回横跳，追一个够不着的道具。
//
//  所以我先不加功能，先加一个「防横跳」的机制。
//  这个机制必须足够简单，才不会再引入新问题。
//
//  做法：一个「放弃目标」的计数器。
//    每拍返回方向后，记下这个方向。
//    如果连续 4 拍都是「同方向的反方向」（即 A→B→A 模式），
//    就把当前目标标记为「放弃了」，下一拍不再追它。
//
//  放弃的目标进黑名单，30 拍内不再考虑。
//
//  这一版不加吃道具，只验证：防横跳机制本身能不能工作。
//  跑完看 stuckTicks 和日志里的 ABANDON 次数。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };
  var R = 4;

  var STAT = window.__bmMin4 || (window.__bmMin4 = {
    bombs: 0, effectiveBombs: 0, bricksAtBomb: -1,
    ticks: 0, stuckTicks: 0, abandonCount: 0, log: []
  });

  var BLACKLIST = {};          // 目标 key -> 剩余拍数
  var dirHist = [];            // 最近的方向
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

  // ===== 防横跳核心 =====
  function recordDir(d) {
    dirHist.push(d);
    if (dirHist.length > 5) dirHist.shift();
    lastDir = d;
  }
  function isPingPong() {
    // A,B,A,B 模式：最近 4 个方向里，1==3 且 2==4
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

    // 黑名单倒计时
    for (var bk in BLACKLIST) { if (--BLACKLIST[bk] <= 0) delete BLACKLIST[bk]; }

    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;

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

    if (bombsNow > 0) return { dir: lastDir || 'right' };

    // ===== 横跳检测：一旦检测到，放弃当前目标 =====
    if (isPingPong()) {
      abandonCurrentTarget();
    }

    // ===== 规则 1：吃道具（带黑名单）=====
    var ps = findPickups(s);
    if (ps.length) {
      var best = null, bestLen = 1e9;
      for (var i = 0; i < ps.length; i++) {
        var pk = ps[i].col + ',' + ps[i].row;
        if (BLACKLIST[pk]) continue;
        var d = Math.abs(ps[i].col - s.col) + Math.abs(ps[i].row - s.row);
        if (d < bestLen) { bestLen = d; best = ps[i]; }
      }
      if (best) {
        currentTarget = best.col + ',' + best.row;
        if (!(best.col === s.col && best.row === s.row)) {
          var stp = stepToward(s, best.col, best.row);
          if (stp) { recordDir(stp); return { dir: stp }; }
          // 路算不出来 → 也放弃
          BLACKLIST[currentTarget] = 30;
          STAT.abandonCount++;
          STAT.log.push('t' + STAT.ticks + ' NO-PATH ABANDON ' + currentTarget);
          currentTarget = null;
          dirHist = [];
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
          recordDir(cd);
          return { dir: cd, bomb: true };
        }
      }
    }

    // ===== 规则 3：往右走 / 换方向 / 原地 =====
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
    return {
      ticks: STAT.ticks,
      bombs: STAT.bombs,
      effectiveBombs: STAT.effectiveBombs,
      abandonCount: STAT.abandonCount,
      stuckTicks: STAT.stuckTicks,
      blacklistSize: Object.keys(BLACKLIST).length,
      verdict: STAT.abandonCount > 0 ? 'pingpong guard is firing' : 'no pingpong detected',
      log: STAT.log.slice(-14)
    };
  };

  window.__bmResetMin = function () {
    STAT.bombs = 0; STAT.effectiveBombs = 0; STAT.bricksAtBomb = -1;
    STAT.ticks = 0; STAT.stuckTicks = 0; STAT.abandonCount = 0; STAT.log = [];
    BLACKLIST = {}; dirHist = []; lastDir = ''; armed = false; currentTarget = null;
    return 'cleared';
  };
})();
