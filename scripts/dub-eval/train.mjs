// Fits the Tamil dub model (L2-regularised logistic regression) on signals.json,
// reports leave-one-out accuracy for each detection level, and with --write saves
// the weights to src/language/dub-model.json. With --tv: the series model, from
// signals-tv.json into src/language/dub-model-tv.json.
// Usage: npm run dubs:train [-- --write] [-- --tv]

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dubFeatures, FEATURE_NAMES, tvDubFeatures, TV_FEATURE_NAMES, scoreWithWeights } from '../../src/language/dub-signals.js'

const dir = fileURLToPath(new URL('.', import.meta.url))
const tv = process.argv.includes('--tv')
const modelFile = tv ? 'dub-model-tv.json' : 'dub-model.json'
const modelPath = fileURLToPath(new URL(`../../src/language/${modelFile}`, import.meta.url))
const signalsFile = `${dir}signals${tv ? '-tv' : ''}.json`
if (!existsSync(signalsFile)) {
  console.error(`No ${signalsFile.slice(dir.length)} yet: run npm run dubs:fetch${tv ? ' -- --tv' : ''} first (it is TMDB data, so it is not in the repository)`)
  process.exit(1)
}
const { rows } = JSON.parse(readFileSync(signalsFile, 'utf8'))
const featuresOf = tv ? tvDubFeatures : dubFeatures
const names = tv ? TV_FEATURE_NAMES : FEATURE_NAMES
const LAMBDA = 0.05
// Series scores sit lower (fewer signals), so the series model has its own cut-offs,
// chosen on the leave-one-out scores
const LEVELS = tv ? { strict: 0.7, balanced: 0.55, more: 0.5 } : { strict: 0.8, balanced: 0.65, more: 0.5 }

function fit(data) {
  const w = Object.fromEntries(['bias', ...names].map((name) => [name, 0]))
  const xs = data.map((row) => ({ x: featuresOf(row.signals), y: row.dubbed ? 1 : 0 }))
  const rate = 0.5
  for (let epoch = 0; epoch < 6000; epoch++) {
    const grad = Object.fromEntries(Object.keys(w).map((name) => [name, 0]))
    for (const { x, y } of xs) {
      let z = w.bias
      for (const name of names) z += w[name] * x[name]
      const err = 1 / (1 + Math.exp(-z)) - y
      grad.bias += err
      for (const name of names) grad[name] += err * x[name]
    }
    for (const name of Object.keys(w)) {
      const reg = name === 'bias' ? 0 : LAMBDA * w[name]
      w[name] -= rate * (grad[name] / xs.length + reg)
    }
  }
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round(v * 1000) / 1000]))
}

function report(label, scored) {
  console.log(`\n${label}`)
  for (const [level, threshold] of Object.entries(LEVELS)) {
    const tp = scored.filter((r) => r.dubbed && r.score >= threshold).length
    const fp = scored.filter((r) => !r.dubbed && r.score >= threshold).length
    const fn = scored.filter((r) => r.dubbed && r.score < threshold).length
    const tn = scored.length - tp - fp - fn
    const precision = tp + fp ? tp / (tp + fp) : 1
    const recall = tp + fn ? tp / (tp + fn) : 0
    console.log(`  ${level.padEnd(8)} (score >= ${threshold}): shown ${tp + fp}, right ${tp}, wrong ${fp}, missed ${fn} | precision ${(precision * 100).toFixed(0)}%, found ${(recall * 100).toFixed(0)}% of dubs, accuracy ${(((tp + tn) / scored.length) * 100).toFixed(0)}%`)
  }
}

// Leave-one-out: each title is scored by a model that never saw it
const loo = rows.map((row, i) => {
  const weights = fit(rows.filter((_, j) => j !== i))
  return { ...row, score: scoreWithWeights(row.signals, weights) }
})
report(`Leave-one-out on ${rows.length} labelled titles (honest estimate)`, loo)

const weights = fit(rows)
console.log('\nPer-title leave-one-out scores (mistakes at the balanced level marked !):')
for (const r of [...loo].sort((a, b) => b.score - a.score)) {
  const wrong = (r.score >= LEVELS.balanced) !== r.dubbed
  console.log(`  ${wrong ? '!' : ' '} ${r.score.toFixed(2)} ${r.dubbed ? 'DUB' : '   '} ${r.title} [${r.signals.original_language}]`)
}
console.log('\nWeights fitted on all titles:', weights)

if (process.argv.includes('--write')) {
  const version = `logreg-${tv ? 'tv-' : ''}${new Date().toISOString().slice(0, 10)}-n${rows.length}`
  writeFileSync(modelPath, JSON.stringify({ version, trained_on: rows.length, weights, thresholds: LEVELS }, null, 2) + '\n')
  console.log(`\nSaved ${version} to src/language/${modelFile}`)
}
