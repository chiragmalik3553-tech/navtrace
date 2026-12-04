// NavTrace benchmark runner (Node only; see docs/PERFORMANCE.md).
//
//   npm run bench                       full plan, writes benchmarks/results/latest.json
//   npm run bench -- --label baseline   writes benchmarks/results/baseline.json
//   npm run bench -- --quick            sizes 100 and 500 only (smoke run)
//   npm run bench -- --compare baseline optimized
//
// The benchmark code (src/benchmarks/*.ts) is TypeScript executed through
// Node's built-in type stripping; the resolve hook below only adds the
// `.ts` extension to the extensionless relative imports the sources use.
// Storage timings use fake-indexeddb and do not represent browser IndexedDB.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context)
      throw error
    }
  },
})

const here = dirname(fileURLToPath(import.meta.url))
const resultsDir = join(here, 'results')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : args[index + 1]
}

/** Warm-up and measured runs per session size. */
const RUNS = { 100: [3, 20], 500: [2, 10], 1000: [1, 7], 2000: [1, 5], 4000: [1, 3] }
const CORE = ['live.dispatch', 'replay.verify', 'recovery.resume', 'storage.load']
const COLD_OPERATIONS = ['live.dispatch', 'replay.verify', 'recovery.resume', 'whatif.fork-cold', 'whatif.compare-cold', 'storage.save', 'storage.load', 'storage.import']
const COLD_SIZES = [100, 1000]
const COLD_PROCESSES = 3

function plan(quick) {
  const sizes = quick ? [100, 500] : [100, 500, 1000, 2000]
  const steps = []
  for (const size of sizes) steps.push({ kind: 'mixed', size, operations: null })
  for (const size of sizes) steps.push({ kind: 'deep', size, operations: CORE })
  if (!quick) steps.push({ kind: 'mixed', size: 4000, operations: [...CORE, 'storage.import'] })
  return steps
}

const log = (...parts) => process.stderr.write(`${parts.join(' ')}\n`)
const env = () => ({ now: () => performance.now(), heapUsed: () => process.memoryUsage().heapUsed, gc: globalThis.gc })

async function loadSuite() {
  return import(join(here, '../src/benchmarks/suite.ts'))
}

/** Child mode: one cold measurement in this fresh process. */
async function coldSample(operationName, kind, size) {
  const suite = await loadSuite()
  const fixture = suite.buildFixture(kind, size)
  const operation = suite.OPERATIONS.find((op) => op.name === operationName)
  const result = await suite.measure(operation, fixture, env(), 0, 1)
  process.stdout.write(JSON.stringify(result.timesMs[0]))
}

function environment() {
  return {
    node: process.version,
    platform: `${platform()} ${release()} ${arch()}`,
    cpu: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
    gcExposed: typeof globalThis.gc === 'function',
    storage: 'fake-indexeddb (in-memory, Node); not browser IndexedDB',
  }
}

async function runPlan(label, quick, skipCold) {
  const suite = await loadSuite()
  const measurements = []
  const workloads = []
  const memory = []
  for (const step of plan(quick)) {
    log(`fixture ${step.kind} ${step.size}`)
    const fixture = suite.buildFixture(step.kind, step.size)
    workloads.push({ kind: step.kind, size: step.size, seed: suite.SEED, finalEventDigest: fixture.finalEventDigest, shape: fixture.shape })
    const [warmups, runs] = RUNS[step.size]
    for (const operation of suite.OPERATIONS) {
      if (step.operations && !step.operations.includes(operation.name)) continue
      const result = await suite.measure(operation, fixture, env(), warmups, runs)
      measurements.push(result)
      log(`  ${operation.name.padEnd(28)} median ${result.medianMs.toFixed(2).padStart(10)} ms  (n=${runs}, MAD ${(result.madRatio * 100).toFixed(1)}%)`)
    }
    if ((step.kind === 'mixed' && (step.size === 1000 || step.size === 2000)) || (step.kind === 'deep' && step.size === 2000)) {
      memory.push(...(await suite.measureMemory(fixture, env())))
    }
  }

  const cold = []
  if (!skipCold) {
    for (const size of quick ? [100] : COLD_SIZES) {
      for (const operation of COLD_OPERATIONS) {
        const times = []
        for (let i = 0; i < COLD_PROCESSES; i++) {
          const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--cold-sample', operation, 'mixed', String(size)], { encoding: 'utf8', maxBuffer: 1 << 20 })
          if (child.status !== 0) throw new Error(`cold sample failed: ${child.stderr}`)
          times.push(Number(child.stdout))
        }
        const summary = suite.summarize(times)
        cold.push({ operation, workload: 'mixed', size, processes: COLD_PROCESSES, timesMs: times, ...summary })
        log(`  cold ${operation.padEnd(24)} ${size}: median ${summary.medianMs.toFixed(2)} ms (${COLD_PROCESSES} fresh processes)`)
      }
    }
  }

  mkdirSync(resultsDir, { recursive: true })
  const file = join(resultsDir, `${label}.json`)
  writeFileSync(file, `${JSON.stringify({ label, environment: environment(), runsPerSize: RUNS, workloads, measurements, cold, memory }, null, 2)}\n`)
  log(`wrote ${file}`)
}

function fmt(ms) {
  return ms >= 100 ? ms.toFixed(0) : ms >= 1 ? ms.toFixed(1) : ms.toFixed(3)
}

function compare(baseLabel, nextLabel) {
  const read = (label) => JSON.parse(readFileSync(join(resultsDir, `${label}.json`), 'utf8'))
  const base = read(baseLabel)
  const next = read(nextLabel)
  const lines = []
  // Identical workloads: same seeds must produce the same sessions.
  for (const w of base.workloads) {
    const other = next.workloads.find((x) => x.kind === w.kind && x.size === w.size)
    if (other && other.finalEventDigest !== w.finalEventDigest) lines.push(`WARNING: ${w.kind} ${w.size} produced a different session (${w.finalEventDigest} vs ${other.finalEventDigest})`)
  }
  lines.push('| Operation | Workload | Events | Baseline median (ms) | Optimized median (ms) | Change | Speedup | n (base/opt) |')
  lines.push('|---|---|---:|---:|---:|---:|---:|---|')
  for (const m of base.measurements) {
    const o = next.measurements.find((x) => x.operation === m.operation && x.workload === m.workload && x.size === m.size)
    if (!o) continue
    const change = ((m.medianMs - o.medianMs) / m.medianMs) * 100
    lines.push(`| ${m.operation} | ${m.workload} | ${m.size} | ${fmt(m.medianMs)} | ${fmt(o.medianMs)} | ${change >= 0 ? '−' : '+'}${Math.abs(change).toFixed(0)}% | ${(m.medianMs / o.medianMs).toFixed(2)}× | ${m.runs}/${o.runs} |`)
  }
  lines.push('')
  lines.push('| Cold operation (fresh process) | Events | Baseline median (ms) | Optimized median (ms) | Speedup |')
  lines.push('|---|---:|---:|---:|---:|')
  for (const m of base.cold) {
    const o = next.cold.find((x) => x.operation === m.operation && x.size === m.size)
    if (o) lines.push(`| ${m.operation} | ${m.size} | ${fmt(m.medianMs)} | ${fmt(o.medianMs)} | ${(m.medianMs / o.medianMs).toFixed(2)}× |`)
  }
  lines.push('')
  lines.push('| Memory probe | Workload | Events | Baseline retained (KiB) | Optimized retained (KiB) |')
  lines.push('|---|---|---:|---:|---:|')
  for (const m of base.memory) {
    const o = next.memory.find((x) => x.probe === m.probe && x.workload === m.workload && x.size === m.size)
    if (o) lines.push(`| ${m.probe} | ${m.workload} | ${m.size} | ${(m.retainedBytes / 1024).toFixed(0)} | ${(o.retainedBytes / 1024).toFixed(0)} |`)
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

if (flag('--cold-sample')) {
  const index = args.indexOf('--cold-sample')
  await coldSample(args[index + 1], args[index + 2], Number(args[index + 3]))
} else if (flag('--compare')) {
  const index = args.indexOf('--compare')
  compare(args[index + 1], args[index + 2])
} else {
  await runPlan(option('--label', 'latest'), flag('--quick'), flag('--no-cold'))
}
