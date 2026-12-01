// ═══════════════════════════════════════════════════════════
// 元工具：页面内逐帧采样器（sampler）
// ═══════════════════════════════════════════════════════════
//
// 为什么需要它：
//   外部工具读 state 一次要 2~5 秒，而炸弹从放下到爆炸只要几秒。
//   用「快照式」读取，永远错过现场 —— 上一轮就是这样，
//   炸弹明明放了，state 里却永远是 0 个。
//
// 它解决的事：
//   在页面里每拍记一行，跑完给出「这一局到底发生了什么」。
//   这是「判断通道」的原料 —— 有了采样，才能算分。
//
// 用法（在策略脚本里）：
//   window.__bmSampler.begin(fn)   开始采样
//   每拍 sampler 自己记录
//   window.__bmSampler.summary()   取摘要
//
// 它只读不写，不碰游戏状态。

(function () {
  if (window.__bmSampler) return; // 已装过，不重复装

  var rec = null;

  function now() {
    try { return Date.now(); } catch (e) { return 0; }
  }

  function readCtx() {
    var g = window.__bomberGame;
    if (!g) return null;
    var sc = null;
    try { sc = g.scene.getScene('Game'); } catch (e) { return null; }
    if (!sc || !sc.sys || !sc.sys.isActive || !sc.sys.isActive()) return null;
    return {
      scene: sc,
      player: sc._player || null,
      bombs: sc._bombGroup || null,
      stage: sc._gameStage || null,
    };
  }

  var api = {
    // 开始一局采样。返回 false 表示没找到游戏。
    begin: function () {
      rec = {
        startAt: now(),
        ticks: 0,
        deadTicks: 0,          // 场景切换 / player 为空的拍数
        positions: [],         // 位置轨迹（去重连续重复）
        bombsPlaced: 0,
        bombsSeen: 0,          // 采样到炸弹存在的拍数
        maxBombs: 0,
        scoreStart: null,
        scoreEnd: null,
        livesStart: null,
        livesEnd: null,
        minLives: null,
        deaths: 0,
        stageStart: null,
        stageEnd: null,
        lastLives: null,
        lastBombCount: 0,
        errors: [],
      };
      return true;
    },

    // 每拍调一次：记录这一拍的全部可观测量
    tick: function () {
      if (!rec) return null;
      rec.ticks += 1;
      var c = readCtx();
      if (!c || !c.player) { rec.deadTicks += 1; return null; }

      var p = c.player;
      var st = c.stage || {};

      // 命 / 分数 / 关卡
      var lives = typeof st.lives === 'number' ? st.lives : null;
      var score = typeof st.stageScore === 'number' ? st.stageScore : 0;
      var stage = typeof st.stage === 'number' ? st.stage : null;

      if (rec.livesStart === null && lives !== null) rec.livesStart = lives;
      if (rec.scoreStart === null) rec.scoreStart = score;
      if (rec.stageStart === null && stage !== null) rec.stageStart = stage;

      if (rec.lastLives !== null && lives !== null && lives < rec.lastLives) {
        rec.deaths += (rec.lastLives - lives);
      }
      if (lives !== null) {
        rec.lastLives = lives;
        if (rec.minLives === null || lives < rec.minLives) rec.minLives = lives;
      }
      rec.scoreEnd = score;
      rec.livesEnd = lives;
      if (stage !== null) rec.stageEnd = stage;

      // 位置轨迹：只在格子变化时记，避免刷爆
      var px = p.body && p.body.center ? p.body.center.x : p.x;
      var py = p.body && p.body.center ? p.body.center.y : p.y;
      var col = Math.round((px - 60) / 80);
      var row = Math.round((py - 120) / 80);
      var last = rec.positions[rec.positions.length - 1];
      if (!last || last.col !== col || last.row !== row) {
        rec.positions.push({ col: col, row: row, t: rec.ticks });
      }

      // 炸弹：采样到就记，数量涨了就记「放了一颗」
      var bombCount = 0;
      try {
        bombCount = c.bombs && c.bombs.getChildren ? c.bombs.getChildren().length : 0;
      } catch (e) { bombCount = 0; }
      if (bombCount > 0) rec.bombsSeen += 1;
      if (bombCount > rec.maxBombs) rec.maxBombs = bombCount;
      if (bombCount > rec.lastBombCount) rec.bombsPlaced += (bombCount - rec.lastBombCount);
      rec.lastBombCount = bombCount;

      return { col: col, row: row, lives: lives, score: score, bombs: bombCount };
    },

    // 出摘要：这一局的全部事实
    summary: function () {
      if (!rec) return null;
      var durMs = now() - rec.startAt;
      var o = {
        ticks: rec.ticks,
        durationMs: durMs,
        // 有效拍：场景真的可操作的比例
        activeTicks: rec.ticks - rec.deadTicks,
        deadTicks: rec.deadTicks,
        // 移动
        cellsVisited: rec.positions.length,
        positions: rec.positions.slice(0, 60),
        // 炸弹
        bombsPlaced: rec.bombsPlaced,
        bombsSeenTicks: rec.bombsSeen,
        maxBombs: rec.maxBombs,
        // 结果
        scoreStart: rec.scoreStart,
        scoreEnd: rec.scoreEnd,
        scoreGain: (rec.scoreEnd || 0) - (rec.scoreStart || 0),
        livesStart: rec.livesStart,
        livesEnd: rec.livesEnd,
        minLives: rec.minLives,
        deaths: rec.deaths,
        stageStart: rec.stageStart,
        stageEnd: rec.stageEnd,
      };

      // 判定「这局像不像真的在玩」—— 这是判断通道的第一层
      var verdict = [];
      if (o.activeTicks < 3) verdict.push('几乎没动(有效拍太少)');
      if (o.cellsVisited <= 1) verdict.push('没移动(始终一格)');
      if (o.bombsPlaced === 0) verdict.push('没放过炸弹');
      if (o.scoreGain <= 0) verdict.push('没得分');
      if (o.deaths > 0) verdict.push('死了' + o.deaths + '次');
      o.verdict = verdict.length ? verdict : ['正常'];

      rec = null; // 一局结束，清状态
      return o;
    },

    // 还在采样吗
    running: function () { return !!rec; },

    // 不结束就取当前摘要（调试用）
    peek: function () {
      if (!rec) return null;
      return { ticks: rec.ticks, deadTicks: rec.deadTicks, cells: rec.positions.length,
               bombsPlaced: rec.bombsPlaced, score: rec.scoreEnd, lives: rec.lastLives };
    },
  };

  window.__bmSampler = api;
  window.__bmSampler.ready = true;
})();
