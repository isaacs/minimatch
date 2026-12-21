import { assert, test } from 'ubqtest'
import { minimatch } from '../src/index.js'

test('extglob ending with statechar', function () {
  assert(!minimatch('ax', 'a?(b*)'))
  assert(minimatch('ax', '?(a*|b)'))
})
