/**
 * TimeCapsule type definitions for node-zero
 *
 * A TimeCapsule is a ZKP-sealed structure whose validity is governed by
 * abstract sequence-based "time" intervals rather than wall-clock epochs.
 *
 * Design principles (from the ZKP time-capsule video):
 *   - T is a VALUE, not a clock.  No epochs, no timestamps, no clock sync.
 *   - T_i ∈ T : time is modelled as set membership over discrete intervals.
 *   - T ≠ T′ : time must not equal its own derivative (no monotonic drift).
 *   - GCD(T₁, T₂, …) = quantum : the minimal indivisible unit of time.
 *   - x² + y² = t² : spatial proof (x) and temporal proof (y) combine into
 *     the Poisson factor (t) that constrains the capsule's validity window.
 *
 * Concretely, a "sequence" is an abstract integer counter maintained by the
 * caller (e.g. number of authentication operations performed, proof invocations,
 * etc.).  It is completely independent of wall-clock time.
 */

/**
 * A single named time-interval used to build the T_i set.
 * Values are in abstract sequence units, not milliseconds.
 */
export interface ITimeInterval {
  /** Human-readable label (e.g. "short", "medium", "long") */
  name: string;
  /** Interval size in sequence units (must be a positive integer) */
  value: number;
}

/**
 * A sealed TimeCapsule.
 * Contains a ZKP proof that is only openable within the defined window.
 */
export interface ITimeCapsule {
  /** Protocol version */
  version: number;

  /** The ZKP proof sealed inside the capsule */
  proof: Buffer;

  /** The ZKP challenge that the proof responds to */
  challenge: Buffer;

  /** SHA-256 digest of the IZeroId hash that this capsule is bound to */
  idHash: Buffer;

  /** The T_i set used to construct the capsule */
  intervals: ITimeInterval[];

  /**
   * GCD of all interval values — the minimal indivisible sequence unit.
   * Equivalent to the "quantum" in the video.
   */
  quantum: number;

  /**
   * Abstract sequence counter value at the moment the capsule was sealed.
   * NOT a Unix timestamp.
   */
  sealSequence: number;

  /**
   * Number of sequence steps for which the capsule remains valid
   * (defaults to the largest interval value).
   */
  windowSize: number;

  /**
   * Poisson factor: t = √(x² + y²)
   * where x = sealSequence, y = quantum.
   * Captures the combined spatial/temporal proof constraint.
   */
  poissonFactor: number;
}

/**
 * Options for sealing a TimeCapsule.
 */
export interface ITimeCapsuleOptions {
  /**
   * Custom T_i interval set.
   * Defaults to DEFAULT_INTERVALS if omitted.
   */
  intervals?: ITimeInterval[];

  /**
   * Override the computed window size.
   * Defaults to max(intervals.map(i => i.value)).
   */
  windowOverride?: number;

  /**
   * Override the sequence counter used as sealSequence.
   * Defaults to context.activeIds at seal time.
   */
  sequenceOverride?: number;
}

/**
 * Result of opening (verifying) a TimeCapsule.
 */
export interface ITimeCapsuleOpenResult {
  /** Whether the capsule was successfully opened */
  valid: boolean;
  /** Human-readable reason if invalid */
  reason?: string;
  /** The sequence delta from seal to open */
  delta?: number;
  /** Capsule quantum */
  quantum?: number;
}
