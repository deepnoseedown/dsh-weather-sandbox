import { AUTO, Game } from 'phaser';

import { Boot } from '@game/Boot';
import { Preloader } from '@game/Preloader';
import { MainMenu } from '@game/scenes/MainMenu';
import { ChangeStage } from '@game/scenes/ChangeStage';
import { Game as BombermanGame } from '@game/scenes/Game';

// 【无头模式的开关】
// 浏览器里用 AUTO（WebGL/Canvas），Node 里跑模拟器时用 HEADLESS（不建 canvas）。
// 用环境变量切换，同一份源码能产出两种版本，规则完全一致。
// 不用 process 的类型（项目没装 @types/node），直接读全局对象
const IS_HEADLESS = (() => {
  try {
    const g = globalThis as any;
    if (g && g.__BOMBER_HEADLESS__) return true;
    if (g && g.process && g.process.env && g.process.env.BOMBER_HEADLESS === '1') return true;
  } catch (e) { /* 没有就算了 */ }
  return false;
})();

const config: Phaser.Types.Core.GameConfig = {
  type: IS_HEADLESS ? Phaser.HEADLESS : AUTO,
  width: 1024,
  height: 580,
  parent: 'bomberman-container',
  backgroundColor: '#000000',
  antialias: true,
  // 【关掉整个音频子系统】
  // 原版带 15 个音频文件，合计约 10 MB（比游戏本体大 8 倍）。
  // 装进沙盒插件时没有带这些文件，于是：
  //   1. Preloader 等这 15 个 404 的资源，画面永远停在「加载中」
  //   2. 各处 sound.play('xxx') 找不到 key 直接抛错
  // noAudio: true 让 Phaser 建一个空的声音管理器：
  // 加载不等待音频，播放调用变成空操作，游戏逻辑完全不受影响。
  audio: {
    noAudio: true
  },
  physics: {
    default: 'arcade'
    //arcade: { debug: true }
  },
  scene: [Boot, Preloader, MainMenu, ChangeStage, BombermanGame]
};

const game = new Game(config);

// 【把实例暴露到全局】
// 浏览器里给状态桥用，无头模拟器里给「切换场景、驱动帧循环」用。
// Phaser 是模块打包的，不挂全局的话外面拿不到实例。
try {
  const g = globalThis as any;
  if (g.window) g.window.__bomberGame = game;
  g.__bomberGame = game;
} catch (e) { /* 挂不上就算了 */ }

export default game;
