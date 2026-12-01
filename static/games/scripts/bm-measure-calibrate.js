// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-measure-calibrate —— 先校准尺子，再谈进化
// ============================================================
//  问一个问题：同一套基因，连跑五局，分数差多少？
//
//  差很多 → 尺子是噪声，进化全白搭
//  差很少 → 尺子能用，进化才有意义
//
//  做法：
//    -- 基因固定，永远不换（这是关键，杜绝任何进化干扰）
//    -- 每局结束（死 / 超时 / 卡住）记一次分数
//    -- 不换代，只统计分布
//
//  基因固定为：
//    bomb=0.5  seek=5  esc=2  pick=1.5  stuck=4
//  这一组是「中间值」，不代表最优，只求可复现。
//
//  每局的结束条件（三个，任一触发）：
//    ① 死（lives 减少）
//    ② 同一方向连续 8 次
//    ③ 本局累计调用 40 次
//
//  用「本局调用次数」而不是游戏时钟 —— 时钟字段靠不住，
//  调用次数是 decide 自己被调了几次，绝对不会错。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  // ===== 固定基因：不进化，只测量 =====
  var GENES = {
    bombThreshold: 0.5,
    seekRange: 5,
    escapeMargin: 2,
    pickupBias: 1.5,
    stuckLimit: 4
  };

  var MAX_TICKS = 40;
  var SAME_DIR_LIMIT = 8;

  // ===== 全局实验状态 =====
  var CAL = window.__bmCal;
  if (!CAL || CAL.version !== 1) {
    CAL = window.__bmCal = {
      version: 1,
      runs: [],          // 每局的记录
      done: false
    };
  }

  // ===== 本局 =====
  var RUN = null;

  function newRun() {
    return {
      ticks: 0,
      breaks: 0, kills: 0, pickups: 0, deaths: 0, bombs: 0,
      lastBricks: -1, lastEnemies: -1, lastLives: -1, lastPowers: -1,
      bombCd: 0,
      lastDir: '', sameDir: 0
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
  function fire(s) {
    if (typeof s.fire === 'number' && s.fire > 0) return s.fire;
    if (typeof s.firepower === 'number' && s.firepower > 0) return s.firepower;
    return 1;
  }
  function blast(s, c, r) {
    var p = fire(s), out = {}; out[c + ',' + r] = 1;
    for (var i = 0; i < 4; i++) {
      var d = DELTA[DIRS[i]];
      for (var k = 1; k <= p; k++) {
        var nc = c + d[0] * k, nr = r + d[1] * k;
        var ch = at(s, nc, nr);
        if (ch === '#' || ch === ' ' || ch === 'X') break;
        out[nc + ',' + nr] = 1;
      }
    }
    return out;
  }
  function danger(s) {
    var a = {};
    for (var i = 0; i < (s.bombs || []).length; i++) {
      var m = blast(s, s.bombs[i].col, s.bombs[i].row);
      for (var k in m) a[k] = 1;
    }
    return a;
  }
  function escapeFirst(s, c, r) {
    var margin = GENES.escapeMargin;
    var forbid = danger(s), mine = blast(s, c, r);
    for (var k in mine) forbid[k] = 1;
    var q = [[c, r, null, 0]], seen = {}, h = 0, t2 = null, t3 = null;
    seen[c + ',' + r] = 1;
    while (h < q.length && h < 400) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2], dd = cur[3];
      if (f && !forbid[cc + ',' + rr]) {
        var manh = Math.abs(cc - c) + Math.abs(rr - r), exits = 0;
        for (var i = 0; i < 4; i++) {
          var d0 = DELTA[DIRS[i]];
          var n0c = cc + d0[0], n0r = rr + d0[1];
          if (stand(s, n0c, n0r) && !forbid[n0c + ',' + n0r]) exits++;
        }
        if (manh >= margin && exits >= 1) return f;
        if (manh >= 1 && exits >= 1 && !t2) t2 = f;
        if (!t3) t3 = f;
      }
      if (dd >= 4) continue;
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], key = nc + ',' + nr;
        if (seen[key] || !stand(s, nc, nr)) continue;
        seen[key] = 1;
        q.push([nc, nr, f || DIRS[n], dd + 1]);
      }
    }
    return t2 || t3 || null;
  }
  function reachMap(s) {
    var ds = danger(s), dist = {}, first = {};
    dist[s.col + ',' + s.row] = 0;
    var q = [[s.col, s.row, null]], h = 0;
    while (h < q.length && h < 600) {
      var cur = q[h++], cc = cur[0], rr = cur[1], f = cur[2];
      var key = cc + ',' + rr, dcur = dist[key];
      for (var n = 0; n < 4; n++) {
        var d = DELTA[DIRS[n]];
        var nc = cc + d[0], nr = rr + d[1], k2 = nc + ',' + nr;
        if (dist[k2] !== undefined) continue;
        if (!stand(s, nc, nr) || ds[k2]) continue;
        dist[k2] = dcur + 1; first[k2] = f || DIRS[n];
        q.push([nc, nr, f || DIRS[n]]);
      }
    }
    return { dist: dist, first: first };
  }
  function scanEnemies(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++) {
        var ch = s.grid[gy][gx];
        if (ch === 'b' || ch === 'o' || ch === 'E') out.push({ col: s.col - R + gx, row: s.row - R + gy });
      }
    return out;
  }
  function scanPickups(s) {
    var out = [];
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '+') out.push({ col: s.col - R + gx, row: s.row - R + gy });
    return out;
  }
  function countBricks(s) {
    var n = 0;
    for (var gy = 0; gy < s.grid.length; gy++)
      for (var gx = 0; gx < s.grid[gy].length; gx++)
        if (s.grid[gy][gx] === '#') n++;
    return n;
  }

  function endRun(reason) {
    var rec = {
      reason: reason,
      ticks: RUN.ticks,
      b: RUN.breaks, k: RUN.kills, p: RUN.pickups, d: RUN.deaths, bombs: RUN.bombs,
      // 三个指标分开记，不合成一个分数
      scoreB: RUN.breaks,
      scoreK: RUN.kills,
      scoreT: RUN.ticks
    };
    CAL.runs.push(rec);
    RUN = null;
  }

  window.__bomberDecide = function (s) {
    if (!s || !s.grid) return null;

    if (!RUN) RUN = newRun();

    // ===== 只用"调用次数"当闹钟 =====
    RUN.ticks++;

    var lives = (typeof s.lives === 'number') ? s.lives : 3;

    if (RUN.lastLives >= 0 && lives < RUN.lastLives) {
      RUN.deaths += (RUN.lastLives - lives);
      endRun('death');
      return null;
    }
    if (RUN.ticks >= MAX_TICKS) { endRun('ticks'); return null; }
    if (RUN.sameDir >= SAME_DIR_LIMIT) { endRun('stuck'); return null; }

    var me = s.col + ',' + s.row;
    if (RUN.bombCd > 0) RUN.bombCd--;

    var bricks = countBricks(s);
    var enemies = scanEnemies(s).length;
    var powers = Array.isArray(s.powers) ? s.powers.length : 0;

    if (RUN.lastPowers >= 0 && powers > RUN.lastPowers) RUN.pickups += (powers - RUN.lastPowers);
    if (RUN.lastBricks >= 0 && bricks < RUN.lastBricks) RUN.breaks += (RUN.lastBricks - bricks);
    if (RUN.lastEnemies >= 0 && enemies < RUN.lastEnemies) RUN.kills += (RUN.lastEnemies - enemies);

    RUN.lastBricks = bricks; RUN.lastEnemies = enemies;
    RUN.lastLives = lives; RUN.lastPowers = powers;

    function out(dir, bomb) {
      if (dir === RUN.lastDir) RUN.sameDir++;
      else { RUN.lastDir = dir; RUN.sameDir = 0; }
      return bomb ? { dir: dir, bomb: true } : { dir: dir };
    }

    var ds = danger(s);
    if (ds[me]) {
      for (var i = 0; i < 4; i++) {
        var d = DELTA[DIRS[i]];
        var nc = s.col + d[0], nr = s.row + d[1];
        if (stand(s, nc, nr) && !ds[nc + ',' + nr]) return out(DIRS[i]);
      }
      for (var j = 0; j < 4; j++) {
        var dj = DELTA[DIRS[j]];
        if (stand(s, s.col + dj[0], s.row + dj[1])) return out(DIRS[j]);
      }
      return out('down');
    }
    if ((s.bombs || []).length > 0) {
      for (var a = 0; a < 4; a++) {
        var da = DELTA[DIRS[a]];
        var na = s.col + da[0], nra = s.row + da[1];
        if (stand(s, na, nra) && !ds[na + ',' + nra]) return out(DIRS[a]);
      }
      return out('down');
    }

    var rm = reachMap(s);

    var ps = scanPickups(s);
    if (ps.length && GENES.pickupBias > 0.5) {
      var pk = null, pkd = Infinity;
      for (var pi = 0; pi < ps.length; pi++) {
        var dk = rm.dist[ps[pi].col + ',' + ps[pi].row];
        if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[pi]; }
      }
      if (pk) {
        var fp = rm.first[pk.col + ',' + pk.row];
        if (fp) return out(fp);
      }
    }

    if (RUN.bombCd === 0 && Math.random() < GENES.bombThreshold) {
      var es = scanEnemies(s), b = blast(s, s.col, s.row);
      var near = 0, brickNear = 0;
      for (var ei = 0; ei < es.length; ei++) if (b[es[ei].col + ',' + es[ei].row]) near++;
      for (var bi = 0; bi < 4; bi++) {
        var dbb = DELTA[DIRS[bi]];
        if (at(s, s.col + dbb[0], s.row + dbb[1]) === '#') { brickNear = 1; break; }
      }
      if (near > 0 || brickNear > 0) {
        var e0 = escapeFirst(s, s.col, s.row);
        if (e0) { RUN.bombCd = 3; RUN.bombs++; return out(e0, true); }
      }
    }

    var best = null, bestScore = -1e9, range = GENES.seekRange;
    for (var k2 in rm.dist) {
      if (k2 === me || rm.dist[k2] > range) continue;
      var p2 = k2.split(','), c = +p2[0], r = +p2[1];
      if (!escapeFirst(s, c, r)) continue;
      var b2 = blast(s, c, r), es2 = scanEnemies(s), kc = 0;
      for (var e2 = 0; e2 < es2.length; e2++) if (b2[es2[e2].col + ',' + es2[e2].row]) kc++;
      var bc = 0;
      for (var q2 = 0; q2 < 4; q2++) {
        var dq2 = DELTA[DIRS[q2]];
        if (at(s, c + dq2[0], r + dq2[1]) === '#') bc++;
      }
      if (kc === 0 && bc === 0) continue;
      var sc = kc * 200 + bc * 40 - rm.dist[k2] * 10;
      if (sc > bestScore) { bestScore = sc; best = { dir: rm.first[k2] }; }
    }
    if (best && best.dir) return out(best.dir);

    var farDir = null, farD = -1;
    for (var kk in rm.dist) {
      if (rm.dist[kk] > farD) { farD = rm.dist[kk]; farDir = rm.first[kk]; }
    }
    if (farDir) return out(farDir);

    for (var y = 0; y < 4; y++) {
      var dy = DELTA[DIRS[y]];
      if (stand(s, s.col + dy[0], s.row + dy[1])) return out(DIRS[y]);
    }
    return out('down');
  };

  window.__bmStats = function () {
    var rs = CAL.runs;
    var n = rs.length;
    function stat(key) {
      if (!n) return null;
      var vals = rs.map(function (r) { return r[key]; });
      var sum = 0;
      for (var i = 0; i < vals.length; i++) sum += vals[i];
      var mean = sum / vals.length;
      var v = 0;
      for (var j = 0; j < vals.length; j++) v += (vals[j] - mean) * (vals[j] - mean);
      var sd = Math.sqrt(v / vals.length);
      return {
        mean: Math.round(mean * 100) / 100,
        sd: Math.round(sd * 100) / 100,
        cv: mean !== 0 ? Math.round((sd / Math.abs(mean)) * 100) / 100 : null,
        vals: vals
      };
    }
    return {
      fixedGenes: GENES,
      runsDone: n,
      thisRunTicks: RUN ? RUN.ticks : 0,
      breaks: stat('scoreB'),
      kills: stat('scoreK'),
      ticks: stat('scoreT'),
      recent: rs.slice(-5)
    };
  };

  window.__bmResetCal = function () {
    CAL.runs = [];
    RUN = null;
    return 'cleared';
  };
})();
