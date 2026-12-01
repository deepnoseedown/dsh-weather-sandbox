// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-07 —— 只改一处：把「右边是砖」换成「四邻任意一边是砖」
// ============================================================
//  min-06 实测 10 局：9 局零炸弹。
//  轨迹全是「往右走 → 撞墙 → 四格绕圈 → 25 拍上限结束」。
//  reasons 全是 "ticks"，一颗雷不放。
//
//  根因：规则写死成「右边是砖才炸」。走到墙边，右边再也不会是砖，
//        这条规则永远不触发，于是只能绕圈等时间耗尽。
//
//  v7 唯一改动：
//    检查四个方向，任何一个方向是砖 → 朝反方向退 → 放雷。
//    优先选「退路最开阔」的那个方向。
//
//  其余完全照抄 min-06（含 20 局统计、防横跳、账本）。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };
  var R = 4;

  var MAX_GAMES = 20;
  var MAX_TICKS_PER_GAME = 25;
  var MAX_SAME_POS = 6;

  var STAT = window.__bmRun20b || (window.__bmRun20b = {
    games: [], done: false,
    global: { bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0 }
  });

  var G = null;
  function newGame() {
    return {
      ticks: 0, bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0,
      bricksAtBomb: -1, armed: false, lastPowers: -1,
      lastLives: -1, lastPos: '', samePos: 0,
      blacklist: {}, dirHist: [], lastDir: '', target: null, reason: ''
    };
  }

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
    var danger = {};
    for (var i = 0; i < (s.bombs || []).length; i++) {
      var b = s.bombs[i];
      danger[b.col + ',' + b.row] = 1;
      for (var k = 0; k < 4; k++) {
        var dd = DELTA[DIRS[k]];
        danger[(b.col + dd[0]) + ',' + (b.row + dd[1])] = 1;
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
        if (danger[key] && !(nc === tc && nr === tr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || d]);
      }
    }
    return null;
  }

  function recordDir(g, d) {
    g.dirHist.push(d);
    if (g.dirHist.length > 5) g.dirHist.shift();
    g.lastDir = d;
  }
  function isPingPong(g) {
    if (g.dirHist.length < 4) return false;
    var n = g.dirHist.length;
    return g.dirHist[n - 1] === g.dirHist[n - 3] && g.dirHist[n - 2] === g.dirHist[n - 4];
  }
  function abandon(g, t) {
    if (t) { g.blacklist[t] = 30; g.abandonCount++; g.target = null; }
    g.dirHist = [];
  }

  // ===== 核心改动：找「哪边有砖」+「往哪退」 =====
  function findBombPlan(s) {
    var best = null, bestScore = -1e9;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      var bc = s.col + dd[0], br = s.row + dd[1];
      if (at(s, bc, br) !== '#') continue;         // 这个方向不是砖
      // 往反方向退
      var rd = OPP[d], rdl = DELTA[rd];
      var rc = s.col + rdl[0], rr = s.row + rdl[1];
      if (!stand(s, rc, rr)) continue;             // 反方向退不了

      // 退路有多开阔？数一下退到那格之后还有几个出口
      var exits = 0;
      for (var j = 0; j < 4; j++) {
        var jd = DIRS[j], jdl = DELTA[jd];
        if (stand(s, rc + jdl[0], rr + jdl[1])) exits++;
      }
      var score = exits * 10;
      if (score > bestScore) { bestScore = score; best = { dir: rd, brick: d }; }
    }
    // 没有「砖在对侧」的情况 → 试「砖在侧面，往另一个方向退」
    if (!best) {
      for (var m = 0; m < 4; m++) {
        var md = DIRS[m], mdl = DELTA[md];
        if (at(s, s.col + mdl[0], s.row + mdl[1]) !== '#') continue;
        // 四个方向里找能站的（除了朝向砖的那个）
        for (var n2 = 0; n2 < 4; n2++) {
          var nd = DIRS[n2];
          if (nd === md) continue;
          var ndl = DELTA[nd];
          var nc2 = s.col + ndl[0], nr2 = s.row + ndl[1];
          if (!stand(s, nc2, nr2)) continue;
          var exits2 = 0;
          for (var p2 = 0; p2 < 4; p2++) {
            var pd = DIRS[p2], pdl = DELTA[pd];
            if (stand(s, nc2 + pdl[0], nr2 + pdl[1])) exits2++;
          }
          var sc2 = exits2 * 5;
          if (sc2 > bestScore) { bestScore = sc2; best = { dir: nd, brick: md }; }
        }
        break;
      }
    }
    return best;
  }

  function endGame(reason) {
    G.reason = reason;
    STAT.games.push({
      reason: reason, ticks: G.ticks, bombs: G.bombs,
      eff: G.effectiveBombs, pick: G.pickups, aband: G.abandonCount, stuck: G.stuckTicks
    });
    STAT.global.bombs += G.bombs;
    STAT.global.effectiveBombs += G.effectiveBombs;
    STAT.global.pickups += G.pickups;
    STAT.global.abandonCount += G.abandonCount;
    STAT.global.stuckTicks += G.stuckTicks;
    if (STAT.games.length >= MAX_GAMES) STAT.done = true;
    G = null;
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    if (STAT.done) return null;
    if (!G) G = newGame();

    G.ticks++;
    var lives = (typeof s.lives === 'number') ? s.lives : 3;
    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    if (G.lastLives >= 0 && lives < G.lastLives) { endGame('death'); return null; }
    if (G.ticks >= MAX_TICKS_PER_GAME) { endGame('ticks'); return null; }

    if (G.lastPos === me) G.samePos++; else G.samePos = 0;
    G.lastPos = me;
    if (G.samePos >= MAX_SAME_POS) { endGame('stuckpos'); return null; }

    for (var bk in G.blacklist) { if (--G.blacklist[bk] <= 0) delete G.blacklist[bk]; }

    if (G.lastPowers >= 0 && powers > G.lastPowers) G.pickups += (powers - G.lastPowers);
    G.lastPowers = powers;

    if (G.armed && bombsNow === 0) {
      var now = countBricks(s);
      if (G.bricksAtBomb >= 0 && now < G.bricksAtBomb) G.effectiveBombs++;
      G.armed = false;
      G.bricksAtBomb = -1;
    }

    G.lastLives = lives;
    if (bombsNow > 0) return { dir: G.lastDir || 'right' };

    if (isPingPong(G)) abandon(G, G.target);

    // 1. 吃道具
    var ps = findPickups(s);
    if (ps.length) {
      var best = null, bestLen = 1e9;
      for (var i = 0; i < ps.length; i++) {
        var pk = ps[i].col + ',' + ps[i].row;
        if (G.blacklist[pk]) continue;
        var d = Math.abs(ps[i].col - s.col) + Math.abs(ps[i].row - s.row);
        if (d < bestLen) { bestLen = d; best = ps[i]; }
      }
      if (best && !(best.col === s.col && best.row === s.row)) {
        G.target = best.col + ',' + best.row;
        var stp = stepToward(s, best.col, best.row);
        if (stp) { recordDir(G, stp); return { dir: stp }; }
        abandon(G, G.target);
      }
    }

    // 2. ★ 四邻任意一边有砖 → 炸
    var plan = findBombPlan(s);
    if (plan) {
      G.bombs++;
      G.armed = true;
      G.bricksAtBomb = countBricks(s);
      recordDir(G, plan.dir);
      return { dir: plan.dir, bomb: true };
    }

    // 3. 走
    var can = canGoList(s);
    if (can.indexOf('right') >= 0) { recordDir(G, 'right'); return { dir: 'right' }; }
    if (can.length > 0) {
      var opp = OPP[G.lastDir];
      for (var k = 0; k < can.length; k++) {
        if (can[k] !== opp) { recordDir(G, can[k]); return { dir: can[k] }; }
      }
      recordDir(G, can[0]);
      return { dir: can[0] };
    }
    G.stuckTicks++;
    return { dir: 'down' };
  };

  function stats(arr) {
    if (!arr.length) return null;
    var sum = 0, min = 1e9, max = -1e9;
    for (var i = 0; i < arr.length; i++) {
      sum += arr[i];
      if (arr[i] < min) min = arr[i];
      if (arr[i] > max) max = arr[i];
    }
    var mean = sum / arr.length, v = 0;
    for (var j = 0; j < arr.length; j++) v += (arr[j] - mean) * (arr[j] - mean);
    var sd = Math.sqrt(v / arr.length);
    return { mean: Math.round(mean * 100) / 100, sd: Math.round(sd * 100) / 100, min: min, max: max, vals: arr };
  }

  window.__bmStats = function () {
    var gs = STAT.games;
    return {
      status: STAT.done ? ('DONE ' + gs.length + '/' + MAX_GAMES)
                        : ('running ' + gs.length + '/' + MAX_GAMES + (G ? (' (t' + G.ticks + ')') : '')),
      gamesPlayed: gs.length,
      bombs: stats(gs.map(function (x) { return x.bombs; })),
      effectiveBombs: stats(gs.map(function (x) { return x.eff; })),
      pickups: stats(gs.map(function (x) { return x.pick; })),
      abandons: stats(gs.map(function (x) { return x.aband; })),
      stuckTicks: stats(gs.map(function (x) { return x.stuck; })),
      reasons: gs.map(function (x) { return x.reason; }),
      global: STAT.global
    };
  };

  window.__bmResetRun20 = function () {
    STAT.games = []; STAT.done = false;
    STAT.global = { bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0 };
    G = null;
    return 'cleared';
  };
})();
