// A path portion that is only an empty extglob, such as `?()`, is
// literal, so `?` and `*` must not act as wildcards in it.
import { assert, test } from 'ubqtest'
import { minimatch } from '../dist/esm/index.js'

test('a portion that is only an empty extglob is literal', function () {
  for (const p of ['?()', '*()', '+()', '@()']) {
    assert(minimatch(p, p), p)
    assert(minimatch(`a/${p}`, `a/${p}`), `a/${p}`)
    assert(!minimatch('x()', p), p)
    assert(!minimatch('ab()', p), p)
    assert(!minimatch('a/x()', `a/${p}`), `a/${p}`)
  }
})
