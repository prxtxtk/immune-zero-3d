import './style.css';
import { GameEngine } from './game/GameEngine';

const stage = document.getElementById('stage')!;
const hud = document.getElementById('hud')!;
const engine = new GameEngine(stage, hud);

if (import.meta.env.DEV) {
  // dev-only handle for debugging / stress tests from the console
  (window as unknown as { __immune: GameEngine }).__immune = engine;
}
