// What one update run does, and how often it rebuilds the rows: each rebuild reads the whole
// library, some MB, which a hosted database counts (src/worker/run-tasks.js)
import { describe, it, expect, beforeEach, vi } from 'vitest'

const did = vi.hoisted(() => [])
const answers = vi.hoisted(() => ({}))
vi.mock('../src/worker/tasks.js', async (original) => {
  const does = (name, answer) => vi.fn(async (...given) => {
    did.push([name, ...given.filter((each) => typeof each === 'string')].join(' '))
    if (given.at(-1)?.regenerate !== false && name !== 'rows' && name !== 'remakes') did.push('rows')
    return answers[name]?.shift() ?? answer
  })
  return {
    ...await original(),
    SYNC_TASKS: { latest: {}, popular: {} },
    runSync: does('sync', 'completed'),
    runArchive: does('archive', 'done'),
    runDubDetection: does('dubs', 'completed'),
    runRemakeLinks: does('remakes', 'completed'),
    refreshCatalogs: does('rows', []),
  }
})
vi.mock('../src/tmdb/service.js', () => ({ default: { initialize: vi.fn(async () => {
  if (answers.start?.shift() === 'fails') throw new Error('no start')
}) } }))
const { isTask, runTasks } = await import('../src/worker/run-tasks.js')

const SYNC = ['sync latest', 'sync popular']
beforeEach(() => {
  did.length = 0
  for (const name of Object.keys(answers)) delete answers[name]
})

describe('an update run', () => {
  it('with the archive after the sync rebuilds the rows once, after both', async () => {
    answers.archive = ['more', 'done']
    expect(await runTasks(['sync', 'archive'])).toBe('completed')
    expect(did).toEqual([...SYNC, 'archive', 'archive', 'rows'])
  })

  it('of one task rebuilds them after it', async () => {
    for (const [task, steps] of Object.entries({ sync: SYNC, archive: ['archive'], dubs: ['dubs'], latest: ['sync latest'] })) {
      did.length = 0
      expect(await runTasks([task]), task).toBe('completed')
      expect(did, task).toEqual([...steps, 'rows'])
    }
    did.length = 0
    expect(await runTasks(['catalogs'])).toBe('completed')
    expect(did).toEqual(['rows'])
  })

  it('of everything rebuilds them after the titles and after the dubs', async () => {
    const all = [...SYNC, 'archive', 'rows', 'dubs', 'rows', 'remakes']
    expect(await runTasks(['all'])).toBe('completed')
    expect(did).toEqual(all)
    did.length = 0
    await runTasks(['sync', 'archive', 'dubs', 'remakes'])
    expect(did).toEqual(all)
  })

  it('goes on when a task fails, rebuilds the rows all the same and says so', async () => {
    answers.sync = ['failed']
    expect(await runTasks(['sync', 'archive'])).toBe('failed')
    expect(did).toEqual([...SYNC, 'archive', 'rows'])

    did.length = 0
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    answers.start = ['fails']
    expect(await runTasks(['sync', 'archive', 'remakes'])).toBe('failed')
    expect(did).toEqual(['archive', 'rows', 'remakes'])
    answers.archive = ['retry']
    expect(await runTasks(['archive'])).toBe('failed')
    answers.rows = [['ta_latest']]
    expect(await runTasks(['sync'])).toBe('failed')
    answers.dubs = ['partial']
    expect(await runTasks(['dubs', 'remakes'])).toBe('partial')
    expect(error.mock.calls.map(([text]) => text)).toEqual([expect.stringMatching(/sync stopped/), expect.stringMatching(/Rows not rebuilt: ta_latest/)])
  })

  it('knows its tasks', () => {
    expect(['sync', 'latest', 'all', 'catalogs', 'dubs', 'archive', 'remakes'].every(isTask)).toBe(true)
    expect(isTask('sync archive') || isTask(undefined) || isTask('toString')).toBe(false)
  })
})
