/**
 * TimeCapsule core operations for node-zero
 *
 * Implements the time-as-value ZKP capsule system described in the
 * OBINexus ZKP lecture (Zero Management Procedure).
 *
 * Mathematical model
 * ------------------
 *   T_i ∈ T          – time is a set-membership relation over intervals
 *   T ≠ T′           – the sequence value must differ from its derivative
 *   quantum = GCD(T₁, T₂, …)  – minimal indivisible unit
 *   t = √(x² + y²)   – Poisson factor (x = sequence, y = quantum)
 *
 * There are NO wall-clock timestamps in a TimeCapsule.  "Time" is an
 * abstract sequence counter controlled by the caller.
 */

import crypto from 'crypto';
import { ZeroContext } from '../context/ZeroContext.js';
import { IZeroId } from '../types/encoding.js';
import { ZeroError, ZeroErrorCode } from '../errors/index.js';
import { verifyProof } from '../encoding/id.js';
import { constantTimeCompare } from '../utils/memory.js';
import {
  ITimeCapsule,
  ITimeInterval,
  ITimeCapsuleOptions,
  ITimeCapsuleOpenResult,
} from './types.js';

// ─── Constants ───────────────────────────────────────────────────────────────

export const CAPSULE_VERSION = 1;

/**
 * Default T_i interval set if none is provided.
 * Values: 5, 15, 30 sequence units — GCD = 5.
 */
export const DEFAULT_INTERVALS: ITimeInterval[] = [
  { name: 'short',  value: 5  },
  { name: 'medium', value: 15 },
  { name: 'long',   value: 30 },
];

// ─── Mathematical primitives ─────────────────────────────────────────────────

/**
 * Euclidean GCD for two positive integers.
 * Implements the principle T ≠ T′ by reducing time to its irreducible quantum.
 */
export function gcd(a: number, b: number): number {
  if (a <= 0 || b <= 0) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_ARGUMENT,
      'GCD inputs must be positive integers',
      { a, b }
    );
  }
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    [x, y] = [y, x % y];
  }
  return x;
}

/**
 * GCD of an array of positive integers.
 */
export function computeGCDArray(nums: number[]): number {
  if (!nums || nums.length === 0) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_ARGUMENT,
      'computeGCDArray requires at least one value',
      { count: nums?.length }
    );
  }
  return nums.reduce(gcd);
}

/**
 * Poisson factor: t = √(x² + y²)
 * x = sequence counter at seal time
 * y = quantum (GCD of all intervals)
 *
 * Represents the combined spatial (x) and temporal (y) proof constraint.
 */
export function computePoissonFactor(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
}

// ─── Capsule operations ───────────────────────────────────────────────────────

/**
 * Seal a ZKP proof inside a TimeCapsule.
 *
 * The capsule binds:
 *   1. The existing proof + challenge (ZKP evidence)
 *   2. The IZeroId it was created for (via its hash)
 *   3. A discrete validity window expressed in sequence units
 *
 * @param context   - Library context (provides the sequence counter)
 * @param id        - The identity the proof belongs to
 * @param proof     - ZKP proof buffer (from createProof / prove command)
 * @param challenge - ZKP challenge the proof responds to
 * @param options   - Optional overrides for intervals, window, sequence
 * @returns         A sealed ITimeCapsule
 */
export function sealTimeCapsule(
  context: ZeroContext,
  id: IZeroId,
  proof: Buffer,
  challenge: Buffer,
  options?: ITimeCapsuleOptions
): ITimeCapsule {
  if (!context || !id || !proof || !challenge) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_ARGUMENT,
      'context, id, proof, and challenge are all required',
      {
        hasContext: !!context,
        hasId: !!id,
        proofLength: proof?.length,
        challengeLength: challenge?.length,
      }
    );
  }

  const intervals = options?.intervals ?? DEFAULT_INTERVALS;
  if (intervals.length === 0) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_ARGUMENT,
      'At least one time interval must be provided',
      {}
    );
  }

  // Validate all interval values are positive integers
  for (const interval of intervals) {
    if (!Number.isInteger(interval.value) || interval.value <= 0) {
      throw new ZeroError(
        ZeroErrorCode.INVALID_ARGUMENT,
        `Interval "${interval.name}" must have a positive integer value`,
        { name: interval.name, value: interval.value }
      );
    }
  }

  const intervalValues = intervals.map((i) => i.value);
  const quantum = computeGCDArray(intervalValues);
  const windowSize = options?.windowOverride ?? Math.max(...intervalValues);

  // Sequence counter: use override or context.activeIds as the abstract clock
  const sealSequence = options?.sequenceOverride ?? context.activeIds;

  // Poisson factor: t = √(x² + y²)
  const poissonFactor = computePoissonFactor(sealSequence, quantum);

  // Bind to the IZeroId via a SHA-256 digest of its hash material
  const idHash = crypto
    .createHash('sha256')
    .update(id.hash)
    .update(id.salt)
    .digest();

  return {
    version: CAPSULE_VERSION,
    proof: Buffer.from(proof),
    challenge: Buffer.from(challenge),
    idHash,
    intervals,
    quantum,
    sealSequence,
    windowSize,
    poissonFactor,
  };
}

/**
 * Open (verify) a TimeCapsule at the given sequence position.
 *
 * Checks:
 *   1. currentSequence ∈ [sealSequence, sealSequence + windowSize]
 *   2. (currentSequence − sealSequence) % quantum === 0   (T_i alignment)
 *   3. The capsule is bound to the provided IZeroId
 *   4. The embedded ZKP proof is still valid
 *
 * @param context         - Library context
 * @param capsule         - The sealed TimeCapsule
 * @param id              - The IZeroId to verify against
 * @param currentSequence - Abstract sequence position at open time
 * @returns               An ITimeCapsuleOpenResult
 */
export function openTimeCapsule(
  context: ZeroContext,
  capsule: ITimeCapsule,
  id: IZeroId,
  currentSequence: number
): ITimeCapsuleOpenResult {
  if (!context || !capsule || !id) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_ARGUMENT,
      'context, capsule, and id are required',
      { hasContext: !!context, hasCapsule: !!capsule, hasId: !!id }
    );
  }

  const delta = currentSequence - capsule.sealSequence;

  // ── 1. Window membership check (T_i ∈ T) ──────────────────────────────────
  if (currentSequence < capsule.sealSequence) {
    return {
      valid: false,
      reason: 'Sequence is before the capsule seal point',
      delta,
      quantum: capsule.quantum,
    };
  }

  if (currentSequence > capsule.sealSequence + capsule.windowSize) {
    return {
      valid: false,
      reason: `Capsule has expired (window: ${capsule.windowSize} units from ${capsule.sealSequence})`,
      delta,
      quantum: capsule.quantum,
    };
  }

  // ── 2. Quantum alignment check (T ≠ T′ enforcement) ──────────────────────
  // Only valid at quantised steps from the seal point
  if (capsule.quantum > 0 && delta % capsule.quantum !== 0) {
    return {
      valid: false,
      reason: `Sequence ${currentSequence} is not aligned to quantum ${capsule.quantum}`,
      delta,
      quantum: capsule.quantum,
    };
  }

  // ── 3. Identity binding check ─────────────────────────────────────────────
  const expectedIdHash = crypto
    .createHash('sha256')
    .update(id.hash)
    .update(id.salt)
    .digest();

  if (constantTimeCompare(capsule.idHash, expectedIdHash) !== 0) {
    return {
      valid: false,
      reason: 'Capsule is not bound to the provided identity',
      delta,
      quantum: capsule.quantum,
    };
  }

  // ── 4. Embedded ZKP proof verification ───────────────────────────────────
  let proofValid: boolean;
  try {
    proofValid = verifyProof(context, capsule.proof, capsule.challenge, id);
  } catch {
    proofValid = false;
  }

  if (!proofValid) {
    return {
      valid: false,
      reason: 'Embedded ZKP proof verification failed',
      delta,
      quantum: capsule.quantum,
    };
  }

  return { valid: true, delta, quantum: capsule.quantum };
}

/**
 * Quick validity window check without full proof re-verification.
 * Checks only T_i membership and quantum alignment.
 *
 * @param capsule         - The sealed TimeCapsule
 * @param currentSequence - Abstract sequence position to check
 * @returns               true if the sequence is within the valid window
 */
export function isTimeCapsuleValid(
  capsule: ITimeCapsule,
  currentSequence: number
): boolean {
  if (!capsule) return false;

  const delta = currentSequence - capsule.sealSequence;

  if (delta < 0 || delta > capsule.windowSize) return false;
  if (capsule.quantum > 0 && delta % capsule.quantum !== 0) return false;

  return true;
}

/**
 * Serialise a TimeCapsule to a JSON-safe plain object.
 * Buffers are base64-encoded; intervals are preserved as-is.
 */
export function serialiseCapsule(capsule: ITimeCapsule): Record<string, unknown> {
  return {
    version: capsule.version,
    proof: capsule.proof.toString('base64'),
    challenge: capsule.challenge.toString('base64'),
    idHash: capsule.idHash.toString('base64'),
    intervals: capsule.intervals,
    quantum: capsule.quantum,
    sealSequence: capsule.sealSequence,
    windowSize: capsule.windowSize,
    poissonFactor: capsule.poissonFactor,
  };
}

/**
 * Deserialise a TimeCapsule from the JSON-safe plain object produced
 * by serialiseCapsule().
 */
export function deserialiseCapsule(raw: Record<string, unknown>): ITimeCapsule {
  try {
    return {
      version:       raw.version as number,
      proof:         Buffer.from(raw.proof as string, 'base64'),
      challenge:     Buffer.from(raw.challenge as string, 'base64'),
      idHash:        Buffer.from(raw.idHash as string, 'base64'),
      intervals:     raw.intervals as ITimeInterval[],
      quantum:       raw.quantum as number,
      sealSequence:  raw.sealSequence as number,
      windowSize:    raw.windowSize as number,
      poissonFactor: raw.poissonFactor as number,
    };
  } catch (err) {
    throw new ZeroError(
      ZeroErrorCode.INVALID_FORMAT,
      'Failed to deserialise TimeCapsule',
      {},
      err instanceof Error ? err : undefined
    );
  }
}
