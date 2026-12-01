// snail-chains-v8.js — 吃道具优先 + 链锁 + 横跳检测
(function () {
  function BM()  { return window.BM; }
  function SK()  { return window.SKILLS; }
  var OPP = { up:'down', down:'up', left:'right', right:'left' };

  var chain = null;
  var chainLock = 0;
  var bombCd = 0;
  var lastBombCell = null;
  var failCount = 0;

  var lastPos = null;
  var lastDir = null;
  var bouncePair = null;
  var bounceCount = 0;

  function detectBounce(st, dir) {
    var me = st.col + ',' + st.row;
    if (lastPos && lastDir) {
      var pair = [lastPos, me].sort().join('|');
      if (pair === bouncePair) {
        bounceCount++;
        if (bounceCount >= 2) {
          var perp;
          if (lastDir === 'left' || lastDir === 'right') {
            perp = (st.canGo && st.canGo.indexOf('up') !== -1) ? 'up' : 'down';
          } else {
            perp = (st.canGo && st.canGo.indexOf('left') !== -1) ? 'left' : 'right';
          }
          bounceCount = 0;
          bouncePair = null;
          return perp;
        }
      } else {
        bouncePair = pair;
        bounceCount = 1;
      }
    } else {
      bouncePair = null;
      bounceCount = 0;
    }
    return dir;
  }

  function stepSkill(name) {
    return function(st) {
      var s = SK()[name];
      if (!s) return null;
      return s(st);
    };
  }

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
    // 1. 门露出来了 → 开门（最高）
    if (st.door && st.door.revealed) return chainDoor();

    // 2. 道具近（≤4）→ 吃道具（第二高，拿到火力后面都受益）
    var pk = B.findPickups(st);
    if (pk.length) {
      var nearPk = pk.filter(function(p){
        return Math.abs(p.col-st.col)+Math.abs(p.row-st.row) <= 4;
      });
      if (nearPk.length) return chainPickup();
    }

    // 3. 敌人近（≤4）→ 猎杀
    var enemies = B.findEnemies(st) || [];
    var near = enemies.filter(function(e){
      return Math.abs(e.col-st.col)+Math.abs(e.row-st.row) <= 4;
    });
    if (near.length) {
      var c = chainHunt(st);
      if (c) return c;
    }

    // 4. 道具远（>4）→ 也去（比砖优先）
    if (pk.length) return chainPickup();

    // 5. 砖 → 炸
    var bricks = B.findBricks(st);
    if (bricks.length) {
      if (B.escapeDir(st, st.col, st.row)) return chainBrick();
    }

    // 6. 游走
    return chainWander();
  }

  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;
    if (chainLock > 0) chainLock--;

    var emergency = SK().flee(st);
    if (emergency) {
      chain = null; chainLock = 0; failCount = 0;
      lastPos = st.col + ',' + st.row;
      lastDir = emergency.dir;
      return emergency;
    }
    if ((st.bombs || []).length > 0) {
      var wait = SK().waitBomb(st);
      if (wait) {
        chain = null; chainLock = 0;
        lastPos = st.col + ',' + st.row;
        lastDir = wait.dir;
        return wait;
      }
    }

    if (chain && chainLock > 0 && chain.idx < chain.steps.length) {
      var action = chain.steps[chain.idx](st);
      chain.idx++;
      if (action) {
        action.dir = detectBounce(st, action.dir);
        lastPos = st.col + ',' + st.row;
        lastDir = action.dir;
        return action;
      }
      if (chain.idx < chain.steps.length) {
        var next = chain.steps[chain.idx](st);
        chain.idx++;
        if (next) {
          next.dir = detectBounce(st, next.dir);
          lastPos = st.col + ',' + st.row;
          lastDir = next.dir;
          return next;
        }
      }
      chain = null;
      chainLock = 0;
    }

    if (!chain || chain.idx >= chain.steps.length) {
      var pick = pickChain(st);
      if (!pick || !pick.steps.length) return fallback(st);
      chain = { steps: pick.steps, idx: 0, name: pick.name };
      chainLock = 8;
      lastPos = null;
      lastDir = null;
      bouncePair = null;
      bounceCount = 0;
    }

    var act = chain.steps[chain.idx](st);
    chain.idx++;

    if (!act) {
      failCount++;
      var w = SK().wander(st);
      if (w) {
        chain = null; chainLock = 0;
        w.dir = detectBounce(st, w.dir);
        lastPos = st.col + ',' + st.row;
        lastDir = w.dir;
        return w;
      }
      chain = null; chainLock = 0;
      var fb = fallback(st);
      lastPos = st.col + ',' + st.row;
      lastDir = fb.dir;
      return fb;
    }

    failCount = 0;
    act.dir = detectBounce(st, act.dir);
    lastPos = st.col + ',' + st.row;
    lastDir = act.dir;
    return act;
  };

  window.__bmStats = function() {
    return {
      chain: chain ? (chain.name + ' ' + chain.idx + '/' + chain.steps.length) : 'none',
      lock: chainLock,
      cd: bombCd,
      fails: failCount,
      bounce: bounceCount
    };
  };
})();
