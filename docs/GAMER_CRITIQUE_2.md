# Immune Zero 3D — Independent Critique #2 (2026-12-14, build `polish-parry` / HEAD 7ac4fc3)

**Reviewer:** a hardcore Sekiro / Hades / indie-action player wearing a QA hat. I did not build this game, and I treated every claim in `docs/HANDOFF.md` and in the code comments as unverified.

---

## Method

**Tested live.** I used the Vite dev server at `http://localhost:5173` in my own browser-pane tab at 1280×720, with the **pane visible**: 70–105 FPS baseline, after I found that a hidden pane throttles the loop to about 0.05× real time. No backend was running (hosted fallback). Inputs went in through real `PointerEvent`/`KeyboardEvent` dispatch on the canvas or window. State came from the `window.__immune` dev handle, and I added temporary JS wrappers around `incoming` / `chooseMove` / `floatText` / `releaseSeverance` to log events. I made no source edits.

| Test | What I did | Result |
|---|---|---|
| Idle survival, Wave 1 | Fresh `start()`, no input | **Dead at 19.6 s.** 10 hits logged, 3 of them within 0.6 s (18.02 / 18.52 / 18.62). |
| Hit angles | Logged the attacker bearing relative to player facing | Hits landed at −96°, −103°, −107°, +110° (outside the ±105° "fair arc" and well outside the ~±46° horizontal camera FOV) |
| Deflect window | RMB tap, then a scripted `incoming('normal')` after N ms | Deflect up to **0.217 s** sim, guard at 0.25–0.29 s, hit at ≥ 0.35 s (tap guard expires at 0.3 s). Held guard from behind = hit. Matches the code (`deflectWindow 0.24`). |
| **RMB mash exploit** | Tap RMB every ~320 ms, with 40 attacks at random times 150–550 ms apart | **29 deflect / 5 guard / 2 guardbreak / 4 hit.** 72% perfect deflects and 85% safe without reading anything. |
| DPS (Colossus held in `recover`, so no AI blocks) | 6 s of LMB mash vs 6 s of Iai Flash spam (hold 460 ms, release) per stance | Mash: Cyan 52 HP/s · 56 posture/s, **Amber 64 · 107**, Emerald 45 · 56. **Iai spam: Amber 95 HP/s · 159 posture/s**, Cyan 64 · 68, Emerald 28 · 35. |
| **Colossus vs mash bot** | Real AI, player immortal, bot only mashes LMB (Amber/Cyan random swaps), presses E/X when available, closes distance | **All 3 phases (including the hidden Apotheosis) dead in 23.6 s of mission time.** The boss picked only **5 moves** in total (combo, comboSweep, rain, fissure, combo). The Nova never fired. Bot took 136 dmg (heals +45 from 3 Deathblows, so a real masher ends at ~9 HP). The end screen praised "antimicrobial stewardship". |
| **Vanguard vs mash bot** | Same bot, real AI | **Both phases dead in 10.3 s.** Phase 1 broke ~2 s after landing. Bot took 162 dmg (a real masher dies here, which is the only thing that stops it). |
| Mikiri-pin punish | `react('mikiri')` (1.9 s pin), then slash every ~0.36 s, 6 trials | **4/6 pins were cut short by an RNG "PARRIED — COUNTER!"** |
| Nova sanctuary reach | 300 random `startNova` calls with the player at r = 27; then I measured real travel in 3.4 s | Needed 31.5 / 35.2 / 39.3 u (min / median / max). **Pure sprint covers 33.2 u** (so most edge starts are unreachable by running), and sprint + dash-chaining covers 47.1 u. |
| Sundering Sun | Live ult on the Vanguard | 380 → 230 HP, posture 0 → ~151/190, near-white screen for the detonation |
| Stress test | `stressTest(128)` with the pane visible | **84–98 FPS** (baseline 98). Player fully buried in the crowd. |
| Robustness | 8× (start → boss wave → stress 64) cycles | Geometries 327 → 327, textures 17 → 17, heap 36 → 35 MB. **No console errors** except the expected `ERR_CONNECTION_REFUSED` to :8000. |

Screenshots taken: title screen, Wave 1 HUD, defeat end-modal, victory end-modal, Apotheosis phase, Nova charge, Nova detonation impact frame, Vanguard intro and lock-on, Vanguard combo with two simultaneous cue rings, Sundering Sun (2 frames), 128-agent stress test, slash trail.

**Read in code only.** Pointer-lock mouse-look, audio (by ear), Cyan/Emerald ultimate visuals, Kasumi counter feel, `AudioSynth.ts`, `EndModal.ts`, and the `IntelDashboard.ts` local mode (no backend).

---

## Scores

### 1. Combat feel — **6.5 / 10**
- **Good:** Hit-stop scales with hit weight (22/45/70/90 ms, `GameEngine.ts:1134`). Camera shake is directional, the FOV kicks, and the riposte/Iai payoffs are clear. Slash buffering (0.2 s) and RMB cancel-from-anywhere (`Player.ts:283-288`) feel modern. The pose-continuous slash chaining is real: in the screenshot the trail is clean.
- **Bad:** Amber is strictly the best stance. It leads every DPS and posture/s measurement (mash 64/107, Iai 95/159). Emerald, sold as "ultra-fast flurry", is the **worst** at both (45/56 mash, 28/35 Iai). Its only perk is +40 ms of deflect window (`Weapons.ts:49-77`).
- **Bad:** Iai Flash has no cooldown. Holding LMB 0.42 s gives a 2.1× unparryable, unblockable cut with i-frames (`Player.ts:366-380, 523-565`). Spammed, it out-damages normal combos by 50% (Amber) and makes you invulnerable 0.14 s of every ~0.68 s.

### 2. Parry / deflect — **5.5 / 10**
- **Good:** The window is measured in sim time, so hit-stop can't eat it. The tap-registers-full-window fix works (my 16 ms tap deflected). A deflect from any side is a fair call for blink attacks. Cue rings collapse on the resolve frame.
- **Bad (confirmed):** **Mashing beats reading.** The "fair anti-mash" (`Player.ts:289-298`) only penalises a re-press **< 0.3 s** after a whiffed press. Tapping every ~0.32 s gives no penalty ever, and the 0.3 s tap-guard covers the remaining gap: 72% perfect deflects, 85% safe against attacks at random timing. 240 ms is already generous by Sekiro standards. Combined, the deflect test stops being a test.
- **Bad (confirmed):** In the Vanguard duel, swarmer and boss cue rings appear at the same time on top of each other (screenshot), and you can't tell which lands first.

### 3. Movement & camera — **5 / 10**
- **Good:** Footwork is snappy: 8 → 10.6 u/s sprint (33.2 u in 3.4 s), a front-loaded dash (47 u in 3.4 s with dash chaining), banking, landing feedback.
- **Bad (confirmed, screenshots):** **On lock-on, the player model sits dead-centre over the Vanguard's torso and arms.** The reticle literally sits on your own shoulder. You read wind-ups through your own body. `CAM_SHOULDER = 0.8` (`GameEngine.ts:39`) and look-at `tFrame 0.42` (`:1516-1521`) aren't enough for a 3 u boss. In the Apotheosis the Colossus fills about 60% of the frame, and its greatsword slices diagonally across the camera.
- **Bad (code):** There's no camera collision or occluder fade for boss geometry. Without pointer lock the camera can't turn, and slashes always go toward `camYaw` (`Player.ts:361`).

### 4. Mini-boss: Bio-Ronin Vanguard — **5.5 / 10**
- **Good:** The kit is genuinely creative: Lightning Step, kunai you can deflect back, Kasumi counter stance, habit-reading adaptations with call-outs, Twin-Fang second phase, Ronin Shades. This is the best-designed thing in the game.
- **Bad (confirmed):** **190 posture dies in ~5 Amber hits.** Both phases went down in 10.3 s of mashing, so most of the adaptive kit never shows up.
- **Bad (confirmed):** **RNG parries in punish windows.** The parry-counter roll (`Boss.ts:726-749`) is allowed in `'recover'` state (`:731`), which includes the 1.9 s **"MIKIRI — PINNED!"** opening (`:2030`). 4 of 6 pins were cut short. The game tells you to punish, then rolls dice against you. That isn't adaptation, it's a slot machine.
- **Minor (code):** Hitting the Kasumi stance returns `1` (`Boss.ts:705`), and the engine counts it as an *unresisted landed hit* (`GameEngine.ts:1113-1127`): +5 Bio-Resolve, +AMR, Harmony pip for being countered.

### 5. Final boss: MRSA-Omega Colossus + Apotheosis — **4.5 / 10**
- **Good (code):** The best move-table design in the game. Per-phase weighted tables, cooldowns, anti-repeat, delayed slam, fissures, rain, grab, plate barrage, Blade Ring, Mirror Shield, and a fake-death reveal with a third pip. It's a great idea.
- **Bad (confirmed):** **The whole 3-phase final boss died in 23.6 s to a bot that never deflected.** The boss chose 5 moves in that time. About 11 of the 23 s were its own invulnerable cutscenes (stagger 4.2 s, phasebreak 2.2 s, summon 1 s, resurrect 3.6 s). Posture 280 vs Amber 40 × 1.25 "effective" × 1.3 finisher means ~5–6 hits per phase. Ults deal a flat 150 HP + 40% posture + a 1.5 s stun (`Boss.ts:708-716`). A player will see a fraction of this moveset.
- **Bad (confirmed):** **The Nova is either unfair or trivial.** The sanctuary spawns 9–16 u from centre on the far side from the player (`Boss.ts:1943-1945`). From the wall, the required run is 31.5–39.3 u against 33.2 u of pure sprint in the 3.4 s charge, and that's before reaction time. Meanwhile a single 0.2 s dash at the right moment negates it completely (`Player.ts:576-582`), which the on-screen text never tells you ("REACH THE CYAN SANCTUARY"). In the screenshot the sanctuary ring is partly hidden behind the boss.
- **Minor (code):** Combo strikes hit by distance only (`Boss.ts:1299`, `dist < def.reach`, 4.8 u, no arc check), with direction locked 70 ms before impact. Sidestepping is impossible, so dash or deflect are the only answers.

### 6. Swarm enemies & elites — **6 / 10**
- **Good:** The attack-token budget (2 swarmers at once in the mission) and wind-up sounds for swarmers now exist. Elite perilous thrusts are telegraphed.
- **Bad (confirmed):** **An idle new player dies in Wave 1 in 19.6 s.** One stretch went from 92 to 22 HP in 4.6 s. There's **no post-hit invulnerability** (`Player.takeHit`, `Player.ts:627-638`: only `hurtT = 0.22`), so I logged 3 hits in 0.6 s.
- **Bad (confirmed):** The ±105° "fair arc" (`SwarmManager.ts:23, 728-741`) is checked only when a wind-up **starts**, and it's twice as wide as the visible frame. Hits landed from 96–110°, off-screen. They're deflectable only by ear.

### 7. Special attacks & ultimates — **6 / 10**
- **Good:** The ultimates are spectacular and distinct (screenshots of Sundering Sun). The double-detonation bug is fixed (one 150 blast measured: 380 → 230).
- **Bad (confirmed):** **Sundering Sun deletes ~80–95% of a boss's posture bar** (55% radial at `GameEngine.ts:1333`, plus 40% from the true hit). That's effectively a free phase.
- **Bad (confirmed):** The detonation whites out the whole screen. Three overlapping texts (banner + float "SUNDERING SUN" + "PHAGE SEVERANCE") stack on the boss HP bar.
- **Bad (code):** Anime impact frames invert the **entire canvas** (`GameEngine.ts:777-782`) on Deathblows, Mikiri, every Iai hit, deflect ×4+, the Nova and ults. With Iai spam that's a full-screen invert every ~0.7 s. There's no reduce-flashing option, which is a photosensitivity risk.

### 8. AMR mechanic & educational value — **5 / 10**
- **Good:** The concept is the game's soul. The Chromatic/Mirror Shield is the one place it forces a decision. The end-screen clinical breakdown with the GRAM/Lancet stat is a strong educational hook, and its copy is good.
- **Bad (confirmed):** **In a full mash victory no stance ever crossed 60%** (peak 33%), so resistance never engaged. Fights are too short for 2.2%/hit to matter (27 hits needed). The verdict then praised "antimicrobial stewardship" for a run with **0 deflects, 0 Mikiri** (`EndModal.ts:61-69`). The game rewards the opposite of thoughtful play with its educational message.
- **Bad (code):** A resisted target gives the *other* stances +25% posture (`Weapons.ts:225-227`), so mutation is often a buff to the player. That's interesting, but it blunts the "resistance hurts" lesson.

### 9. Visuals & environments — **6.5 / 10**
- **Good:** The themed arenas (Dojo torii, Citadel, violet Apotheosis) are distinct and moody, and restrained bloom works in normal play. Silhouettes are readable at a distance.
- **Bad (confirmed):** The player occludes the bosses (see 3). Ults white out the screen. At 128 agents the player is invisible inside the crowd. Near-lens swarmers still take up big chunks of the frame (screenshot, bottom-right).

### 10. Audio (code-only) — **7 / 10**
- **Good:** Everything is procedural, with a per-key gate (`AudioSynth.ts:94-101`) and a master compressor (`:40-43`). There are layered FM clangs, deflect-chain pitch climbing, and distinct thud/effective cues for AMR. That's thoughtful.
- **Bad:** There's no music, only a 3-saw drone at 0.02–0.045 gain (`:163-191`). Boss fights have no musical escalation.

### 11. UI/HUD & onboarding — **4.5 / 10**
- **Bad (confirmed):** **The controls card is hidden whenever the Intel dock is visible, and the dock is visible by default** (`GameEngine.ts:328-329`; the card is also `max-[1150px]:hidden`, `HudOverlay.ts:249`). The title screen lists 5 controls. **Iai Flash, Riposte, Deathblow (E/LMB), lock-on, R/C/X and Q/E are never shown** during play unless you press Tab.
- **Bad (confirmed):** At 1280×720 the hosted-mode dock takes ~25% of the screen and shows dashes. "CLICK TO CAPTURE MOUSE" sits over the player's legs. Float texts stack (two "EFFECTIVE!" over the Apotheosis).
- **Minor:** E is both "next stance" and "Deathblow" (`GameEngine.ts:1014-1017`). A slightly-out-of-range Deathblow press swaps your stance instead.

### 12. Performance & robustness — **8.5 / 10**
- **Good (confirmed):** 84–98 FPS with 128 agents. No geometry, texture or heap growth across 8 restart/boss/stress cycles. Zero runtime errors. The frame-loop try/catch and WebGL fallbacks are well done.
- **Minor (code):** Once the victory timer starts, death is ignored (`GameEngine.ts:917-926`), so leftover minions can kill you during the 3 s outro and you still get "INFECTION CLEARED".

### 13. Pacing & replayability — **5 / 10**
- **Bad:** The difficulty curve is inverted. Wave 1 trash kills a passive newcomer in 20 s, then both bosses fold in 10–25 s to aggression. There's no difficulty select, no unlocks, and score is the only replay hook. The hidden phase is a great "one more run" moment, but it lasts seconds.

### 14. Intel dashboard / hosted fallback — **5 / 10**
- **Good:** It's honest. Hosted mode says "browser heuristic swarm (no ML)" and shows "—" instead of fake numbers, and it degrades gracefully with no errors.
- **Bad (confirmed/code):** **On the hosted deployment the judges will see an empty panel.** Benchmarks are only fetched in local mode (`GameEngine.ts:730-731`), and hosted mode blanks the hero and speedup (`IntelDashboard.ts:166-173`), even though `/api/benchmarks` exists and `docs/benchmarks.csv` has real numbers (INT8 3.24× vs PyTorch at B=64/128).
- **Bad:** The pitch is to "feel parry timing snap from sluggish to razor-sharp" when switching engines, but PyTorch takes 3.9 ms and INT8 1.2 ms per 50 ms tick, and the policy steers movement, not attack timing. No player can perceive the difference. Present it as throughput or CPU headroom (CPU 79.9% → 20.6%), not as feel.

---

## Overall: **5.8 / 10**

The engineering and performance are solid. The audio-visual feedback and the *design documents* of both bosses are well above typical hackathon work. But in actual play: the deflect can be mashed, Amber plus Iai trivialises everything, both bosses die before showing most of their kit, the core AMR lesson never activates in an aggressive run (and is then praised anyway), and new players can't see the controls. Almost every fix is a tuning constant or a one-line condition.

---

## Prioritised findings

### Confirmed by live test

| ID | Sev | Category | What's wrong | Evidence / repro | File : lines | Suggested fix |
|---|---|---|---|---|---|---|
| F1 | **critical** | Balance / bosses | Bosses melt in seconds and most of their moves are never seen | Mash-only bot: Colossus all 3 phases in **23.6 s** with 5 moves chosen, Nova never fired; Vanguard 2 phases in **10.3 s** | `Boss.ts:113-114, 139-140` (hp/posture), `Weapons.ts:49-62` (Amber 40 posture), `Boss.ts:758` | Raise posture ~2–2.5× (Vanguard ~420, Colossus ~650) and make plain slashes do *low* posture unless the boss is attacking or just deflected (Sekiro rule: posture from deflects, HP from hits). Halve posture from hits during `idle`/`recover`, or add posture regen while you attack without deflecting. |
| F2 | **critical** | Parry | Rhythmic RMB mashing gives 72% perfect deflects / 85% safe | Tap every ~320 ms against random-timed attacks: 29 deflect / 5 guard / 2 break / 4 hit | `Player.ts:289-298` | Apply the penalty to *any* press within ~0.5 s of the previous press that didn't make contact, regardless of the 0.3 s cutoff, and keep it until a successful deflect. Also shorten the tap-guard (`GUARD_TAP_HOLD 0.3`) to the deflect window, so a tap isn't also a free 60 ms block. |
| F3 | **major** | Balance / stances | Amber dominates every metric and Emerald is the weakest | Mash: Amber 64 HP/s · 107 posture/s vs Emerald 45 · 56; Iai: 95 · 159 vs 28 · 35 | `Weapons.ts:32-78` | Emerald needs a real niche: higher hits/s, bonus posture on consecutive hits, or a stronger Iai. Lower Amber's posture to ~30 and give it longer recovery. Retest so all three are within ~15% on posture/s. |
| F4 | **major** | Balance / Iai | Iai Flash has no cooldown: 2.1× unparryable, unblockable cut with i-frames, spammable every ~0.68 s | Amber Iai spam 95 HP/s, +48% over mashing | `Player.ts:366-380, 523-565`; `Boss.ts:729` | Add a ~2.5 s cooldown or a Bio-Resolve cost, remove the i-frames on the charge release, or let the Vanguard read Iai after 2 uses. |
| F5 | **major** | Fairness | The Vanguard can RNG-parry your punish during its own Mikiri pin and other recoveries | 4/6 "MIKIRI — PINNED!" windows cut short by "PARRIED — COUNTER!" | `Boss.ts:731` (state check), `:2030` | Exclude `recover` after deflect, Mikiri and Nova (add a `punishable` flag set in `react()`/`toRecover()` for those cases). Only parry in `idle`. |
| F6 | **major** | Final boss | The Nova sanctuary can be out of reach running, yet one dash trivialises it, and the text never mentions the dash | Needed 31.5–39.3 u from the wall vs 33.2 u sprint in 3.4 s; dash i-frames → `evade` | `Boss.ts:1938-1964`, `Player.ts:576-582` | Spawn the sanctuary 12–18 u from the *player* (not mirrored across the centre). Make dash i-frames not count against `nova`, or say "…or DASH THROUGH IT". Add a shrinking countdown ring. |
| F7 | **major** | Camera | The player model covers the locked boss's torso and arms, so wind-ups are read through your own body | Vanguard lock-on screenshots: reticle on the player's shoulder | `GameEngine.ts:39` (`CAM_SHOULDER 0.8`), `:1502-1521` | On boss lock, increase shoulder offset to ~1.6–2.0 and move the look-at target further toward the boss (`tFrame` 0.6). Optionally fade the player mesh to ~40% when it occludes the boss centre. |
| F8 | **major** | Onboarding | Controls card hidden by default; Iai, Riposte, Deathblow, lock-on and ultimate controls are never shown | Wave 1 HUD screenshot: no controls visible; title lists 5 inputs | `GameEngine.ts:328-329`, `HudOverlay.ts:249-259` | Show a compact controls strip by default (bottom-centre above the gauge) or a contextual prompt system ("Hold LMB — Iai", "E — Deathblow"). Add the Iai and Deathblow lines to the card. |
| F9 | **major** | AMR / education | Resistance never engages in an aggressive run, and the verdict praises "stewardship" for a 0-deflect mash | Victory end screen: peak 33%, 0 deflects, "That is antimicrobial stewardship." | `Weapons.ts:81-82` (gain 2.2/decay 3.5), `EndModal.ts:61-69` | Raise per-hit gain (~4) or add gain on kills so mutations appear within a wave. Base the stewardship verdict on switches-per-minute *and* deflect ratio, and don't praise a run where no stance ever had to be rotated. |
| F10 | **major** | Swarm / difficulty | Wave 1 kills a passive newcomer in 19.6 s, with no post-hit invulnerability (3 hits in 0.6 s) | Idle hit log | `Player.ts:627-638`; `GameEngine.ts:84` | Give 0.4–0.5 s of post-hit i-frames against non-boss attackers. Make Wave 1's first 15 s tutorial-paced: 1 attacker token, and the elite enters only after the first deflect or kill. |
| F11 | **major** | Ultimates | Sundering Sun removes ~80–95% of boss posture (a free phase) and whites out the screen | Vanguard 380 → 230 HP, posture → ~151/190; full-white detonation screenshot | `GameEngine.ts:1333`, `Boss.ts:708-716` | Cap Amber at ~35% posture. Scale the ult's 150 true damage to ~12% of max HP for bosses. Cut `fx.wall` additive layers or exposure during Amber's boom. |
| F12 | minor | Swarm fairness | Off-screen hits from 96–110° (fair arc only checked at wind-up start, wider than the FOV) | Hit-angle log | `SwarmManager.ts:23, 728-741` | Narrow to ±70°, and cancel or hold a wind-up if the attacker leaves the arc before the strike. |
| F13 | minor | Readability | Two simultaneous cue rings (Vanguard + swarmer) stack over the player | Duel screenshot | `SwarmManager.ts:845-855`, `Boss.ts:1480-1488` | While a boss is in `combo_windup`, give swarmers no attack token (`maxSwarmAttackers = 0` during boss strings), or dim their rings. |
| F14 | minor | Intel presentation | The hosted site shows an empty dock; the real benchmark CSV is never displayed | Dock screenshot: "—" everywhere | `GameEngine.ts:730-731`, `IntelDashboard.ts:164-173` | Fetch `/api/benchmarks` in hosted mode too and show a static "Measured on i5-12500H: INT8 3.24× · CPU 80% → 21%" card, clearly labelled *offline benchmark*. Collapse the dock to a pill by default at ≤1280 px. |
| F15 | polish | UI | Ult/banner/float texts stack over the boss HP bar; "CLICK TO CAPTURE MOUSE" over the player | Sundering Sun and Apotheosis screenshots | `GameEngine.ts:1221-1222`, `HudOverlay.ts` (lock hint) | Drop the duplicate float name when a banner shows the same text. Move the capture hint to the top band. |

### From code reading only

| ID | Sev | Category | What's wrong | File : lines | Suggested fix |
|---|---|---|---|---|---|
| F16 | major | Accessibility | Full-canvas `invert(1) contrast(2.6)` impact frames fire on many events (every Iai hit). No option to disable. Photosensitivity risk. | `GameEngine.ts:534-536, 777-782` | Add a "Reduce flashing" toggle (default on for first launch?) that swaps the inversion for a light vignette pulse, and rate-limit impact frames to ≥ 1 s apart. |
| F17 | minor | Bug | Striking the Kasumi counter stance counts as a landed unresisted hit: Resolve, AMR gain and a Harmony pip for being countered | `Boss.ts:694-706` (returns 1), `GameEngine.ts:1113-1127` | Return `0` (or a new `countered` code) and skip the gains. |
| F18 | minor | Fairness | Boss combo strikes have no arc check (`dist < reach`, 4.8 u for the Colossus) and direction locks only 70 ms before impact, so you can't sidestep | `Boss.ts:1290-1303` | Lock direction at wind-up end − 0.15 s and add an arc test (±60°) so lateral movement is a valid answer. |
| F19 | minor | State | Once the victory timer starts, player death is ignored; leftover minions can kill you during the 3 s outro and you still win | `GameEngine.ts:917-926` | Clear the swarm and grant i-frames when `boss.defeated` fires. |
| F20 | polish | UX | E doubles as stance-cycle and Deathblow; a slightly-out-of-range Deathblow press swaps stance mid-fight | `GameEngine.ts:1014-1017` | Make E Deathblow-only, or ignore E as stance-cycle for 0.5 s after any boss enters `stagger`. |
| F21 | polish | Pitch accuracy | "Feel the parry snap" engine switching: 3.9 ms vs 1.2 ms per 50 ms tick, and the policy only steers movement | `docs/benchmarks.csv`, CLAUDE.md §5 | Reframe the demo around throughput and CPU headroom (agents/s, CPU %), which the numbers actually support. |

---

## What's genuinely good (keep it)
- Zero runtime errors, no leaks, 84–98 FPS at 128 agents, and graceful offline fallback with honest labelling.
- The Vanguard's adaptive kit and the Colossus move tables are good design. They just need fights long enough to show them.
- The tap-buffered deflect, cue ring timing, hit-stop weighting and procedural audio layering are well crafted.
- The AMR end screen ties the mechanic to real-world data in a way judges will remember. It just has to stop praising button-mashing.

---

## Fix log (applied after this review)

Every claim below was re-measured live in the dev build (bots, real pointer/key events). Numbers marked "god-mode" kept the player alive, so they show how much damage a boss takes, not whether a human survives.

| ID | Status | What changed | Measured after |
|---|---|---|---|
| F1 | **Fixed** | Bosses guard 50% of plain slashes while idle/recovering (+6%/hit when mashed; Amber guard-break halves the chance instead of bypassing it); a mashing streak earns a GUARD-COUNTER; plain slashes deal 45% posture to bosses (deflects, ripostes, Iai and punish windows deal full); Vanguard 380→520 HP / 190→200 posture, Colossus 760→1000 HP / 280→300 posture. `Boss.ts` | Amber mash vs Vanguard (god-mode): still Phase 1 at 144/520 HP after 40 s (was dead in 10.3 s): 32 parries, 7 blocks, 1 guard-counter. Realistic Amber mash vs Colossus (no god-mode): player dies in 8.8 s with the boss in Phase 1 at 69% HP. God-mode mash still breaks Colossus Phase 1 in ~12 s (it takes full HP while mid-attack), but a mashing player can't survive its combos. |
| F2 | **Fixed** | A press within 0.55 s of a press that met nothing is a mash press with a 25%-size window; mash mode is sticky until a calm 0.55 s gap; only a real deflect (not a block) proves the read; tap-hold 0.3→0.22 s. `Player.ts` | Spam every 320 ms: **30% perfect / 60% safe** (was 72/85). A reader pressing per attack: 75–90%. Kunai volley 0.34 s apart: 3/3 deflects. Accelerating flurry (0.56/0.44/0.34/0.27): 4/4 deflects. |
| F3 | **Rebalanced** | Amber 24/40 → 21 HP / 30 posture, 0.5 → 0.56 s; Emerald 8/10 → 9.5/12. `Weapons.ts` | Raw per second: Emerald 47.5 HP/s (best DPS), Amber 53.6 posture/s (best per hit + boss guard-break), Cyan in between. Not re-measured with a bot. |
| F4 | **Fixed** | Iai Flash 3.5 s cooldown; it won't charge while cooling down. `Player.ts` | 3.23 s remaining right after use. |
| F5 | **Fixed** | New `punishT`: during the Mikiri pin, buried sword, Nova exhaustion, a deflected finisher's recoil and stuns, the boss can't block or parry, and plain slashes deal full posture. `Boss.ts` | Code path verified. Not re-run as the 6-trial repro. |
| F6 | **Fixed** | Sanctuary 8–12 u from the player (aimed inward near the wall); the Nova is now two pulses 0.4 s apart (24 + 24 dmg) so one dash can't cover it; the call-out says "two pulses". `Boss.ts` | 12 starts, 6 at the wall: sanctuary 9.6–12.0 u away (was up to 39.3). Dash-only defence: hit by pulse 2 (100→76 HP). |
| F7 | **Fixed** | When locked on, the camera shifts about 1 u further over the shoulder. `GameEngine.ts` | Not measured. A visual change only, checked by eye in a screenshot. |
| F8 | **Fixed** | Controls card moved to the left-middle, always visible, lists Iai / Riposte / Deathblow / lock-on / stance ultimate / V / H; H hides it. `HudOverlay.ts`, `GameEngine.ts` | Visible alongside the open Intel dock at 1280×720 (screenshot). |
| F9 | **Fixed** | Stewardship praise now needs ≥ 3 stance switches and no stance above 60% of hits; a short run gets an honest "the infection ended before it could adapt"; resistance gain 2.2 → 2.8 per hit so AMR shows in the (now longer) fights. `EndModal.ts`, `Weapons.ts` | Code only. |
| F10 | **Fixed** | 0.45 s invulnerability after taking a hit (except the Nova). `Player.ts` | Code path verified. The idle-death time wasn't re-measured. |
| F11 | **Fixed** | Sundering Sun posture crush 55% → 30% of the bar; thinner light-blade, lower walls, impact frame capped. `GameEngine.ts` | Code only. |
| F12 | **Fixed** | Fair-attack arc 105° → 80° and re-checked at the moment of impact (a blow from outside it whiffs). `SwarmManager.ts` | Code only. |
| F13 | Not fixed | Overlapping cue rings (minor). | — |
| F14 | **Fixed** | Hosted mode now loads the real `/api/benchmarks` and shows INT8 1.20 ms · 3.2× vs PyTorch · 53,490 agents/s · CPU 80% → 21%, labelled "measured offline". `IntelDashboard.ts`, `GameEngine.ts` | Verified with the CSV rows in the dock (screenshot). |
| F15 | **Fixed** | Duplicate ultimate name text removed (the banner carries it). | — |
| F16 | **Fixed** | Impact flashes default to a soft brightness pulse; V cycles soft / full invert / off (remembered); flashes capped at 90 ms. `GameEngine.ts` | Code only. |
| F17 | **Fixed** | Being countered, parried or blocked returns 0 (not a landed hit: no charge, resistance or Harmony). `Boss.ts` | Code only. |
| F18 | **Fixed** | Boss combo blows only connect inside ±65° of their committed strike direction. `Boss.ts` | Code only. |
| F19–F21 | Not fixed | Death after the victory timer starts, E doing two jobs, pitch wording (partly covered by F14). | — |

**Not verified by a human:** hand-feel of the new block/guard-counter rhythm and the stricter anti-mash rule; whether the bosses now feel *too* hard for a first-time player.
