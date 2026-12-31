import { assert, test } from 'ubqtest'
import { minimatch, Minimatch } from '../src/index.js'

// CI timing is not reliable, so the tests of compile cost count work.

// the number of array items that are joined while fn runs
const joined = (fn: () => void): number => {
  const { join } = Array.prototype
  let items = 0
  Array.prototype.join = function (this: unknown[], sep?: string) {
    items += this.length
    return join.call(this, sep)
  }
  try {
    fn()
  } finally {
    Array.prototype.join = join
  }
  return items
}

// the number of Map get and set calls while fn runs
const mapCalls = (fn: () => void): number => {
  const { get, set } = Map.prototype
  let calls = 0
  Map.prototype.get = function (this: Map<unknown, unknown>, k: unknown) {
    calls++
    return get.call(this, k)
  }
  Map.prototype.set = function (
    this: Map<unknown, unknown>,
    k: unknown,
    v: unknown,
  ) {
    calls++
    return set.call(this, k, v)
  }
  try {
    fn()
  } finally {
    Map.prototype.get = get
    Map.prototype.set = set
  }
  return calls
}

// rows from brace expansion that only differ in one Matcher portion
// become one row, with the portions in @(...)
const cases: [p: string, globParts: string[][]][] = [
  ['**/*.{js,ts}', [['**', '@(*.js|*.ts)']]],
  // A closed class can still match a literal [ in a merged row.
  ['{[[]*,*]}', [['@([[]*|*])']]],
  ['{a,b}*/{c,d}*', [['@(a*|b*)', '@(c*|d*)']]],
  [
    'x/{*.a,*.b}/{*.c,d}',
    [
      ['x', '@(*.a|*.b)', '*.c'],
      ['x', '@(*.a|*.b)', 'd'],
    ],
  ],
  // strings stay strings, so they have no magic
  [
    '{a,b}/x',
    [
      ['a', 'x'],
      ['b', 'x'],
    ],
  ],
  // portions that would change meaning in @(...)
  ['{x|,y}*', [['x|*'], ['y*']]],
  ['{@(a,b*}', [['@(a'], ['b*']]],
  ['{*(a)b),c*}', [['*(a)b)'], ['c*']]],
  ['{?(),*a}', [['?()'], ['*a']]],
  ['{[[:alpha:]],*a}', [['[[:alpha:]]'], ['*a']]],
  ['{a,b}*\\', [['a*\\'], ['b*\\']]],
]

test('globParts of brace sets', () => {
  for (const [p, globParts] of cases) {
    assert.deepEqual(new Minimatch(p).globParts, globParts, p)
  }
})

test('set and globParts stay in step', () => {
  const m = new Minimatch('{a,b}*/{c,d}*')
  assert.equal(m.set.length, m.globParts.length)
  assert.match(m.set, [[{ pattern: '@(a*|b*)' }, { pattern: '@(c*|d*)' }]])
})

test('not with noext, where @(...) is literal', () => {
  assert.deepEqual(
    new Minimatch('**/*.{js,ts}', { noext: true }).globParts,
    [
      ['**', '*.js'],
      ['**', '*.ts'],
    ],
  )
})

test('merged rows match the same paths', () => {
  for (const f of ['x.js', 'a/x.ts', 'a/x.md', '.x.js', 'a/.x.ts']) {
    assert.equal(
      minimatch(f, '**/*.{js,ts}'),
      /^(.*\/)?[^.][^/]*\.[jt]s$/.test(f),
      f,
    )
  }
  assert.equal(minimatch('.x.js', '**/*.{js,ts}', { dot: true }), true)
})

test('a bracket in one brace alternative cannot close a class in another', () => {
  const files = ['report[1].txt', 'summary [Q4].txt', 'reports.txt']
  assert.deepEqual(minimatch.match(files, '{report[*,summary*]}.txt'), [
    'report[1].txt',
    'summary [Q4].txt',
  ])
})

test('rows of different lengths are not merged', () => {
  assert.deepEqual(new Minimatch('{a*,b*/c}').globParts, [
    ['a*'],
    ['b*', 'c'],
  ])
  assert.deepEqual(new Minimatch('{a*/x,b*/x/y,c*/x}').globParts, [
    ['@(a*|c*)', 'x'],
    ['b*', 'x', 'y'],
  ])
  assert.deepEqual(new Minimatch('x/{a,b}*/y/{c,d}*/z').globParts, [
    ['x', '@(a*|b*)', 'y', '@(c*|d*)', 'z'],
  ])
})

// GHSA-cf2h-pxjq-68xw: building a key by joining the whole row at
// every portion made compiling long patterns quadratic
test('merging is not quadratic in the pattern length', () => {
  const stars = Array(2000).fill('*').join('/')
  const words = Array.from({ length: 16 }, (_, i) => `w${i}`).join(',')
  for (const p of [
    stars,
    `{${words}}*/${stars.slice(0, 1000)}`,
    `{${words}}/${stars.slice(0, 1000)}`,
  ]) {
    let mm!: Minimatch
    const items = joined(() => (mm = new Minimatch(p)))
    assert(items < 100, `joined ${items} items`)
    assert.equal(mm.set.length, mm.globParts.length)
  }
})

test('rows are not merged if the merged portion would be too long', () => {
  const mm = new Minimatch('{1..9}{1..9}{1..9}{1..9}{1..9}*')
  assert.equal(mm.set.length, mm.globParts.length)
  assert(mm.match('12345'))
  assert(mm.match('98765x'))
  assert(!mm.match('1234'))
})

test('a merged row can merge again at a later portion', () => {
  assert.deepEqual(new Minimatch('{a*/c*,b*/c*,@(a*|b*)/d*}').globParts, [
    ['@(a*|b*)', '@(c*|d*)'],
  ])
  assert.deepEqual(new Minimatch('{a,b}*/x/{c,d}*/{e,f}*').globParts, [
    ['@(a*|b*)', 'x', '@(c*|d*)', '@(e*|f*)'],
  ])
})

// GHSA-p9q2-3w37-w9wr: the keys of all the rows were made again
// after each portion that had a merge
test('merging at many portions does not key all the rows each time', () => {
  const alts: string[] = []
  for (let j = 0; j < 100; j++) {
    for (const c of 'ab') {
      const parts = Array<string>(100).fill('0')
      parts[j] = `${c}*`
      alts.push(parts.join('/'))
    }
  }
  const p = `{${alts.join(',')}}${'/{0,1}'.repeat(5)}`
  assert.equal(new Minimatch(p, { noext: true }).set.length, 6400)
  let mm!: Minimatch
  const calls = mapCalls(() => (mm = new Minimatch(p)))
  assert.equal(mm.set.length, 3200)
  // 6400 rows of 105 portions
  const portions = 6400 * 105
  assert(calls < 20 * portions, `${calls} Map calls`)
})

// each pass over the rows lets one more pair merge in the next pass
test('merging stops when it takes too many passes', () => {
  const chain = (n: number) => {
    let x = 'x0*'
    let y = '@(y0*|y1*)'
    const alts = ['x0*/y0*', 'x0*/y1*']
    for (let i = 1; i <= n; i++) {
      alts.push(`x${i}*/${y}`)
      x = `@(${x}|x${i}*)`
      alts.push(`${x}/y${i + 1}*`)
      y = `@(${y}|y${i + 1}*)`
    }
    return `{${alts.join(',')}}`
  }
  assert.equal(new Minimatch(chain(2)).set.length, 1)
  const mm = new Minimatch(chain(40))
  assert(mm.set.length > 1)
  assert.equal(mm.set.length, mm.globParts.length)
  assert(mm.match('x0a/y1b'))
  assert(mm.match('x40a/y3b'))
  assert(mm.match('x7a/y41b'))
  assert(mm.match('x40a/y41b'))
  assert(!mm.match('x40a/z'))
  assert(!mm.match('z/y0b'))
})

// a row that is merged after others were dropped in the same pass must
// get its own prefix ids, or rows that differ twice are merged
test('merged rows match the same as the brace alternatives', () => {
  const cases: [f: string, p: string, expect: boolean][] = [
    ['b/b/a/b', '{*,*/*}/{*/d*,a*/d*,*}/{**/*.md,*/*}/*', false],
    [
      'b/b/b/b.md',
      '{.*,b,*a/*.md}/{*c,b*,!(a),*/b*}/{*.md,**}/!(a)/b*',
      true,
    ],
  ]
  for (const [f, p, expect] of cases) {
    const alternatives = minimatch.braceExpand(p)
    assert.equal(
      alternatives.some(a => minimatch(f, a)),
      expect,
      p,
    )
    assert.equal(minimatch(f, p), expect, p)
  }
})
