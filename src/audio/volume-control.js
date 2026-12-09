/*
 * volume-control.js — the one discreet master-volume slider next to the speaker button.
 * (The speaker button itself is wired by game.js: click or M toggles mute.)
 */
export function setupVolumeControl(audio, input) {
  if (!input) return;
  const sync = () => {
    const v = Math.round(audio.master * 100);
    if (document.activeElement !== input) input.value = String(v);
    input.style.setProperty('--fill', v + '%');
    input.setAttribute('aria-valuetext', v + ' percent');
  };
  input.addEventListener('input', () => { audio.unlock(); audio.setMasterVolume(input.value / 100); sync(); });
  // after a mouse / touch drag give the keyboard back to the game (Space must jump, not nudge the slider)
  const release = () => setTimeout(() => { if (document.activeElement === input) input.blur(); }, 0);
  input.addEventListener('pointerup', release);
  input.addEventListener('touchend', release);
  audio.subscribe(sync);
  audio.initialiseAudio();     // makes sure the saved master volume is loaded
  sync();
}
