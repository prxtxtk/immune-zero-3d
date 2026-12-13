/**
 * Unified swarm-brain interface. Both the client-side heuristic (hosted Mode A) and the
 * local Intel OpenVINO WebSocket provider (Mode B, Slice 3) consume exactly the
 * observation format of the `/ws/swarm` contract (CLAUDE.md §6).
 *
 * Melee note: the contract's `bullets` slot carries *threats* — active Phage-Blade slash
 * fronts and reflected spore-bolts — as `[x, z, vx, vz]`.
 */
export interface SwarmObservation {
  /** [x, z, vx, vz, active_stance] */
  player: number[];
  /** up to 32 nearest player threats [x, z, vx, vz] */
  bullets: number[][];
  /** [id, x, z, vx, vz, hp, resist_type] — resist_type is -1 when unmutated */
  agents: number[][];
}

/**
 * Per-agent action, 4 floats in [-1, 1] (policy Tanh head):
 *   [0] move dir x, [1] move dir z, [2] aggression (>0 engage), [3] dodge (>0 burst)
 */
export type SwarmAction = Float32Array;

export interface SwarmProvider {
  readonly name: string;
  readonly kind: 'heuristic' | 'intel';
  /** Called at the AI tick rate (20 Hz) with the current observation. */
  tick(obs: SwarmObservation, dt: number): void;
  /** Latest action for an agent id, or undefined if none yet. */
  getAction(id: number): SwarmAction | undefined;
  /** Drop cached state for agents that no longer exist. */
  forget(id: number): void;
  dispose(): void;
}

export const AI_TICK_HZ = 20;
