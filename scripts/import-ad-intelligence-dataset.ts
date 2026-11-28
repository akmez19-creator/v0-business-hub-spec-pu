/**
 * Operator import of an ALREADY COMPLETED Apify run into Ad Intelligence, through the
 * module's own store/ingestion path so provenance, dedup and history behave exactly
 * as they would for a cron-driven run.
 *
 * It can never start a paid run: the provider passed to the tick has startRun replaced by
 * a function that throws, and the run identity is written with the `submitted` transition
 * using the IDs the operator verified in Apify.
 *
 *   pnpm exec tsx scripts/import-ad-intelligence-dataset.ts \
 *     --env /tmp/preview.env --run 7maEmjZOvDruedkpd --dataset rSpcofa4KULm0gsrW \
 *     --verified-succeeded --public-dataset
 *
 * --verified-succeeded  Operator attests the run finished SUCCEEDED (skips the provider poll
 *                       when no valid provider token is available in this shell).
 * --public-dataset      Read the dataset without an Authorization header. Only works when the
 *                       dataset is publicly readable; used when the shell holds no real token.
 */
import { readFileSync } from 'node:fs'
import { getConfiguration } from '../lib/ad-intelligence/config'
import { runCollectionTick, type CollectionStore } from '../lib/ad-intelligence/ingestion'
import { getDatasetPage, getRun, type ProviderConfiguration } from '../lib/ad-intelligence/provider'
import { createCollectionStore } from '../lib/ad-intelligence/store'

function argument(flag: string) {
  const index = process.argv.indexOf(flag)
  return index === -1 ? null : process.argv[index + 1] ?? null
}
const envFile = argument('--env')
if (envFile) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const separator = line.indexOf('=')
    if (!/^[A-Z0-9_]+=/.test(line)) continue
    const key = line.slice(0, separator)
    if (process.env[key] === undefined) process.env[key] = line.slice(separator + 1).replace(/^"|"$/g, '')
  }
}
const providerRunId = argument('--run')
const datasetId = argument('--dataset')
const verifiedSucceeded = process.argv.includes('--verified-succeeded')
const publicDataset = process.argv.includes('--public-dataset')
if (!providerRunId || !datasetId) { console.error('--run and --dataset are required'); process.exit(2) }

async function main(providerRunId: string, datasetId: string) {
// Enabled/approved only inside this process: the deployment keeps collection disabled.
const config = getConfiguration({
  ...process.env,
  AD_INTELLIGENCE_ENABLED: 'true', AD_INTELLIGENCE_COLLECTION_APPROVED: 'true', AD_INTELLIGENCE_RECURRING_APPROVED: 'false',
  CRON_SECRET: process.env.CRON_SECRET ?? 'not-used-by-this-harness-'.padEnd(40, 'x'),
  APIFY_API_TOKEN: process.env.APIFY_API_TOKEN?.trim() || (publicDataset ? 'public-dataset-read' : ''),
})
if (!config.configured) { console.error('Configuration incomplete:', config.missing); process.exit(2) }
if (config.mode !== 'test') { console.error('Refusing: recurring mode is not part of a one-off import'); process.exit(2) }

const publicFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers)
  headers.delete('Authorization')
  return fetch(input, { ...init, headers })
}
const importOnlyProvider = {
  startRun: async () => { throw new Error('Import harness never launches a provider run.') },
  getRun,
  getDatasetPage: (id: string, offset: number, cfg: ProviderConfiguration, limit?: number) =>
    getDatasetPage(id, offset, publicDataset ? { ...cfg, fetchImpl: publicFetch } : cfg, limit),
}

const store = createCollectionStore()
const log = (step: string, detail: unknown) => console.log(JSON.stringify({ step, ...(typeof detail === 'object' && detail ? detail : { detail }) }))

// The store wrapper writes the operator-verified identity in place of a provider launch, and
// (when attested) the ready transition in place of a provider poll. Everything else is the
// module's normal tick: bounded dataset pages, atomic commits, dedup and history.
const operatorStore: CollectionStore = {
  claim: async (cfg, deadlineAt) => {
    const claimed = await store.claim(cfg, deadlineAt)
    if (!('run' in claimed)) return claimed
    const { run } = claimed
    log('claim', { runId: run.id, status: run.status, scope: claimed.scope.scope_id, reservedUsd: run.reserved_usd, providerRunId: run.provider_run_id, datasetId: run.dataset_id, offset: run.dataset_offset })
    if (run.status === 'reserved') {
      const owned = await store.transition(run.id, run.lease_key, 'submitted', { providerRunId, datasetId }, deadlineAt)
      log('submitted', { owned, providerRunId, datasetId })
      return { status: 'idle' as const, message: owned ? 'Verified provider identity saved.' : 'Lease lost while saving identity.' }
    }
    if (run.provider_run_id !== providerRunId || (run.dataset_id && run.dataset_id !== datasetId)) {
      await store.transition(run.id, run.lease_key, 'release', {}, deadlineAt)
      throw new Error(`Open run belongs to a different provider run (${run.provider_run_id}). Nothing imported.`)
    }
    if (run.status === 'polling' && verifiedSucceeded) {
      const owned = await store.transition(run.id, run.lease_key, 'ready', { datasetId }, deadlineAt)
      log('ready', { owned, attestation: 'operator verified the run finished SUCCEEDED in the Apify console' })
      return { status: 'idle' as const, message: owned ? 'Dataset marked ready by operator attestation.' : 'Lease lost while marking ready.' }
    }
    return claimed
  },
  transition: store.transition,
}

let idleSteps = 0
for (let step = 0; step < 40; step++) {
  const result = await runCollectionTick(config, operatorStore, importOnlyProvider)
  log('tick', result)
  if (result.status === 'idle') { if (++idleSteps > 3) break; continue }
  if (result.status === 'importing') continue
  break
}
}

main(providerRunId, datasetId).catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
