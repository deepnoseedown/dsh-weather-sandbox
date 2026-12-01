// snail-chains-v5.js — 链内失败立即降级，不空转
(function () {
  function BM()  { return window.BM; }
  function SK()  { return window.SKILLS; }

  var chain = null;
  var bombCd = 0;
  var lastBombCell = null;
  var failCount = 0;  // 连续链失败次数

  function stepSkill(name) {
    return function(st) {
      var s = SK()[name];
      if (!s) return null;
      return s(st);
    };
  }

  // 兜底：随便走一步
  function fallback(st) {
    var dirs = ['right', 'down', 'left', 'up'];
    for (var i = 0; i < 4; i++) {
      if (st.canGo && st.canGo.indexOf(dirs[i]) !== -1) return { dir: dirs[i] };
    }
    return { dir: 'down' };
  }

  function chainFlee() {
    return { name: 'FLEE', steps: [stepSkill('flee'), stepSkill('flee'), stepSkill('wander')] };
  }

  function chainWait() {
    return { name: 'WAIT', steps: [stepSkill('waitBomb'), stepSkill('waitBomb'), stepSkill('wander')] };
  }

  function chainHunt(st) {
    var B = BM();
    var enemies = B.findEnemies(st);
    if (!enemies.length) return null;
    var steps = [];
    for (var i = 0; i < 3; i++) {
      steps.push(function(s) {
        var e = BM().findEnemies(s);
        if (!e.length) return null;
        var d = BM().pathStep(s, e[0].col, e[0].row);
        return d ? { dir: d } : null;
      });
    }
    steps.push(function(s) {
      var e = BM().findEnemies(s);
      if (!e.length) return null;
      var close = e.filter(function(x){ return Math.abs(x.col-s.col)+Math.abs(x.row-s.row) <= 2; });
      if (!close.length) return null;
      if (bombCd > 0 || s.col+','+s.row === lastBombCell) return null;
      var d = BM().escapeDir(s, s.col, s.row);
      if (!d) return null;
      bombCd = 5;
      lastBombCell = s.col+','+s.row;
      return { dir: d, bomb: true };
    });
    steps.push(stepSkill('wander'));
    return { name: 'HUNT', steps: steps };
  }

  function chainBrick() {
    return { name: 'BRICK', steps: [stepSkill('goToBrick'), stepSkill('breakHere'), stepSkill('wander')] };
  }

  function chainPickup() {
    return { name: 'PICKUP', steps: [stepSkill('pickup'), stepSkill('pickup'), stepSkill('wander')] };
  }

  function chainDoor() {
    return { name: 'DOOR', steps: [stepSkill('door'), stepSkill('door'), stepSkill('wander')] };
  }

  function chainWander() {
    return { name: 'WANDER', steps: [stepSkill('wander'), stepSkill('wander'), stepSkill('wander')] };
  }

  function pickChain(st) {
    var B = BM();
    if (st.door && st.door.revealed) return chainDoor();
    var pk = B.findPickups(st);
    if (pk.length) return chainPickup();
    var near = (B.findEnemies(st) || []).filter(function(e){
      return Math.abs(e.col-st.col)+Math.abs(e.row-st.row) <= 4;
    });
    if (near.length) {
      var c = chainHunt(st);
      if (c) return c;
    }
    var bricks = B.findBricks(st);
    if (bricks.length) {
      if (B.escapeDir(st, st.col, st.row)) return chainBrick();
    }
    return chainWander();
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    // 紧急打断
    var emergency = SK().flee(st);
    if (emergency) { chain = null; failCount = 0; return emergency; }
    if ((st.bombs || []).length > 0) {
      var wait = SK().waitBomb(st);
      if (wait) { chain = null; return wait; }
    }

    // 连续失败 3 次 → 强制游走
    if (failCount >= 3) {
      chain = null;
      failCount = 0;
    }

    if (!chain || chain.idx >= chain.steps.length) {
      var pick = pickChain(st);
      if (!pick || !pick.steps.length) return fallback(st);
      chain = { steps: pick.steps, idx: 0, name: pick.name };
    }

    var action = chain.steps[chain.idx](st);
    chain.idx++;

    if (!action) {
      failCount++;
      // 立即降级：走一步 wander，不空转
      var w = SK().wander(st);
      if (w) {
        chain = null;
        return w;
      }
      chain = null;
      return fallback(st);
    }

    failCount = 0;
    return action;
  };

  window.__bmStats = function() {
    return {
      chain: chain ? (chain.name + ' ' + chain.idx + '/' + chain.steps.length) : 'none',
      cd: bombCd,
      fails: failCount
    };
  };
})();
