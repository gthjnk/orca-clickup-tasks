import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { orcaHost } from './orca-adapters'

function workerApi(version: { major: number; minor: number }, call: OrcaWorkerApi['host']['call']): OrcaWorkerApi {
  return { api: version, host: { call, has: () => true } } as unknown as OrcaWorkerApi
}

test('orcaHost does not read the focused workspace through agents.list before host API 1.10', async () => {
  let calls = 0
  const oldHost = orcaHost(
    workerApi({ major: 1, minor: 9 }, async () => {
      calls++
      throw new Error('must not be called')
    })
  )
  assert.equal(await oldHost.listAgents('w1'), null)
  assert.equal(calls, 0)

  const currentHost = orcaHost(
    workerApi({ major: 1, minor: 10 }, async () => ({
      agents: [{ terminalId: 'term1', title: 'Devin', agent: 'devin', state: 'working', stateStartedAt: 10 }]
    }))
  )
  assert.equal((await currentHost.listAgents('w1'))?.[0]?.state, 'working')
})
