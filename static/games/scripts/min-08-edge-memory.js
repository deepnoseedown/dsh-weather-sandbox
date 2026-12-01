// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  min-08 —— 换根本不同的做法：记「边」，不检测「形状」
// ============================================================
//  min-07 实测：(10,0)↔(16,0) 来回跑，防横跳挡不住。
//
//  原因：我在「检测形状」。A-B-A 能挡，左三右五挡不住。
//        而形状是无限的，我永远追不上。
//
//  min-08 换法：不检测形状，改记「边走过几次」。
//
//    边 = 起点格 → 终点格
//    一条边走过 3 次 → 这条路封掉 → 换别的走
//
//  任何形状的循环，只要是重复走同样的边，都会被抓住。
//  不管它是两格往返、四格绕圈，还是左三右五的来回。
//
//  其余照抄 min-07（四邻检测、吃道具、20 局统计）。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var OPP = { left: 'right', right: 'left', up: 'down', down: 'up' };
  var R = 4;

  var MAX_GAMES = 20;
  var MAX_TICKS_PER_GAME = 25;
  var EDGE_LIMIT = 3;          // 同一条边走过几次就封

  var STAT = window.__bmRun20c || (window.__bmRun20c = {
    games: [], done: false,
    global: { bombs: 0, effectiveBombs: 0, pickups: 0, edgeBlocks: 0 }
  });

  var G = null;
  function newGame() {
    return {
      ticks: 0, bombs: 0, effectiveBombs: 0, pickups: 0, edgeBlocks: 0,
      bricksAtBomb: -1, armed: false, lastPowers: -1,
      lastLives: -1,
      edges: {},              // "from->to" -> count
      lastDir: ''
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
  function findPickups(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '+') out.push({ col: s.col - R + gx, row: s.row - R + gy });
    return out;
  }

  // ===== 核心：边的内存 =====
  function edgeKey(s, dir) {
    var d = DELTA[dir];
    return s.col + ',' + s.row + '>' + (s.col + d[0]) + ',' + (s.row + d[1]);
  }
  function edgeCount(g, s, dir) {
    return g.edges[edgeKey(s, dir)] || 0;
  }
  function markEdge(g, s, dir) {
    var k = edgeKey(s, dir);
    g.edges[k] = (g.edges[k] || 0) + 1;
  }
  // 可走方向，排除走过太多次的边
  function walkableDirs(s, g) {
    var out = [];
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      if (!stand(s, s.col + dd[0], s.row + dd[1])) continue;
      if (edgeCount(g, s, d) >= EDGE_LIMIT) continue;      // 这条路封了
      out.push(d);
    }
    return out;
  }

  // 放雷计划：四邻任意一边有砖 → 往最开阔的反方向退
  function findBombPlan(s, g) {
    var best = null, bestScore = -1e9;
    for (var i = 0; i < 4; i++) {
      var d = DIRS[i], dd = DELTA[d];
      if (at(s, s.col + dd[0], s.row + dd[1]) !== '#') continue;

      var rd = OPP[d], rdl = DELTA[rd];
      var rc = s.col + rdl[0], rr = s.row + rdl[1];
      if (!stand(s, rc, rr)) continue;
      if (edgeCount(g, s, rd) >= EDGE_LIMIT) continue;     // 退路也封了就不炸

      var exits = 0;
      for (var j = 0; j < 4; j++) {
        var jd = DIRS[j], jdl = DELTA[jd];
        if (stand(s, rc + jdl[0], rr + jdl[1])) exits++;
      }
      var score = exits * 10;
      if (score > bestScore) { bestScore = score; best = { dir: rd }; }
    }
    return best;
  }

  function endGame(reason) {
    STAT.games.push({
      reason: reason, ticks: G.ticks, bombs: G.bombs,
      eff: G.effectiveBombs, pick: G.pickups, blocks: G.edgeBlocks
    });
    STAT.global.bombs += G.bombs;
    STAT.global.effectiveBombs += G.effectiveBombs;
    STAT.global.pickups += G.pickups;
    STAT.global.edgeBlocks += G.edgeBlocks;
    if (STAT.games.length >= MAX_GAMES) STAT.done = true;
    G = null;
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;
    if (STAT.done) return null;
    if (!G) G = newGame();

    G.ticks++;
    var lives = (typeof s.lives === 'number') ? s.lives : 3;
    var bombsNow = (s.bombs || []).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    if (G.lastLives >= 0 && lives < G.lastLives) { endGame('death'); return null; }
    if (G.ticks >= MAX_TICKS_PER_GAME) { endGame('ticks'); return null; }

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

    function go(dir, bomb) {
      markEdge(G, s, dir);
      G.lastDir = dir;
      return bomb ? { dir: dir, bomb: true } : { dir: dir };
    }

    // 1. 吃道具（用可走方向过滤）
    var ps = findPickups(s);
    if (ps.length) {
      var okDirs = walkableDirs(s, G);
      for (var i = 0; i < okDirs.length; i++) {
        var d = okDirs[i], dd = DELTA[d];
        var nc = s.col + dd[0], nr = s.row + dd[1];
        if (at(s, nc, nr) === '+') return go(d);
      }
    }

    // 2. 四邻有砖 → 炸
    var plan = findBombPlan(s, G);
    if (plan) {
      G.bombs++;
      G.armed = true;
      G.bricksAtBomb = countBricks(s);
      return go(plan.dir, true);
    }

    // 3. 走：只用没被封的边
    var ok = walkableDirs(s, G);
    if (ok.length) {
      // 优先非反向
      var opp = OPP[G.lastDir];
      for (var j = 0; j < ok.length; j++) {
        if (ok[j] !== opp) return go(ok[j]);
      }
      return go(ok[0]);
    }

    // 4. 所有边走烂了 → 清空记忆，重新来（这是最后手段）
    G.edgeBlocks++;
    G.edges = {};
    var fallback = [];
    for (var k = 0; k < 4; k++) {
      var fd = DIRS[k], fdl = DELTA[fd];
      if (stand(s, s.col + fdl[0], s.row + fdl[1])) fallback.push(fd);
    }
    if (fallback.length) return go(fallback[0]);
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
      edgeLimit: EDGE_LIMIT,
      gamesPlayed: gs.length,
      bombs: stats(gs.map(function (x) { return x.bombs; })),
      effectiveBombs: stats(gs.map(function (x) { return x.eff; })),
      pickups: stats(gs.map(function (x) { return x.pick; })),
      edgeBlocks: stats(gs.map(function (x) { return x.blocks; })),
      reasons: gs.map(function (x) { return x.reason; }),
      global: STAT.global
    };
  };

  window.__bmResetRun20 = function () {
    STAT.games = []; STAT.done = false;
    STAT.global = { bombs: 0, effectiveBombs: 0, pickups: 0, edgeBlocks: 0 };
    G = null;
    return 'cleared';
  };
})();
