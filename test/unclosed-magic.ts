import { assert, test } from 'ubqtest'
import { Minimatch } from '../src/index.js'

// CI timing is not reliable, so these tests count the calls of the
// String methods that read the pattern. A scan for each `[` makes a
// number of calls that is quadratic in the pattern length.
const methods = ['charAt', 'codePointAt', 'startsWith'] as const
const compile = (p: string): [mm: Minimatch, calls: number] => {
  const proto = String.prototype as unknown as Record<
    string,
    (...a: unknown[]) => unknown
  >
  const orig = methods.map(k => proto[k]!)
  let calls = 0
  methods.forEach((k, i) => {
    proto[k] = function (this: string, ...a) {
      calls++
      return orig[i]!.apply(this, a)
    }
  })
  try {
    return [new Minimatch(p), calls]
  } finally {
    methods.forEach((k, i) => (proto[k] = orig[i]!))
  }
}

// GHSA-j45f-28x4-x885: each `[` that is not closed made a scan to
// the end of the pattern, so a run of them was quadratic.
test('a run of unclosed [ is not quadratic in the pattern length', () => {
  for (const p of ['['.repeat(4000), '[a'.repeat(2000)]) {
    const [mm, calls] = compile(p)
    assert(calls < 100 * p.length, `${calls} calls`)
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
  for (const p of ['*' + '['.repeat(4000), '?' + '[a'.repeat(2000)]) {
    const [mm, calls] = compile(p)
    assert(calls < 100 * p.length, `${calls} calls`)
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
// went to the end of the pattern. That cost is too small to measure
// with a timer, so count the searches.
test('a run of unclosed extglobs is not quadratic', () => {
  const { includes } = String.prototype
  for (const type of '+@!') {
    // start with x so that a leading ! is not a negation
    const p = 'x' + `${type}(`.repeat(32000)
    let searches = 0
    String.prototype.includes = function (s: string, i?: number) {
      if (s === ')') searches++
      return includes.call(this, s, i)
    }
    let mm: Minimatch
    try {
      mm = new Minimatch(p)
    } finally {
      String.prototype.includes = includes
    }
    assert(searches < 10, `${type}( made ${searches} searches for )`)
    assert.deepEqual(mm.set, [[p]])
    assert(mm.match(p))
  }
})

test('an extglob near an unclosed extglob is still an extglob', () => {
  assert(new Minimatch('+(a)+(').match('aa+('))
  assert(new Minimatch('+(+(a)').match('+(aa'))
  assert(!new Minimatch('+(+(a)').match('+(+(a)'))
  // an unclosed extglob in one portion does not affect the next
  assert(new Minimatch('+(/+(a)').match('+(/aa'))
})
