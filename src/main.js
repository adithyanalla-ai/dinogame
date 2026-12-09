/*
 * main.js — boots the game and the audio system.
 * Nothing is audible until the first user gesture (Space / tap / click) unlocks audio.
 */
import './style.css';
import Game from './game.js';
import audio from './audio/audio-manager.js';
import { setupVolumeControl } from './audio/volume-control.js';
import Config from './config.js';
import Sprites from './sprites.js';
import Player from './player.js';
import Obstacles from './obstacles.js';

function boot() {
  const d = document;
  const canvas = d.getElementById('game');
  if (!canvas) return;

  audio.initialiseAudio();                       // start fetching + decoding the six clips (silent)
  const game = new Game({ canvas, wrap: d.getElementById('stage'), area: d.getElementById('app'), audio });
  game.attachUI({
    pause: d.getElementById('btn-pause'),
    mute: d.getElementById('btn-mute'),
    fullscreen: d.getElementById('btn-fullscreen'),
    controls: d.getElementById('btn-controls'),
    jump: d.getElementById('btn-jump'),
    duck: d.getElementById('btn-duck'),
    status: d.getElementById('status')
  });
  setupVolumeControl(audio, d.getElementById('vol-master'));
  audio.subscribe(() => game._syncMuteUI());
  game._syncMuteUI();
  game.bindInput();
  game.resize();
  game.run();

  // handy for debugging and automated tests
  window.dinoGame = game;
  window.dinoAudio = audio;
  window.DinoModules = { Game, Config, Sprites, Player, Obstacles };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
