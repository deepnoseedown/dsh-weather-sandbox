// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-06 —— 连跑 20 局，跑完就停
// ============================================================
//  行为完全照抄 min-05（已通过四条检查）。
//  只加一件事：连跑 20 局，每局结束记一条，跑满就停。
//
//  一局结束的条件（任一）：
//    ① 死（lives 减少）
//    ② 本局满 25 拍
//    ③ 同一格连续停留 6 拍
//
//  20 局跑满后：
//    stop = true，decide 返回 null，不再行动
//    统计四个指标：bombs / effectiveBombs / pickups / stuckTicks
//    外加每局的原始记录
//
//  ★ 停下后 scriptStats 里会出现 summary，看到 "DONE 20/20" 就是跑完了。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };
  var R = 4;

  var MAX_GAMES = 20;
  var MAX_TICKS_PER_GAME = 25;
  var MAX_SAME_POS = 6;

  var STAT = window.__bmRun20 || (window.__bmRun20 = {
    games: [],
    done: false,
    global: { bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0 }
  });

  // ===== 本局状态 =====
  var G = null;
  function newGame() {
    return {
      ticks: 0, bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0,
      bricksAtBomb: -1, armed: false, lastPowers: -1,
      lastLives: -1, lastPos: '', samePos: 0,
      blacklist: {}, dirHist: [], lastDir: '', target: null,
      reason: ''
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
  function stepToward(s, tc, tr, bl) {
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
    if (t) {
      g.blacklist[t] = 30;
      g.abandonCount++;
      g.target = null;
    }
    g.dirHist = [];
  }

  // ===== 一局结束 =====
  function endGame(reason) {
    G.reason = reason;
    STAT.games.push({
      reason: reason,
      ticks: G.ticks,
      bombs: G.bombs,
      eff: G.effectiveBombs,
      pick: G.pickups,
      aband: G.abandonCount,
      stuck: G.stuckTicks
    });
    // 累加进全局
    STAT.global.bombs += G.bombs;
    STAT.global.effectiveBombs += G.effectiveBombs;
    STAT.global.pickups += G.pickups;
    STAT.global.abandonCount += G.abandonCount;
    STAT.global.stuckTicks += G.stuckTicks;

    if (STAT.games.length >= MAX_GAMES) {
      STAT.done = true;
    }
    G = null;
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;

    // ===== 跑满了 → 停 =====
    if (STAT.done) return null;

    if (!G) G = newGame();

    G.ticks++;
    var lives = (typeof s.lives === 'number') ? s.lives : 3;
    var me = s.col + ',' + s.row;
    var bombsNow = (s.bombs || []).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    // ===== 结束判定（都在动作之前）=====
    if (G.lastLives >= 0 && lives < G.lastLives) { endGame('death'); return null; }
    if (G.ticks >= MAX_TICKS_PER_GAME) { endGame('ticks'); return null; }

    if (G.lastPos === me) G.samePos++; else G.samePos = 0;
    G.lastPos = me;
    if (G.samePos >= MAX_SAME_POS) { endGame('stuckpos'); return null; }

    for (var bk in G.blacklist) { if (--G.blacklist[bk] <= 0) delete G.blacklist[bk]; }

    // ===== 记账 =====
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
        var stp = stepToward(s, best.col, best.row, G.blacklist);
        if (stp) { recordDir(G, stp); return { dir: stp }; }
        abandon(G, G.target);
      }
    }

    // 2. 右边是砖 → 炸
    if (at(s, s.col + 1, s.row) === '#') {
      var cands = ['left', 'up', 'down'];
      for (var j = 0; j < cands.length; j++) {
        var cd = cands[j], cdl = DELTA[cd];
        if (stand(s, s.col + cdl[0], s.row + cdl[1])) {
          G.bombs++;
          G.armed = true;
          G.bricksAtBomb = countBricks(s);
          recordDir(G, cd);
          return { dir: cd, bomb: true };
        }
      }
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
    var mean = sum / arr.length;
    var v = 0;
    for (var j = 0; j < arr.length; j++) v += (arr[j] - mean) * (arr[j] - mean);
    var sd = Math.sqrt(v / arr.length);
    return {
      mean: Math.round(mean * 100) / 100,
      sd: Math.round(sd * 100) / 100,
      min: min, max: max,
      vals: arr
    };
  }

  window.__bmStats = function () {
    var gs = STAT.games;
    var status = STAT.done
      ? ('DONE ' + gs.length + '/' + MAX_GAMES)
      : ('running ' + gs.length + '/' + MAX_GAMES + (G ? (' (this game t' + G.ticks + ')') : ''));

    return {
      status: status,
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
    STAT.games = [];
    STAT.done = false;
    STAT.global = { bombs: 0, effectiveBombs: 0, pickups: 0, abandonCount: 0, stuckTicks: 0 };
    G = null;
    return 'cleared';
  };
})();
