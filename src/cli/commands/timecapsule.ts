/**
 * CLI commands for TimeCapsule operations
 *
 * zero timecapsule seal  — seal a ZKP proof inside a time-bounded capsule
 * zero timecapsule open  — open (verify) a capsule at the given sequence position
 * zero timecapsule info  — print capsule metadata without opening
 *
 * Design principle: time is a VALUE (sequence counter), not a wall clock.
 * No epochs.  No timestamps.  Only discrete quantised steps.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import fs from 'fs/promises';
import path from 'path';
import { ZeroContext } from '@/context/ZeroContext.js';
import { FileHandler } from '../handlers/FileHandler.js';
import {
  sealTimeCapsule,
  openTimeCapsule,
  isTimeCapsuleValid,
  serialiseCapsule,
  deserialiseCapsule,
  DEFAULT_INTERVALS,
} from '../../timecapsule/timecapsule.js';
import type { ITimeInterval } from '../../timecapsule/types.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Parse a comma-separated list of interval values into ITimeInterval[].
 * e.g. "5,15,30" → [{name:"t1",value:5},{name:"t2",value:15},{name:"t3",value:30}]
 */
function parseIntervals(raw?: string): ITimeInterval[] {
  if (!raw) return DEFAULT_INTERVALS;
  return raw.split(',').map((part, i) => {
    const value = parseInt(part.trim(), 10);
    if (isNaN(value) || value <= 0) {
      throw new Error(`Invalid interval value at position ${i + 1}: "${part.trim()}"`);
    }
    return { name: `t${i + 1}`, value };
  });
}

async function writeCapsuleFile(outputPath: string, capsule: ReturnType<typeof serialiseCapsule>): Promise<void> {
  const dir = path.dirname(outputPath);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(outputPath, JSON.stringify(capsule, null, 2), 'utf8');
}

async function readCapsuleFile(inputPath: string): Promise<ReturnType<typeof deserialiseCapsule>> {
  const raw = await fs.readFile(inputPath, 'utf8');
  return deserialiseCapsule(JSON.parse(raw));
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/**
 * Registers the top-level `zero timecapsule` command with sub-commands.
 */
export function registerTimeCapsuleCommand(program: Command): Command {
  const capsuleCmd = program
    .command('timecapsule')
    .alias('tc')
    .description('Manage ZKP time capsules (sequence-bounded proof containers)');

  registerSealSubCommand(capsuleCmd);
  registerOpenSubCommand(capsuleCmd);
  registerInfoSubCommand(capsuleCmd);

  return program;
}

// ── seal ──────────────────────────────────────────────────────────────────────

function registerSealSubCommand(parent: Command): void {
  parent
    .command('seal')
    .description('Seal a ZKP proof inside a time capsule')
    .requiredOption('-p, --proof <file>', 'ZKP proof file (from the `prove` command)')
    .requiredOption('-c, --challenge <file>', 'Challenge file the proof responds to')
    .requiredOption('-d, --id <file>', 'Identity file (.zid) the capsule is bound to')
    .requiredOption('-o, --output <file>', 'Output capsule file (.ztc)')
    .option('-t, --intervals <list>', 'Comma-separated sequence interval values (default: 5,15,30)')
    .option('-w, --window <n>', 'Override window size in sequence units')
    .option('-s, --sequence <n>', 'Override the seal sequence counter')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (opts) => {
      const spinner = ora('Sealing time capsule…').start();
      try {
        const context = ZeroContext.create();

        // Read inputs
        const proof     = await FileHandler.readProof(opts.proof);
        const challenge = await FileHandler.readChallenge(opts.challenge);
        const id        = await FileHandler.readId(opts.id);

        // Parse options
        const intervals      = parseIntervals(opts.intervals);
        const windowOverride = opts.window   ? parseInt(opts.window,   10) : undefined;
        const seqOverride    = opts.sequence ? parseInt(opts.sequence, 10) : undefined;

        // Seal the capsule
        const capsule = sealTimeCapsule(context, id, proof, challenge, {
          intervals,
          windowOverride,
          sequenceOverride: seqOverride,
        });

        // Write to disk
        await writeCapsuleFile(opts.output, serialiseCapsule(capsule));

        spinner.succeed(chalk.green(`TimeCapsule sealed → ${opts.output}`));

        if (opts.verbose) {
          console.log(chalk.cyan('\nCapsule details:'));
          console.log(`  Seal sequence : ${capsule.sealSequence}`);
          console.log(`  Window size   : ${capsule.windowSize} units`);
          console.log(`  Quantum (GCD) : ${capsule.quantum}`);
          console.log(`  Poisson factor: ${capsule.poissonFactor.toFixed(4)}`);
          console.log(`  Intervals     : ${capsule.intervals.map(i => `${i.name}=${i.value}`).join(', ')}`);
        }
      } catch (err) {
        spinner.fail(chalk.red('Failed to seal capsule'));
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exit(1);
      }
    });
}

// ── open ──────────────────────────────────────────────────────────────────────

function registerOpenSubCommand(parent: Command): void {
  parent
    .command('open')
    .description('Open (verify) a time capsule at the given sequence position')
    .requiredOption('-i, --input <file>', 'Capsule file (.ztc) to open')
    .requiredOption('-d, --id <file>', 'Identity file (.zid) to verify against')
    .requiredOption('-s, --sequence <n>', 'Current sequence position (abstract integer)')
    .option('-v, --verbose', 'Show detailed output')
    .action(async (opts) => {
      const spinner = ora('Opening time capsule…').start();
      try {
        const context  = ZeroContext.create();
        const capsule  = await readCapsuleFile(opts.input);
        const id       = await FileHandler.readId(opts.id);
        const sequence = parseInt(opts.sequence, 10);

        if (isNaN(sequence)) {
          throw new Error('--sequence must be a valid integer');
        }

        const result = openTimeCapsule(context, capsule, id, sequence);

        if (result.valid) {
          spinner.succeed(chalk.green('TimeCapsule opened successfully — proof is valid'));
          if (opts.verbose) {
            console.log(chalk.cyan('\nOpen details:'));
            console.log(`  Sequence delta: ${result.delta}`);
            console.log(`  Quantum       : ${result.quantum}`);
          }
        } else {
          spinner.fail(chalk.red(`TimeCapsule could not be opened: ${result.reason}`));
          if (opts.verbose) {
            console.log(chalk.yellow(`  Delta  : ${result.delta}`));
            console.log(chalk.yellow(`  Quantum: ${result.quantum}`));
          }
          process.exit(1);
        }
      } catch (err) {
        spinner.fail(chalk.red('Failed to open capsule'));
        console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        process.exit(1);
      }
    });
}

// ── info ──────────────────────────────────────────────────────────────────────

function registerInfoSubCommand(parent: Command): void {
  parent
    .command('info')
    .description('Display metadata for a time capsule without verifying the proof')
    .requiredOption('-i, --input <file>', 'Capsule file (.ztc) to inspect')
    .option('-s, --sequence <n>', 'Check if this sequence is within the valid window')
    .action(async (opts) => {
      try {
        const capsule = await readCapsuleFile(opts.input);

        console.log(chalk.bold('\nTimeCapsule info'));
        console.log(`  Version       : ${capsule.version}`);
        console.log(`  Seal sequence : ${capsule.sealSequence}`);
        console.log(`  Window size   : ${capsule.windowSize} units`);
        console.log(`  Quantum (GCD) : ${capsule.quantum}`);
        console.log(`  Poisson factor: ${capsule.poissonFactor.toFixed(4)}`);
        console.log(`  Intervals     : ${capsule.intervals.map(i => `${i.name}=${i.value}`).join(', ')}`);
        console.log(`  Valid range   : [${capsule.sealSequence}, ${capsule.sealSequence + capsule.windowSize}]`);

        if (opts.sequence !== undefined) {
          const seq = parseInt(opts.sequence, 10);
          const inWindow = isTimeCapsuleValid(capsule, seq);
          const status = inWindow
            ? chalk.green(`✔  Sequence ${seq} is within the valid window`)
            : chalk.red(`✘  Sequence ${seq} is outside the valid window`);
          console.log(`\n  ${status}`);
        }
      } catch (err) {
        console.error(chalk.red(`Failed to read capsule: ${err instanceof Error ? err.message : String(err)}`));
        process.exit(1);
      }
    });
}
