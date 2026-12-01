// 原则：脚本不玩游戏，只执行。决定由 AI 下。脚本自己会动的那部分，只能是"手"——找路、躲雷、数砖、退两步。炸哪、去哪、开不开门，永远是 AI 说。
//
// ============================================================
//  bm-evolve v2 —— 补上跨局结算，闭死环
// ============================================================
//  v1 实测：13 拍，炸开 12 块砖，netScore 133，level 5。
//  但 games 一直是 0，aggression 卡在 0.5 —— 因为没人调用 __bmEndGame。
//
//  v2 补上自动结算：
//    检测到「命变多了」或「分数归零了」= 上一局结束，自动结算。
//    结算后 games++，aggression 才开始真的动。
//
//  同时把跨局数据存在 window.__bmEvolve 里，
//  同一个页面切脚本也不会丢（换脚本才会丢，那是有意的：
//  不同策略不该共享一份账）。
// ============================================================

(function () {
  var DIRS = ['right', 'down', 'left', 'up'];
  var DELTA = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  var R = 4;

  var EV = window.__bmEvolve || (window.__bmEvolve = {
    version: 2, games: 0, goodActions: 0, badActions: 0,
    totalScore: 0, totalTicks: 0, deaths: 0,
    breaks: 0, kills: 0, pickups: 0, duds: 0, stuckTicks: 0,
    bestScore: 0, lastScore: 0
  });

  var MIN_SAMPLES = 3;
  var FULL_SAMPLES = 20;

  function strength(n) {
    if (n < MIN_SAMPLES) return 0;
    return Math.min(n / FULL_SAMPLES, 1);
  }
  var REWARD = { breakBrick: 10, killEnemy: 30, pickup: 50, surviveTick: 1, dieAfterBomb: -200, stuckTick: -5 };

  function behaviorLevel() {
    var s = EV.totalScore;
    if (s < 0) return 1;
    if (s < 30) return 2;
    if (s < 70) return 3;
    if (s < 120) return 4;
    if (s < 180) return 5;
    if (s < 250) return 6;
    if (s < 330) return 7;
    if (s < 420) return 8;
    if (s < 520) return 9;
    return 10;
  }
  function aggression() {
    var raw = (behaviorLevel() - 1) / 9;
    // 冷启动：局数越多，越敢按真实表现来；不够就压回中性
    return 0.5 + (raw - 0.5) * strength(EV.games);
  }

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
  function escapeFirst(st, c, r) {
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
        if (manh >= 2 && exits >= 1) return f;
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

  var lastBricks = -1, lastEnemies = -1, lastLives = -1;
  var pendingBomb = null, bombCd = 0;
  var lastPos = '', sameCount = 0;
  var gameStartTick = EV.totalTicks;
  var gameStartScore = 0;
  var lifePeak = 0;

  window.__bomberDecide = function (st) {
    if (!st || !st.grid) return null;
    if (bombCd > 0) bombCd--;

    var me = st.col + ',' + st.row;
    if (lastPos === me) sameCount++; else sameCount = 0;
    lastPos = me;
    EV.totalTicks++;

    var bricks = countBricks(st);
    var enemies = scanEnemies(st).length;
    var lives = (typeof st.lives === 'number') ? st.lives : 3;
    var score = curScore(st);

    // ==== 局结束检测：命变多 或 分数归零 或 关卡号归零 ====
    var restart = false;
    if (lastLives >= 0 && lives > lastLives) restart = true;
    if (lastScore > 0 && score === 0) restart = true;
    if (lastStage > 0 && (typeof st.stage === 'number') && st.stage === 0 && lastStage > 0) restart = true;

    if (restart) {
      EV.games++;
      EV.lastScore = lastScore;
      if (lastScore > EV.bestScore) EV.bestScore = lastScore;
      EV.totalScore += lastScore;
      gameStartTick = EV.totalTicks;
    }

    // ==== 逐拍记账 ====
    if (lastBricks >= 0 && bricks < lastBricks) {
      var n = lastBricks - bricks;
      EV.breaks += n;
      EV.totalScore += REWARD.breakBrick * n;
      EV.goodActions++;
    }
    if (lastEnemies >= 0 && enemies < lastEnemies) {
      var k = lastEnemies - enemies;
      EV.kills += k;
      EV.totalScore += REWARD.killEnemy * k;
      EV.goodActions++;
    }
    if (lastLives >= 0 && lives < lastLives) {
      EV.deaths++;
      if (pendingBomb) EV.totalScore += REWARD.dieAfterBomb;
      EV.badActions++;
    }
    if (sameCount >= 3) {
      EV.stuckTicks++;
      EV.totalScore += REWARD.stuckTick;
      EV.badActions++;
    } else {
      EV.totalScore += REWARD.surviveTick;
    }

    lastBricks = bricks;
    lastEnemies = enemies;
    lastLives = lives;
    lastScore = score;
    lastStage = (typeof st.stage === 'number') ? st.stage : 0;
    if (pendingBomb && (st.bombs || []).length === 0) pendingBomb = null;

    // ==== 决策 ====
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
    var agg = aggression();

    // 吃道具
    var ps = scanPickups(st);
    var pk = null, pkd = Infinity;
    for (var pi = 0; pi < ps.length; pi++) {
      var dk = rm.dist[ps[pi].col + ',' + ps[pi].row];
      if (dk !== undefined && dk < pkd) { pkd = dk; pk = ps[pi]; }
    }
    if (pk) {
      var fp = rm.first[pk.col + ',' + pk.row];
      if (fp) { EV.pickups++; EV.totalScore += REWARD.pickup; return { dir: fp }; }
    }

    // 放雷
    if (bombCd === 0) {
      var es = scanEnemies(st);
      var near = 0, brickNear = 0;
      var b = blast(st, st.col, st.row);
      for (var ei = 0; ei < es.length; ei++) if (b[es[ei].col + ',' + es[ei].row]) near++;
      for (var bi = 0; bi < 4; bi++) {
        var dbb = DELTA[DIRS[bi]];
        if (at(st, st.col + dbb[0], st.row + dbb[1]) === '#') { brickNear = 1; break; }
      }
      var wantBomb = (near > 0) || (brickNear > 0 && agg > 0.35);
      if (wantBomb) {
        var e0 = escapeFirst(st, st.col, st.row);
        if (e0) {
          bombCd = 3;
          pendingBomb = { col: st.col, row: st.row };
          return { dir: e0, bomb: true };
        }
      }
    }

    // 找可达炸点
    var best = null, bestScore = -1e9;
    for (var k2 in rm.dist) {
      if (k2 === me) continue;
      var p2 = k2.split(','), c = +p2[0], r = +p2[1];
      if (!escapeFirst(st, c, r)) continue;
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
      var sc = kc * (200 * agg) + bc * (40 * (1 - agg * 0.5)) - rm.dist[k2] * 10;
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

  var lastScore = 0;
  var lastStage = 0;

  window.__bmStats = function () {
    return {
      games: EV.games,
      netScore: EV.totalScore,
      level: behaviorLevel(),
      aggression: Math.round(aggression() * 100) / 100,
      breaks: EV.breaks,
      kills: EV.kills,
      pickups: EV.pickups,
      deaths: EV.deaths,
      stuck: EV.stuckTicks,
      ticks: EV.totalTicks,
      best: EV.bestScore
    };
  };

  window.__bmEndGame = function (score) {
    EV.games++;
    EV.lastScore = score || 0;
    if ((score || 0) > EV.bestScore) EV.bestScore = score || 0;
    EV.totalScore += (score || 0);
    return window.__bmStats();
  };
})();
