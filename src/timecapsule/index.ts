/**
 * TimeCapsule module — public API
 *
 * Zero-knowledge proof capsules whose validity is governed by abstract
 * sequence-based intervals rather than wall-clock time.
 *
 * Usage:
 *   import { sealTimeCapsule, openTimeCapsule } from '@obinexuscomputing/zero/timecapsule';
 */

// Core operations
export {
  sealTimeCapsule,
  openTimeCapsule,
  isTimeCapsuleValid,
  serialiseCapsule,
  deserialiseCapsule,
  gcd,
  computeGCDArray,
  computePoissonFactor,
  DEFAULT_INTERVALS,
  CAPSULE_VERSION,
} from './timecapsule.js';

// Types
export type {
  ITimeCapsule,
  ITimeInterval,
  ITimeCapsuleOptions,
  ITimeCapsuleOpenResult,
} from './types.js';
