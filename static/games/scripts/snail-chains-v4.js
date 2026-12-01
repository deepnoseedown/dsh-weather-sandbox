// snail-chains-v4.js — 用 window.SKILLS（不是 BMS）
(function () {
  function BM()  { return window.BM; }
  function SK()  { return window.SKILLS; }

  var chain = null;
  var bombCd = 0;
  var lastBombCell = null;

  function stepSkill(name) {
    return function(st) {
      var s = SK()[name];
      if (!s) return null;
      return s(st);
    };
  }

  function chainFlee() {
    return { name: 'FLEE', steps: [
      stepSkill('flee'), stepSkill('flee'), stepSkill('wander')
    ]};
  }

  function chainWait() {
    return { name: 'WAIT', steps: [
      stepSkill('waitBomb'), stepSkill('waitBomb'), stepSkill('wander')
    ]};
  }

  function chainHunt(st) {
    var B = BM();
    var enemies = B.findEnemies(st, 99);
    if (!enemies.length) return null;
    var steps = [];
    for (var i = 0; i < 3; i++) {
      steps.push(function(s) {
        var e = BM().findEnemies(s, 99);
        if (!e.length) return null;
        var t = e[0];
        var d = BM().pathStep(s, t.col, t.row);
        if (d) return { dir: d };
        return null;
      });
    }
    steps.push(function(s) {
      var e = BM().findEnemies(s, 2);
      if (!e.length) return null;
      if (bombCd > 0 || s.col + ',' + s.row === lastBombCell) return null;
      var d = BM().escapeDir(s, s.col, s.row);
      if (!d) return null;
      bombCd = 5;
      lastBombCell = s.col + ',' + s.row;
      return { dir: d, bomb: true };
    });
    steps.push(stepSkill('wander'));
    return { name: 'HUNT', steps: steps };
  }

  function chainBrick() {
    return { name: 'BRICK', steps: [
      stepSkill('goToBrick'), stepSkill('breakHere'), stepSkill('wander')
    ]};
  }

  function chainPickup() {
    return { name: 'PICKUP', steps: [
      stepSkill('pickup'), stepSkill('pickup'), stepSkill('wander')
    ]};
  }

  function chainDoor() {
    return { name: 'DOOR', steps: [
      stepSkill('door'), stepSkill('door'), stepSkill('wander')
    ]};
  }

  function chainWander() {
    return { name: 'WANDER', steps: [
      stepSkill('wander'), stepSkill('wander'), stepSkill('wander')
    ]};
  }

  function pickChain(st) {
    var B = BM();
    if (st.door && st.door.revealed) return chainDoor();
    var pk = B.findPickups(st, 6);
    if (pk.length) return chainPickup();
    var near = B.findEnemies(st, 4);
    if (near.length) {
      var c = chainHunt(st);
      if (c) return c;
    }
    var bricks = B.findBricks(st, 4);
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
    if (emergency) { chain = null; return emergency; }
    if ((st.bombs || []).length > 0) {
      var wait = SK().waitBomb(st);
      if (wait) { chain = null; return wait; }
    }

    if (!chain || chain.idx >= chain.steps.length) {
      var pick = pickChain(st);
      if (!pick || !pick.steps.length) return { dir: 'right' };
      chain = { steps: pick.steps, idx: 0, name: pick.name };
    }

    var action = chain.steps[chain.idx](st);
    chain.idx++;

    if (!action) {
      if (chain.idx < chain.steps.length) {
        var next = chain.steps[chain.idx](st);
        chain.idx++;
        if (next) return next;
      }
      chain = null;
      var fallback = pickChain(st);
      if (fallback && fallback.steps.length) {
        chain = { steps: fallback.steps, idx: 0, name: fallback.name };
        var a2 = chain.steps[chain.idx](st);
        chain.idx++;
        if (a2) return a2;
      }
      return { dir: 'right' };
    }

    return action;
  };

  window.__bmStats = function() {
    return {
      chain: chain ? (chain.name + ' ' + chain.idx + '/' + chain.steps.length) : 'none',
      cd: bombCd
    };
  };
})();
