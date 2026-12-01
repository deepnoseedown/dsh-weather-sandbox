// snail-chains-v3.js — 原子链编排器
// 原则：只编排，不造轮子。所有判断用 window.BM / window.BMS。
//
// 链 = 一串步骤。每步两种：
//   { skill: 'flee' }           → 调 BMS.flee(st)，返回 null 就跳到下一步
//   { fn: (st)=>action|null }   → 自定义一步（比如"先放雷再跑"）
//
// 链做完 → 重新选链。
// 紧急打断：每拍开头先问 BMS.flee / BMS.waitBomb，有就插队。

(function () {
  function BM()  { return window.BM; }
  function BMS() { return window.BMS; }

  var chain = null;   // { steps: [...], idx: 0, name: '' }
  var bombCd = 0;     // 放雷冷却（原子层不管这个，我管）
  var lastBombCell = null;

  // ===== 原子步：执行一个 skill，null 就跳过 =====
  function stepSkill(name) {
    return function(st) {
      var s = BMS()[name];
      if (!s) return null;
      return s(st);
    };
  }

  // ===== 链定义 =====

  // 链·逃命：flee 走两步，再 wander 稳一下
  function chainFlee() {
    return { name: 'FLEE', steps: [
      stepSkill('flee'),
      stepSkill('flee'),
      stepSkill('wander')
    ]};
  }

  // 链·等雷：场上有雷，别添乱
  function chainWait() {
    return { name: 'WAIT', steps: [
      stepSkill('waitBomb'),
      stepSkill('waitBomb'),
      stepSkill('wander')
    ]};
  }

  // 链·贴脸炸：走过去 → 放雷跑 → 稳一下
  function chainHunt(st) {
    var B = BM();
    var enemies = B.findEnemies(st, 99);
    if (!enemies.length) return null;
    var tgt = enemies[0];
    var steps = [];
    // 靠近：走 pathStep，最多 3 步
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
    // 贴脸：放雷 + 跑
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
    // 稳一下
    steps.push(stepSkill('wander'));
    return { name: 'HUNT', steps: steps };
  }

  // 链·炸砖：走到砖边 → 放雷跑
  function chainBrick() {
    return { name: 'BRICK', steps: [
      stepSkill('goToBrick'),
      stepSkill('breakHere'),
      stepSkill('wander')
    ]};
  }

  // 链·吃道具
  function chainPickup() {
    return { name: 'PICKUP', steps: [
      stepSkill('pickup'),
      stepSkill('pickup'),
      stepSkill('wander')
    ]};
  }

  // 链·开门
  function chainDoor() {
    return { name: 'DOOR', steps: [
      stepSkill('door'),
      stepSkill('door'),
      stepSkill('wander')
    ]};
  }

  // 链·游走
  function chainWander() {
    return { name: 'WANDER', steps: [
      stepSkill('wander'),
      stepSkill('wander'),
      stepSkill('wander')
    ]};
  }

  // ===== 选链 =====
  function pickChain(st) {
    var B = BM();

    // 门露出来了？
    if (st.door && st.door.revealed) return chainDoor();

    // 有道具？
    var pk = B.findPickups(st, 6);
    if (pk.length) return chainPickup();

    // 敌人近？
    var near = B.findEnemies(st, 4);
    if (near.length) {
      var c = chainHunt(st);
      if (c) return c;
    }

    // 有砖可炸？
    var bricks = B.findBricks(st, 4);
    if (bricks.length) {
      var c2 = chainBrick();
      // 先确认能退
      if (B.escapeDir(st, st.col, st.row)) return c2;
    }

    return chainWander();
  }

  // ===== 主决策 =====
  window.__bomberDecide = function(st) {
    if (!st) return null;
    if (bombCd > 0) bombCd--;

    // 紧急打断：每拍先问保命 / 等雷
    var emergency = BMS().flee(st);
    if (emergency) {
      chain = null;  // 打断当前链
      return emergency;
    }
    if ((st.bombs || []).length > 0) {
      var wait = BMS().waitBomb(st);
      if (wait) {
        chain = null;
        return wait;
      }
    }

    // 没有当前链 → 选
    if (!chain || chain.idx >= chain.steps.length) {
      var pick = pickChain(st);
      if (!pick || !pick.steps.length) return { dir: 'right' };
      chain = { steps: pick.steps, idx: 0, name: pick.name };
    }

    // 执行当前步
    var action = chain.steps[chain.idx](st);
    chain.idx++;

    if (!action) {
      // 这步做不了 → 跳过，试下一步（不重选链，链内消化）
      if (chain.idx < chain.steps.length) {
        var next = chain.steps[chain.idx](st);
        chain.idx++;
        if (next) return next;
      }
      // 整条链都失败 → 重选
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
