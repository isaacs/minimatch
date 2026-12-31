import { assert, test } from 'ubqtest'
import { minimatch } from '../src/index.js'

// CI timing is not reliable, so there is no timer here. The strings
// are long, so a matcher that goes back over the string for each
// nested extglob does not finish in the time limit of the test.
const n = 10_000
const cases: [pattern: string, expect: boolean][] = [
  ['*(+(*(a|b)|c)|d)', false],
  ['!(a|?(b|c)|d)', true],
  ['@(a|?(b|c)|d)', false],
  ['+(a|?(b|c)|d)', false],
  ['+(a|*(b|c)|d)', false],
  ['*(*(*(*(*(*(a|f)|g)|h)|i)|j)|k)', false],
  ['*(+(*(+(*(+(a|m)|n)|o)|p)|q)|r)', false],
  ['*(*(+(+(?(@(a|t)|u)|v)|w)|x)|y)', false],
  ['*(*(*(a|a)))', false],
  ['*(*(*(a|c)))', false],
  ['*(*(*(a|e)))', false],
  ['*(*(a|g))', false],
  ['*(a|i)', false],
  ['a+(a|*(b|c)|d)', false],
  ['+(a|*(b|c)|d)a', false],
  ['a@(a|?(b|c)|d)', false],
  ['@(a|?(b|c)|d)a', false],
  ['a+(a|?(b|c)|d)', false],
  ['+(a|?(b|c)|d)a', false],
  ['a+(a|*(b|c)|d)', false],
  ['+(a|*(b|c)|d)a', false],
]

test('nested extglobs match in linear time', () => {
  for (const [pat, expect] of cases) {
    assert.equal(minimatch('a'.repeat(n) + 'z', pat), expect, pat)
  }
})
