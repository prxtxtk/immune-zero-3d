# Immune Zero 3D — Brutally Honest Critique (2026-12-14, build `polish-bosses`)

**Reviewer stance:** hardcore Sekiro / Hades / indie-action player and QA engineer.
**How it was tested:** Vite dev server (`frontend-dev`, :5173) in the built-in browser pane at 1280×720, no backend (hosted fallback). Real inputs were sent through the pane (canvas click, `W` ×20, LMB slashes). Waves 2 and 3 were reached through the `window.__immune` dev handle, and the screens were captured. Then I read the code of `Player.ts`, `Boss.ts`, `SwarmManager.ts`, `GameEngine.ts`, `ParticleFX.ts`, `AudioSynth.ts` and `HudOverlay.ts`.
**Limits:** Pointer-lock mouse-look and frame-accurate RMB timing can't be driven by a human through the pane, so I judged deflect timing from the code. The pane was *hidden* during the run, so the 30–45 FPS it reported is the browser throttling a background tab, not the game (earlier visible-pane runs measured 134–143 FPS).

---

## Scores

### 1. Combat responsiveness & Sekiro deflect timing / readability — **6 / 10**
- **Good:** RMB always cancels slash wind-up and recovery into guard. The window is 240 ms (Emerald 280), with a 200° arc, measured from the press to impact in sim time, so hit-stop and slow-mo can't eat it. The cue ring collapses exactly on the resolve frame (`tti = timer + 0.07` matches the 0.13 s strike resolve). Deflect feedback is excellent: hit-stop, sparks, FM CLANG, edge pulse.
- **Bad:** The **parry cue ring is a perspective-space billboard with no screen-size clamp**. A swarmer stepping near the lens turns its ring into a disc that fills the screen and **hides the boss you are actually trying to read** (Wave 2 screenshot: the Vanguard is completely behind a gold ring). This is the opposite of readability.
- **Bad:** **Swarmers can start a wind-up from anywhere, including behind you, outside the 200° guard arc and off camera, and only Elites make a wind-up sound.** In the boss duel that means silent, undeflectable back-stabs. That's cheap.
- **Bad:** You are **hittable during your own Lysis Deathblow (0.3 s lock) and during the Phage Severance charge**, even though `canAct` is false, so you can't defend. Getting chipped while executing a boss is a cardinal sin in this genre.

### 2. Boss creativity, telegraph clarity, fairness — **6.5 / 10**
- **Good:** The Vanguard kit (Lightning Step glint → blink → one gold slash, three reflectable kunai, Mikiri pin) is varied and fair. The Colossus' delayed third slam is a proper Sekiro "hold your nerve" beat, the accelerating flurry has a nice rhythm, the Leaping Slam marker follows you until 0.2 s before take-off, and the buried-sword punish window is generous. Chromatic Shield tuning itself to *your* stance is the cleverest AMR mechanic in the game.
- **Bad:** The **Colossus' ☣ glyph floats at `topY + 1.2` ≈ 7.3 u, which is above the top edge of the locked-on camera frame**, so the most important perilous warning is off-screen. Only the floating text survives.
- **Bad:** The thrust still uses an identical 0.55 s wind-up for every boss and grade. It's readable, but there's no feint and no delay variation, so the Colossus can be autopiloted once learned. (Not fixed in this pass.)

### 3. Camera framing, clutter/brightness, character readability — **4.5 / 10** (the weakest area)
- **Bad:** On lock-on with the 5.8 u Colossus, **the player model sits dead-centre over the boss's torso and the boss's head is cropped by the top of the frame.** You can't see its shoulders wind up, which is exactly what the 3-hit read depends on.
- **Bad:** **The HUD overlaps itself at 1280×720:** the bottom-right controls card renders *under* the Intel Dashboard dock (two panels on top of each other). The centre banner (`top-34%`, `text-5xl`) sits right over the player and the lock reticle for 3 s at the start of every wave and boss entry, exactly when the boss intro and the first attack happen. The "CLICK TO CAPTURE MOUSE" chip sits on top of the boss's perilous warning text.
- **OK:** The restrained bloom is a big improvement. Silhouettes are distinct (mantis vs elite vs Colossus). Close-to-lens swarmers still occlude a lot (no camera-occluder fade; not fixed in this pass).

### 4. Pacing, audio punch, "just one more run" — **6 / 10**
- **Good:** The smaller waves make the first minute feel like dueling rather than kiting. The procedural CLANG, Mikiri boom and Severance drop all punch well above what a zero-asset game should manage. The AMR clinical end screen gives the game a real reason to exist.
- **Bad:** Standing still in Wave 1 still takes you from 100 to 25 HP in ~20 s. That's fine for difficulty, but combined with the cheap rear hits above, deaths often feel like *the game's* fault. That is what kills "one more run".
- **Bad:** The end-modal verdict can praise "antimicrobial stewardship" after a 23-second run with almost no hits (no minimum sample). Minor; not fixed in this pass.

**Overall: 5.75 / 10** — strong combat and audio core, undermined by readability and fairness leaks that are all cheap to fix.

---

## Top 5 highest-impact flaws (and the exact fix)

| # | Flaw | File | Fix |
|---|---|---|---|
| 1 | Parry cue rings balloon to full-screen discs when an attacker is near the lens, hiding the boss | `game/ParticleFX.ts` `cueEnd()` | Clamp each cue's world size to a fixed fraction of its distance from the camera (≈ constant max screen size) and draw it thinner. |
| 2 | Silent, off-screen, undeflectable rear attacks from swarmers/elites | `game/SwarmManager.ts` `update()` attack start + `beginWindup()` | Melee pathogens may only claim an attack token from inside the player's guard arc (±105°). Outside it they circle toward the front instead. Swarmer wind-ups get a soft audible tick. |
| 3 | Player takes hits while locked in their own Deathblow / Severance charge | `game/Player.ts` `resolve()` | Return `'evade'` (i-frames) while `lockT > 0` or `ultPhase > 0`. |
| 4 | Locked-on Colossus: head and ☣ glyph cropped off the top of the frame, player covers the torso | `game/GameEngine.ts` `computeCameraGoal()` / `updateCamera()`, `game/Boss.ts` glyph | Scale boom distance, height and look-target with the locked boss's height, add a slight upward pitch for tall bosses, and float the glyph just above the shoulders (`min(topY + 1.2, centerY + 2.2)`). |
| 5 | HUD collisions: controls card under the Intel Dashboard, wave banner over the player/reticle, capture hint over perilous text | `ui/HudOverlay.ts` | Move the banner to the upper band (`top-[17%]`, `text-4xl`), move the capture hint to the lower third, and hide the controls card whenever the Intel Dashboard is open (it's toggled with Tab, so nothing is lost). |

---

## Fix log
- **`polish-critique`:** top 5 above. See `docs/HANDOFF.md` → *polish-critique*.
- **`polish-critique-2`:** the three remaining flaws:
  - **Perilous timing variety** (`Boss.ts`): 35% of perilous wind-ups are *held* (0.85 s instead of 0.55 s, labelled "(HELD)"). The Vanguard (any time) and the Phase-2 Colossus can cancel a combo after the 2nd blow into a **"☣ MIX-UP THRUST"** (0.62 s). The glyph, sting and red line are unchanged, and the thrust still locks 0.15 s before release.
  - **Near-lens fade** (`types.ts` `glowMaterial` `nearFade`, used by the swarm `InstancedMesh`es): pathogen fragments within 2.2–5 u of the camera are screen-door dithered out. The mesh stays opaque and depth-writing, so there's no sorting cost.
  - **Honest end-modal verdict** (`ui/EndModal.ts`): needs ≥ 15 landed hits for any stewardship praise, and calls out one-stance reliance (> 85% of hits) even when that stance stayed under 60%.
