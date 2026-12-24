// minimatch() keeps the Minimatch objects that it used most recently

import { expand } from 'brace-expansion'
import { assert, cleanup, mockImport, test } from 'ubqtest'
import { filter, minimatch, Minimatch } from '../src/index.js'
import type { MinimatchOptions } from '../src/index.js'

test('the same pattern with other options', () => {
  assert.equal(minimatch('.x', '*'), false)
  assert.equal(minimatch('.x', '*', { dot: true }), true)
  assert.equal(minimatch('.x', '*'), false)
  assert.equal(minimatch('X', 'x', { nocase: true }), true)
  assert.equal(minimatch('X', 'x'), false)
})

test('a change to the options object after a match', () => {
  const options = { dot: false }
  assert.equal(minimatch('.x', '*', options), false)
  options.dot = true
  assert.equal(minimatch('.x', '*', options), true)
  options.dot = false
  assert.equal(minimatch('.x', '*', options), false)
})

// Minimatch calls expand() for a pattern with a brace set, so the
// number of expand() calls is the number of patterns compiled.
const countCompiles = async () => {
  const count = { n: 0 }
  const mm: typeof import('../src/index.js') = await mockImport(
    () => import('../src/index.js'),
    [
      [
        () => import('brace-expansion'),
        {
          expand: (...args: Parameters<typeof expand>) => {
            count.n++
            return expand(...args)
          },
        },
      ],
    ],
  )
  return { ...mm, count }
}

test('a pattern used again after the cache is full', async () => {
  const { minimatch, count } = await countCompiles()
  const keep = 'a/{keep,x}.js'
  assert.equal(minimatch('a/keep.js', keep), true)
  for (let i = 0; i < 300; i++) {
    assert.equal(minimatch(`b/x${i}.js`, `b/{x${i},y}.js`), true)
    if (i % 100 === 0) assert.equal(minimatch('a/keep.js', keep), true)
  }
  // the cache was full, so keep is now in the old one
  assert.equal(count.n, 301)
  assert.equal(minimatch('a/x.js', keep), true)
  assert.equal(minimatch('a/x.js', keep, {}), true)
  assert.equal(count.n, 301, 'not compiled again')
})

test('filter() uses the same cache as minimatch()', async () => {
  const { minimatch, filter, count } = await countCompiles()
  const pattern = 'a/{b,c}.js'
  assert.equal(minimatch('a/b.js', pattern), true)
  for (let i = 0; i < 10; i++) {
    assert.equal(filter(pattern)('a/c.js'), true)
  }
  assert.equal(count.n, 1)
})

test('each set of options has its own cache key', async () => {
  const { minimatch, count } = await countCompiles()
  const booleans = [
    'nobrace',
    'nocomment',
    'nonegate',
    'noglobstar',
    'noext',
    'nonull',
    'windowsPathsNoEscape',
    'allowWindowsEscape',
    'partial',
    'dot',
    'nocase',
    'nocaseMagicOnly',
    'magicalBraces',
    'matchBase',
    'flipNegate',
    'preserveMultipleSlashes',
    'windowsNoMagicRoot',
  ]
  const defaultPlatform =
    process.env.__MINIMATCH_TESTING_PLATFORM__ || process.platform
  // [options, true if it needs a new compile]
  const optionSets: [Record<string, unknown>, boolean][] = [
    // the same as the defaults, so the same key as no options
    [{ platform: '' }, false],
    [{ platform: defaultPlatform }, false],
    [{ optimizationLevel: 1 }, false],
    [{ braceExpandMax: 100_000 }, false],
    [{ maxGlobstarRecursion: 200 }, false],
    [{ windowsPathsNoEscape: false }, false],
    [{ allowWindowsEscape: true }, false],
    [
      {
        dot: undefined,
        platform: undefined,
        optimizationLevel: undefined,
        normalize: undefined,
      },
      false,
    ],
    // unknown keys are not part of the key
    [{ unknownOption: true }, false],
    [{ normalize: 'NFC' }, true],
    [{ optimizationLevel: 2 }, true],
    [{ optimizationLevel: 3 }, false],
    [{ optimizationLevel: 0 }, true],
    // these act as level 0
    [{ optimizationLevel: 0.5 }, false],
    [{ optimizationLevel: -1 }, false],
    [{ optimizationLevel: null }, false],
    [{ braceExpandMax: 5 }, true],
    [{ maxGlobstarRecursion: 5 }, true],
    [{ dot: true, nocase: true }, true],
    // the order of the keys does not matter
    [{ nocase: true, dot: true }, false],
    // inherited keys are read, the same as own keys
    [Object.create({ dot: true, nocase: true }), false],
    [{ unknownOption: 1, nocase: true, dot: true }, false],
    // these three all set windowsPathsNoEscape
    [{ windowsPathsNoEscape: true }, true],
    [{ allowWindowsEscape: false }, false],
    [{ windowsPathsNoEscape: false, allowWindowsEscape: false }, false],
  ]
  for (const k of booleans) {
    if (k === 'windowsPathsNoEscape' || k === 'allowWindowsEscape') {
      continue
    }
    // brace sets are expanded unless nobrace is set
    optionSets.push(
      [{ [k]: true }, k !== 'nobrace'],
      [{ [k]: false }, true],
    )
  }
  // options are read as truthy or falsy
  optionSets.push([{ dot: 1 }, false], [{ dot: 0 }, false])
  const pattern = 'a/{b,c}'
  minimatch('a/b', pattern)
  minimatch('a/b', pattern, {})
  assert.equal(count.n, 1, 'no options and {} share a key')
  let expect = 1
  for (const [o, compiles] of optionSets) {
    minimatch('a/b', pattern, o)
    if (compiles) expect++
    assert.equal(count.n, expect, JSON.stringify(o))
  }
  // with nobrace, the brace set is literal
  assert.equal(minimatch('a/{b,c}', pattern, { nobrace: true }), true)
  assert.equal(minimatch('a/b', pattern, { nobrace: true }), false)
  // each one again, from the cache
  for (const [o] of optionSets) minimatch('a/b', pattern, { ...o })
  assert.equal(count.n, expect, 'not compiled again')
})

test('each platform has its own cache key', async () => {
  const env = process.env.__MINIMATCH_TESTING_PLATFORM__
  cleanup(() => {
    if (env === undefined)
      delete process.env.__MINIMATCH_TESTING_PLATFORM__
    else process.env.__MINIMATCH_TESTING_PLATFORM__ = env
  })
  const platforms = ['darwin', 'linux', 'win32'] as const
  for (const defaultPlatform of platforms) {
    process.env.__MINIMATCH_TESTING_PLATFORM__ = defaultPlatform
    const { minimatch, count } = await countCompiles()
    const pattern = 'a/{b,c}'
    minimatch('a/b', pattern)
    minimatch('a/b', pattern, { platform: defaultPlatform })
    assert.equal(count.n, 1, `${defaultPlatform}: the default platform`)
    for (const platform of [...platforms, 'aix'] as const) {
      if (platform === defaultPlatform) continue
      const before = count.n
      minimatch('a/b', pattern, { platform })
      minimatch('a/b', pattern, { platform })
      assert.equal(count.n, before + 1, `${defaultPlatform}: ${platform}`)
    }
  }
})

test('inherited options are used, the same as Minimatch', () => {
  // a pattern that no other test puts in the cache
  const pattern = '?inherited'
  assert.equal(
    minimatch('.inherited', pattern, Object.create({ dot: true })),
    true,
  )
  assert.equal(minimatch('.inherited', pattern, {}), false)
  assert.equal(
    minimatch('.inherited', pattern, Object.create({ dot: false })),
    false,
  )
  assert.equal(minimatch('.inherited', pattern, { dot: true }), true)
})

// GHSA-3924-r96c-gp9w: a `__proto__` key has no weight in the cache
// key, so it must not set options on the cached object.
test('an own __proto__ key in the options sets no options', () => {
  const pattern = 'own-proto-key'
  const file = pattern.toUpperCase()
  const options = JSON.parse('{"__proto__":{"nocase":true}}')
  assert.equal(new Minimatch(pattern, options).match(file), false)
  assert.equal(minimatch(file, pattern, options), false)
  assert.equal(minimatch(file, pattern), false)
  assert.equal(minimatch(file, pattern, {}), false)
})

// GHSA-2mvf-44v5-7m6v: the JSON key must show inherited options, the
// same as the number key. defaults() gives the options a prototype
// when an own `__proto__` key is in them.
test('inherited options have weight in a JSON options key', () => {
  const jsonKeyed: MinimatchOptions[] = [
    { braceExpandMax: 5 },
    { maxGlobstarRecursion: 7 },
    { normalize: 'NFC' },
    { platform: 'aix' },
  ]
  for (const own of jsonKeyed) {
    const name = Object.keys(own)[0]
    const evil = `{"__proto__":{"nocase":true},${JSON.stringify(own).slice(1)}`
    const cases: [string, (file: string, pattern: string) => boolean][] = [
      [
        'inherited',
        (f, p) =>
          minimatch(
            f,
            p,
            Object.assign(Object.create({ nocase: true }), own),
          ),
      ],
      [
        'defaults(def)',
        (f, p) => minimatch.defaults(JSON.parse(evil))(f, p),
      ],
      [
        'defaults()(options)',
        (f, p) =>
          minimatch.defaults({ dot: false })(f, p, JSON.parse(evil)),
      ],
    ]
    for (const [msg, poison] of cases) {
      const pattern = `json-key-${name}-${msg}`
      const file = pattern.toUpperCase()
      assert.equal(poison(file, pattern), true, `${name} ${msg}`)
      assert.equal(
        minimatch(file, pattern, { ...own }),
        false,
        `${name} ${msg}, own options only`,
      )
      assert.equal(
        minimatch(file, pattern, { dot: false, ...own }),
        false,
        `${name} ${msg}, with the defaults`,
      )
    }
    // an own `__proto__` key in a direct call sets no options
    const pattern = `json-key-${name}-direct`
    const file = pattern.toUpperCase()
    assert.equal(minimatch(file, pattern, JSON.parse(evil)), false)
    assert.equal(minimatch(file, pattern, { ...own }), false)
  }
})

// GHSA-49wm-jrhm-7jr8: JSON.stringify() writes NaN and Infinity as
// null, so these values had the same key in a JSON options key.
test('a limit option that is not a finite number is the default', () => {
  const depth = 202
  const deepPattern = '**/a' + '/**/a'.repeat(depth - 1) + '/b'
  const deep = 'a/'.repeat(depth) + 'b'
  const many = '{a,b,c}-limit'
  // an option that gives a JSON key
  const json: MinimatchOptions = { normalize: 'NFC' }
  const invalid = [
    JSON.parse('1e999'),
    JSON.parse('-1e999'),
    NaN,
    null,
    '5',
  ] as number[]
  for (const base of [{}, json]) {
    for (const v of invalid) {
      const msg = `${String(v)} ${JSON.stringify(base)}`
      const g = { ...base, maxGlobstarRecursion: v }
      assert.equal(new Minimatch(deepPattern, g).match(deep), false, msg)
      assert.equal(minimatch(deep, deepPattern, g), false, msg)
      const b = { ...base, braceExpandMax: v }
      assert.equal(new Minimatch(many, b).match('c-limit'), true, msg)
      assert.equal(minimatch('c-limit', many, b), true, msg)
      assert.deepEqual(minimatch.braceExpand(many, b), [
        'a-limit',
        'b-limit',
        'c-limit',
      ])
    }
    // finite limits still apply, and have their own keys
    assert.equal(
      minimatch(deep, deepPattern, { ...base, maxGlobstarRecursion: 300 }),
      true,
    )
    assert.equal(
      minimatch('c-limit', many, { ...base, braceExpandMax: 2 }),
      false,
    )
    assert.equal(minimatch(deep, deepPattern, base), false)
    assert.equal(minimatch('c-limit', many, base), true)
  }
})

test('a JSON options key shows values that JSON writes as null', () => {
  const pattern = 'json-key-not-finite'
  const file = pattern.toUpperCase()
  const json: MinimatchOptions = { normalize: 'NFC' }
  const opt = (nocase: unknown) =>
    ({ ...json, nocase }) as MinimatchOptions
  for (const truthy of [Infinity, -Infinity, 'nNaN', 'sx']) {
    assert.equal(minimatch(file, pattern, opt(truthy)), true)
    for (const falsy of [null, NaN]) {
      assert.equal(minimatch(file, pattern, opt(falsy)), false)
    }
  }
})

test('options on Object.prototype are used, the same as Minimatch', () => {
  const proto = Object.prototype as { nocase?: boolean }
  cleanup(() => {
    delete proto.nocase
  })
  const nullProto = () => Object.create(null) as MinimatchOptions
  const before = 'object-prototype-before'
  const during = 'object-prototype-during'
  const check = (pattern: string, nocase: boolean, msg: string) => {
    const file = pattern.toUpperCase()
    assert.equal(new Minimatch(pattern).match(file), nocase, msg)
    assert.equal(minimatch(file, pattern), nocase, `${msg}, no options`)
    assert.equal(minimatch(file, pattern, {}), nocase, `${msg}, {}`)
    assert.equal(
      minimatch(file, pattern, nullProto()),
      false,
      `${msg}, no prototype`,
    )
  }
  check(before, false, 'before')
  proto.nocase = true
  check(before, true, 'during, pattern used before')
  check(during, true, 'during, new pattern')
  assert.equal(
    minimatch(during.toUpperCase(), during, { nocase: false }),
    false,
  )
  delete proto.nocase
  check(before, false, 'after, pattern used before')
  check(during, false, 'after, pattern used during')
})

test('the cached object keeps a copy of the options', () => {
  // match() reads flipNegate from the options of the object
  const pattern = '!copied'
  const options = { flipNegate: false }
  assert.equal(minimatch('x', pattern, options), true)
  options.flipNegate = true
  assert.equal(minimatch('x', pattern, { flipNegate: false }), true)
})

test('optimizationLevel below 1 is level 0', () => {
  assert.equal(minimatch('b', 'a/../b', { optimizationLevel: 1 }), true)
  assert.equal(minimatch('b', 'a/../b', { optimizationLevel: 0.5 }), false)
  assert.equal(minimatch('b', 'a/../b', { optimizationLevel: 0 }), false)
  // the same as Minimatch, which only defaults undefined to 1
  assert.equal(
    minimatch('b', 'a/../b', { optimizationLevel: null as any }),
    false,
  )
})

test('windowsPathsNoEscape and allowWindowsEscape', () => {
  const both = { windowsPathsNoEscape: false, allowWindowsEscape: false }
  assert.equal(
    minimatch('a/b', 'a\\b', { windowsPathsNoEscape: false }),
    false,
  )
  assert.equal(minimatch('a/b', 'a\\b', both), true)
  assert.equal(
    minimatch('a/b', 'a\\b', { allowWindowsEscape: true }),
    false,
  )
  // only false turns it on, not other falsy values
  assert.equal(
    minimatch('a/b', 'a\\b', { allowWindowsEscape: 0 as any }),
    false,
  )
})

test('filter() uses the options at its first test', () => {
  const options = { dot: false }
  const f = filter('*', options)
  assert.equal(f('.x'), false)
  options.dot = true
  assert.equal(f('.x'), false)
  assert.equal(filter('*', options)('.x'), true)
})

test('more patterns than the cache holds', () => {
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < 600; i++) {
      assert.equal(minimatch(`a/x${i}.js`, `a/x${i}.*`), true)
      assert.equal(minimatch(`a/x${i}.js`, `a/x${i + 1}.*`), false)
    }
  }
})

// GHSA-hqmv-qgp3-jx75: the cache must not keep large compiled patterns,
// or a few unique patterns with large brace expansions use up the heap.
test('a pattern with a large brace expansion is not kept', async () => {
  const { minimatch, count } = await countCompiles()
  // 10,000 expanded rows
  const pattern = '{a,b,c,d,e,f,g,h,i,j}'.repeat(4) + '/large'
  assert.equal(minimatch('abcd/large', pattern), true)
  assert.equal(minimatch('no-match', pattern), false)
  assert.equal(count.n, 2, 'compiled each time, not kept in the cache')
  // a small pattern is still kept
  assert.equal(minimatch('a/b', 'a/{b,c}'), true)
  assert.equal(minimatch('a/c', 'a/{b,c}'), true)
  assert.equal(count.n, 3)
})

test('a long pattern is not kept', async () => {
  const { minimatch, count } = await countCompiles()
  // at most 256 extglobs in each path portion
  const pattern = Array(4).fill('*(a|b)'.repeat(250)).join('/') + '{x,y}'
  assert.equal(minimatch('a/a/a/ax', pattern), true)
  assert.equal(minimatch('a/a/a/ax', pattern), true)
  assert.equal(count.n, 2, 'compiled each time, not kept in the cache')
})

// GHSA-cv2f-r2qm-rr6c: the cache key is the pattern as given, so the
// leading ! characters use memory, though the object does not keep them.
test('a pattern with many leading ! is not kept', async () => {
  const { minimatch, filter, count } = await countCompiles()
  const pattern = '!'.repeat(60000) + '{x,y}'
  assert.equal(minimatch('x', pattern), true)
  assert.equal(minimatch('z', pattern), false)
  assert.equal(filter(pattern)('y'), true)
  assert.equal(count.n, 3, 'compiled each time, not kept in the cache')
  // a short negated pattern is still kept
  assert.equal(minimatch('x', '!{x,y}'), false)
  assert.equal(minimatch('z', '!{x,y}'), true)
  assert.equal(count.n, 4)
})

test('the cache is bounded by the total size of the patterns', async () => {
  const { minimatch, count } = await countCompiles()
  // each of these is small enough to be kept, but far fewer than
  // 256 of them must not all be kept at once
  const mk = (i: number) =>
    `${i}/{${Array.from({ length: 100 }, (_, j) => `x${j}-long-name`).join(',')}}`
  const first = mk(0)
  assert.equal(minimatch('0/x1-long-name', first), true)
  assert.equal(minimatch('0/x1-long-name', first), true)
  assert.equal(count.n, 1, 'kept')
  for (let i = 1; i < 100; i++) minimatch(`${i}/x1-long-name`, mk(i))
  assert.equal(count.n, 100)
  assert.equal(minimatch('0/x1-long-name', first), true)
  assert.equal(count.n, 101, 'dropped from the cache before 256 patterns')
})
