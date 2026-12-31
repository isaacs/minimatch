import { assert, test } from 'ubqtest'
import { Minimatch } from '../src/index.js'

// GHSA-j45f-28x4-x885: each `[` that is not closed made a scan to
// the end of the pattern, so a run of them was quadratic.
test('a run of unclosed [ is not quadratic in the pattern length', () => {
  for (const p of ['['.repeat(64000), '[a'.repeat(32000)]) {
    const start = performance.now()
    const mm = new Minimatch(p)
    const elapsed = performance.now() - start
    assert(elapsed < 500, `compiled in ${Math.round(elapsed)}ms`)
    assert.deepEqual(mm.set, [[p]])
    assert(mm.match(p))
    assert(!mm.match(p.slice(1)))
  }
})

test('a class near an unclosed [ is still a class', () => {
  assert(new Minimatch('[a][').match('a['))
  assert(new Minimatch('[[a]').match('['))
  assert(new Minimatch('[[a]').match('a'))
  assert(!new Minimatch('[[a]').match('[a'))
  // an unclosed [ in one portion does not affect the next portion
  assert(new Minimatch('[\\]/[ab]').match('[]/b'))
  assert(!new Minimatch('[\\]/[ab]').match('[]/[ab]'))
})

// GHSA-58cg-cf7x-xrp8: a magic char sends the portion to the Matcher,
// which made the same scan for each `[` that is not closed.
test('magic and a run of unclosed [ is not quadratic', () => {
  for (const p of ['*' + '['.repeat(64000), '?' + '[a'.repeat(32000)]) {
    const start = performance.now()
    const mm = new Minimatch(p)
    const elapsed = performance.now() - start
    assert(elapsed < 500, `compiled in ${Math.round(elapsed)}ms`)
    assert(mm.match('x' + p.slice(1)))
    assert(!mm.match(p.slice(2)))
  }
})

test('a posix class name after magic and an unclosed [ is a class', () => {
  assert(new Minimatch('*[[:alpha:]').match('[a'))
  assert(!new Minimatch('*[[:alpha:]').match('[b'))
  assert(!new Minimatch('*[[:alpha:]').match('[[:alpha:]'))
})

// The search for the `)` of each extglob that is not closed also
// went to the end of the pattern.
test('a run of unclosed extglobs is not quadratic', () => {
  const time = (p: string) => {
    const start = performance.now()
    const mm = new Minimatch(p)
    const elapsed = performance.now() - start
    assert.deepEqual(mm.set, [[p]])
    assert(mm.match(p))
    return elapsed
  }
  for (const type of '+@!') {
    const control = time('a'.repeat(64000))
    // start with x so that a leading ! is not a negation
    const elapsed = time('x' + `${type}(`.repeat(32000))
    assert(
      elapsed < 10 * control + 5,
      `${type}( in ${elapsed.toFixed(1)}ms, control ${control.toFixed(1)}ms`,
    )
  }
})

test('an extglob near an unclosed extglob is still an extglob', () => {
  assert(new Minimatch('+(a)+(').match('aa+('))
  assert(new Minimatch('+(+(a)').match('+(aa'))
  assert(!new Minimatch('+(+(a)').match('+(+(a)'))
  // an unclosed extglob in one portion does not affect the next
  assert(new Minimatch('+(/+(a)').match('+(/aa'))
})
