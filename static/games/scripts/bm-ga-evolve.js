// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-ga-evolve —— 遗传算法版
// ============================================================
//  上一版（bm-evolve）是"手工打分表"：权重我凭感觉填的。
//  这一版把权重变成「基因组」，让程序自己搜。
//
//  做法（标准遗传算法，不掺水）：
//    ① 基因组 = 5 个可调参数
//    ② 适应度 = 一局结束时的净产出（炸砖数×10 + 杀敌×30 + 捡道具×50 - 死亡×200）
//    ③ 选择   = 每代跑 N 个个体，留最好的 2 个
//    ④ 交叉   = 两个父代参数相加取平均
//    ⑤ 变异   = 子代每个参数有 30% 概率 ±10%
//
//  参数：
//    bombThreshold  放雷激进度     0.1 ~ 1.0
//    seekRange      追敌最大距离   2 ~ 10
//    escapeMargin   撤离要求距离   1 ~ 3
//    pickupBias     道具权重       0 ~ 3
//    stuckLimit     判卡住的拍数   2 ~ 8
//
//  ⚠ 关键限制：runBot 每局重加载脚本，window 会清。
//  所以进化状态存在 window.__bmGA 里，同一页面内多次 start/runBot 才有效。
//  跨页面持久化需要外部存文件 —— 那是下一步。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  // ===== 基因组 =====
  var GENE_RANGES = {
    bombThreshold: [0.1, 1.0],
    seekRange: [2, 10],
    escapeMargin: [1, 3],
    pickupBias: [0, 3],
    stuckLimit: [2, 8]
  };
  var GENE_KEYS = ['bombThreshold', 'seekRange', 'escapeMargin', 'pickupBias', 'stuckLimit'];

  function randomGene() {
    var g = {};
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i];
      var r = GENE_RANGES[k];
      g[k] = r[0] + Math.random() * (r[1] - r[0]);
    }
    return g;
  }
  function clampGene(g) {
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i];
      var r = GENE_RANGES[k];
      if (g[k] < r[0]) g[k] = r[0];
      if (g[k] > r[1]) g[k] = r[1];
    }
    return g;
  }
  function crossover(a, b) {
    var g = {};
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i];
      g[k] = (a[k] + b[k]) / 2;
    }
    return clampGene(g);
  }
  function mutate(g) {
    for (var i = 0; i < GENE_KEYS.length; i++) {
      var k = GENE_KEYS[i];
      if (Math.random() < 0.3) {
        var r = GENE_RANGES[k];
        var delta = (r[1] - r[0]) * 0.1;
        g[k] += (Math.random() * 2 - 1) * delta;
      }
    }
    return clampGene(g);
  }
  function fitness(stat) {
    return stat.breaks * 10 + stat.kills * 30 + stat.pickups * 50 - stat.deaths * 200;
  }

  // ===== 进化状态 =====
  var GA = window.__bmGA || (window.__bmGA = {
    generation: 0,
    population: [],
    current: null,
    currentIdx: 0,
    history: [],
    best: null
  });

  if (!GA.population.length) {
    for (var i = 0; i < 6; i++) GA.population.push(randomGene());
    GA.current = GA.population[0];
    GA.currentIdx = 0;
  }

  var GENES = GA.current;

  // ===== 局内统计 =====
  var stat = { breaks: 0, kills: 0, pickups: 0, deaths: 0, ticks: 0, stuck: 0, bombs: 0 };
  var lastBricks = -1, lastEnemies = -1, lastLives = -1, lastScore = 0;
  var pendingBomb = null, bombCd = 0;
  var lastPos = '', sameCount = 0;
  var finished = false;

  // ---- 基础函数 ----
  function at(st, c, r) {
    var gx = c - (st.col - R), gy = r - (st.row - R);
    var g = st.grid;
    if (!g || !g[gy] || g[gy][gx] === undefined) return ' ';
    return g[gy][gx];
  }
  function stand(st, c, r) {
    var ch = at(st, c, r);
    return ch === '.' || ch === '+' || ch === 'D';
  }
  function fire(st) {
    if (typeof st.fire === 'number' && st.fire > 0) return st.fire;
    if (typeof st.firepower === 'number' && st.firepower > 0) return st.firepower;
    return 1;
  }
  function blast(st, c, r) {
    var p = fire(st);
    var s = {}; s[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(st, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        s[nc + ',' + nr] = 1;
      }
    }
    return s;
  }
  function danger(st) {
    var a = {};
    for (var i = 0; i < (st.bombs || []).length; i++) {
      var m = blast(st, st.bombs[i].col, st.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  // 撤离：用基因里的 escapeMargin
  function escapeFirst(st, c, r) {
    var margin = Math.round(GENES.escapeMargin);
    var forbid = danger(st);
    var mine = blast(st, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {};
    seen[c + ',' + r] = 1;
    var h = 0, t2 = null, t3 = null;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        var manh = Math.abs(cc - c) + Math.abs(rr - r);
        var exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (stand(st, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (manh >= margin && exits >= 1) return f;
        if (manh >= 1 && exits >= 1 && !t2) t2 = f;
        if (!t3) t3 = f;
      }
      if (dd >= 4) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(st, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return t2 || t3 || null;
  }
  function reachMap(st) {
    var ds = danger(st);
    var dist = {}, first = {};
    dist[st.col + ',' + st.row] = 0;
    var q = [[st.col, st.row, null]];
    var h = 0;
    while (h < q.length && h < 600) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      var key = cc + ',' + rr, dcur = dist[key];
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], k2 = nc + ',' + nr;
        if (dist[k2] !== undefined) continue;
        if (!stand(st, nc, nr) || ds[k2]) continue;
        dist[k2] = dcur + 1;
        first[k2] = f || DIRS[n];
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return { dist: dist, first: first };
  }
  function scanEnemies(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        var ch = st.grid[gy][gx];
        if (ch === 'b' || ch === 'o' || ch === 'E') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function scanPickups(st) {
    var out = [];
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '+') out.push({ col: st.col - R + gx, row: st.row - R + gy });
      }
    }
    return out;
  }
  function countBricks(st) {
    var n = 0;
    for (var gy = 0; gy < st.grid.length; gy++) {
      for (var gx = 0; gx < st.grid[gy].length; gx++) {
        if (st.grid[gy][gx] === '#') n++;
      }
    }
    return n;
  }
  function curScore(st) {
    if (typeof st.stageScore === 'number') return st.stageScore;
    if (typeof st.score === 'number') return st.score;
    return 0;
  }

  // 一局结束 → 记录适应度 → 进入下一个个体
  function endIndividual(st) {
    if (finished) return;
    finished = true;
    var f = fitness(stat);
    GA.history.push({
      gene: JSON.parse(JSON.stringify(GENES)),
      fitness: f,
      stat: { b: stat.breaks, k: stat.kills, p: stat.pickups, d: stat.deaths, t: stat.ticks }
    });
    GA.currentIdx++;

    if (GA.currentIdx >= GA.population.length) {
      // 一代结束 → 选择 + 交叉 + 变异
      GA.history.sort(function (a, b) { return b.fitness - a.fitness; });
      var best2 = [GA.history[0].gene, GA.history[1] ? GA.history[1].gene : GA.history[0].gene];
      GA.best = GA.history[0];
      GA.generation++;

      var next = [best2[0], best2[1]];    // 精英保留
      while (next.length < GA.population.length) {
        var child = crossover(best2[0], best2[1]);
        mutate(child);
        next.push(child);
      }
      GA.population = next;
      GA.currentIdx = 0;
      GA.history = [];
    }
    GA.current = GA.population[GA.currentIdx];
    GENES = GA.current;
    // 重置本局统计
    stat = { breaks: 0, kills: 0, pickups: 0, deaths: 0, ticks: 0, stuck: 0, bombs: 0 };
    lastBricks = -1; lastEnemies = -1; lastLives = -1; lastScore = 0;
    pendingBomb = null; lastPos = ''; sameCount = 0;
  }

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    if (lastPos === me) sameCount++; else sameCount = 0;
    lastPos = me;
    stat.ticks++;

    var bricks = countBricks(st);
    var enemies = scanEnemies(st).length;
    var lives = (typeof st.lives === 'number') ? st.lives : 3;
    var score = curScore(st);

    // 局结束检测
    if ((lastLives >= 0 && lives > lastLives) || (lastScore > 0 && score === 0)) {
      endIndividual(st);
      return null;
    }

    // 账
    if (lastBricks >= 0 && bricks < lastBricks) stat.breaks += (lastBricks - bricks);
    if (lastEnemies >= 0 && enemies < lastEnemies) stat.kills += (lastEnemies - enemies);
    if (lastLives >= 0 && lives < lastLives) stat.deaths += (lastLives - lives);
    if (sameCount >= Math.round(GENES.stuckLimit)) stat.stuck++;

    lastBricks = bricks; lastEnemies = enemies; lastLives = lives; lastScore = score;
    if (pendingBomb && (st.bombs || []).length === 0) pendingBomb = null;

    // ==== 用基因驱动的决策 ====
    var ds = danger(st);
    if (ds[me]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = st.col + d[0], nr = st.row + d[1];
        if (stand(st, nc, nr) && !ds[nc + ',' + nr]) return { dir: DIRS[i] };
      }
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(st, st.col + dj[0], st.row + dj[1])) return { dir: DIRS[j] };
      }
      return { dir: 'down' };
    }
    if ((st.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = st.col + da[0], nra = st.row + da[1];
        if (stand(st, na, nra) && !ds[na + ',' + nra]) return { dir: DIRS[a] };
      }
      return { dir: 'down' };
    }

    var rm = reachMap(st);

    // 道具（权重由基因决定）
    var ps = scanPickups(st);
    if (ps.length && GENES.pickupBias > 0.5) {
      var pk = null, pkd = Infinity;
      for (var pi = 0; pi < ps.length; pi++) {
        var dk = rm.dist[ps[pi].col + ',' + ps[pi].row];
        if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[pi]; }
      }
      if (pk) {
        var fp = rm.first[pk.col + ',' + pk.row];
        if (fp) { stat.pickups++; return { dir: fp }; }
      }
    }

    // 放雷（阈值由基因决定）
    if (bombCd === 0 && Math.random() < GENES.bombThreshold) {
      var es = scanEnemies(st);
      var b = blast(st, st.col, st.row);
      var near = 0, brickNear = 0;
      for (var ei = 0; ei < es.length; ei++) if (b[es[ei].col + ',' + es[ei].row]) near++;
      for (var bi = 0; bi < 4; bi++) {
        var dbb = DELTA[DIRS[bi]];
        if (at(st, st.col + dbb[0], st.row + dbb[1]) === '#') { brickNear = 1; break; }
      }
      if (near > 0 || brickNear > 0) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) {
          bombCd = 3; stat.bombs++;
          pendingBomb = { col: st.col, row: st.row };
          return { dir: e0, bomb: true };
        }
      }
    }

    // 找炸点（追敌范围由基因决定）
    var best = null, bestScore = -1e9;
    var range = GENES.seekRange;
    for (var k2 in rm.dist) {
      if (k2 === me) continue;
      if (rm.dist[k2] > range) continue;
      if (!escapeFirst(st, k2.split(',')[0] | 0, k2.split(',')[1] | 0)) continue;
      var p2 = k2.split(','), c = +p2[0], r = +p2[1];
      var b2 = blast(st, c, r);
      var es2 = scanEnemies(st);
      var kc = 0;
      for (var e2 = 0; e2 < es2.length; e2++) if (b2[es2[e2].col + ',' + es2[e2].row]) kc++;
      var bc = 0;
      for (var q2 = 0; q2 < 4; q2++) {
        var dq2 = DELTA[DIRS[q2]];
        if (at(st, c + dq2[0], r + dq2[1]) === '#') bc++;
      }
      if (kc === 0 && bc === 0) continue;
      var sc = kc * 200 + bc * 40 - rm.dist[k2] * 10;
      if (sc > bestScore) { bestScore = sc; best = { dir: rm.first[k2] }; }
    }
    if (best && best.dir) return { dir: best.dir };

    // 追敌
    var es3 = scanEnemies(st);
    if (es3.length) {
      var tgt = es3[0], td = Infinity;
      for (var t = 0; t < es3.length; t++) {
        var dkt = rm.dist[es3[t].col + ',' + es3[t].row];
        if (dkt !== undefined && dkt < td) { td = dkt; tgt = es3[t]; }
      }
      for (var q3 = 0; q3 < 4; q3++) {
        var dq3 = DELTA[DIRS[q3]];
        var ac = tgt.col + dq3[0], ar = tgt.row + dq3[1];
        var fq = rm.first[ac + ',' + ar];
        if (fq) return { dir: fq };
      }
    }

    var farDir = null, farD = -1;
    for (var kk in rm.dist) {
      if (rm.dist[kk] > farD) { farD = rm.dist[kk]; farDir = rm.first[kk]; }
    }
    if (farDir) return { dir: farDir };

    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (stand(st, st.col + dy[0], st.row + dy[1])) return { dir: DIRS[y] };
    }
    return { dir: 'down' };
  };

  window.__bmStats = function () {
    return {
      gen: GA.generation,
      idx: GA.currentIdx,
      total: GA.population.length,
      genes: {
        bomb: Math.round(GENES.bombThreshold * 100) / 100,
        seek: Math.round(GENES.seekRange * 10) / 10,
        esc: Math.round(GENES.escapeMargin * 10) / 10,
        pick: Math.round(GENES.pickupBias * 10) / 10,
        stuck: Math.round(GENES.stuckLimit * 10) / 10
      },
      thisRun: { b: stat.breaks, k: stat.kills, p: stat.pickups, d: stat.deaths, t: stat.ticks },
      best: GA.best ? { fit: GA.best.fitness, gene: GA.best.gene } : null
    };
  };

  window.__bmEndGame = function () { endIndividual(null); };
})();
