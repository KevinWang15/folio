import assert from 'node:assert/strict'
import test from 'node:test'
import type { GroupView } from '../shared/access.ts'
import { groupDirectory } from '../frontend/pages/admin/groupDirectory.ts'

const team: GroupView = {
  id: 'team', name: 'Studio', description: '', canManage: false,
  memberCount: 3, managerIds: ['2'], members: [
    { id: '1', name: 'Ada', username: 'ada', isManager: false },
    { id: '2', name: 'Lin', username: 'lchen', isManager: true },
    { id: '3', name: 'Sofía', username: 'sreyes', isManager: false },
  ],
}
const empty: GroupView = { ...team, id: 'empty', name: 'Ops', memberCount: 0, managerIds: [], members: [] }
const groups = [team, empty]

test('group search retains complete rosters, empty groups and server order within each role', () => {
  assert.equal(groupDirectory(groups, '').length, 2)
  const [match] = groupDirectory(groups, ' stuDIO ')
  assert.equal(match.group, team)
  assert.deepEqual(match.members.map(m => m.name), ['Lin', 'Ada', 'Sofía'])
  assert.equal(team.members?.[0].name, 'Ada')
  assert.deepEqual(groupDirectory(groups, 'ops'), [{ group: empty, members: [] }])
})

test('member search matches names and handles without changing group totals or capabilities', () => {
  for (const query of ['Sofía', '@SREYES', 'reyes']) {
    const results = groupDirectory(groups, query)
    assert.equal(results.length, 1)
    assert.deepEqual(results[0].members.map(m => m.id), ['3'])
    assert.equal(results[0].group.memberCount, 3)
    assert.equal(results[0].group.canManage, false)
  }
  assert.deepEqual(groupDirectory(groups, 'nobody'), [])
})
