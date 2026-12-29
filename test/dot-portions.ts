// test in posix mode by default
process.env.__MINIMATCH_TESTING_PLATFORM__ = 'linux'

import { assert, test } from 'ubqtest'
import { Minimatch } from '../src/index.js'

// In Bash, `\.` is a quoted `.`, so `s/\./[a]` expands to `s/./a`, and
// `s/b/\.\./[a]` expands to `s/b/../a`. An escaped `.` or `..` portion
// must match the same paths as the plain one, at every level.
const pairs: [escaped: string, plain: string][] = [
  ['s/\\./a', 's/./a'],
  ['s/b/\\.\\./a', 's/b/../a'],
  ['s/b/.\\./a', 's/b/../a'],
  ['s/b/\\../a', 's/b/../a'],
  ['s/\\.', 's/.'],
  ['s/\\.\\.', 's/..'],
  ['\\./s', './s'],
  ['\\.\\./a', '../a'],
  ['s/**/\\.\\./b/a', 's/**/../b/a'],
  ['x/\\.\\./**/a', 'x/../**/a'],
  ['s/*/\\./a', 's/*/./a'],
]

const paths = [
  's/./a',
  's/a',
  's/b/../a',
  's/b/a',
  's/x/b/a',
  's/.',
  's/..',
  's',
  './s',
  '../a',
  'a',
  './a',
]

for (const optimizationLevel of [0, 1, 2]) {
  test(`escaped dots match as plain dots, level ${optimizationLevel}`, () => {
    for (const [escaped, plain] of pairs) {
      const e = new Minimatch(escaped, { optimizationLevel })
      const p = new Minimatch(plain, { optimizationLevel })
      assert.deepEqual(e.globParts, p.globParts, escaped)
      for (const f of paths) {
        assert.equal(e.match(f), p.match(f), `${escaped} ${f}`)
      }
    }
  })
}

test('a brace alternative and a bare portion match the same', () => {
  for (const optimizationLevel of [0, 1, 2]) {
    const bare = new Minimatch('s/\\./a', { optimizationLevel })
    const brace = new Minimatch('s/{\\.,\\.}/a', { optimizationLevel })
    for (const f of paths) {
      assert.equal(bare.match(f), brace.match(f), f)
    }
  }
})

test('an escaped dot in a longer name is left alone', () => {
  const m = new Minimatch('s/\\.\\.\\./\\.a', { optimizationLevel: 2 })
  assert.deepEqual(m.globParts, [['s', '\\.\\.\\.', '\\.a']])
  assert.equal(m.match('s/.../.a'), true)
})

test('a dot and then a literal backslash is not a dot portion', () => {
  const m = new Minimatch('s/\\.\\', {
    optimizationLevel: 2,
    platform: 'linux',
  })
  assert.deepEqual(m.globParts, [['s', '\\.\\']])
  assert.equal(m.match('s/.\\'), true)
  assert.equal(m.match('s/.'), false)
})

// What Bash 5.3 matches in a directory that has the entries `.h`,
// `h`, `...`, `.x`, `x.h` and `.h.`, with `extglob` set. The
// first list is with `dotglob` not set, the second with it set. A
// portion with magic never matches `.` or `..`.
const bash: [pattern: string, noDot: string, dot: string][] = [
  ['\\.', '.', '.'],
  ['\\.\\.', '..', '..'],
  ['[.]', '', ''],
  ['[.][.]', '', ''],
  ['.[.]', '', ''],
  ['[.].', '', ''],
  ['[!a]', 'h', 'h'],
  ['[!a][!a]', '', '.h .x'],
  ['?', 'h', 'h'],
  ['??', '', '.h .x'],
  ['.?', '.h .x', '.h .x'],
  ['?.', '', ''],
  ['*', 'h x.h', '... .h .h. .x h x.h'],
  ['.*', '... .h .h. .x', '... .h .h. .x'],
  ['*.', '', '... .h.'],
  ['..*', '...', '...'],
  ['@(.)', '', ''],
  ['@(..)', '', ''],
  ['@(.|..)', '', ''],
  ['@(.|x)', '', ''],
  ['?(.)', '', ''],
  ['+(.)', '...', '...'],
  ['*(.)', '...', '...'],
  ['.@(.)', '', ''],
  ['@(.).', '', ''],
  ['.?(.)', '', ''],
  ['.*(.)', '...', '...'],
  ['.+(.)', '...', '...'],
  ['!(x)', 'h x.h', '... .h .h. .x h x.h'],
  ['.!(x)', '... .h .h.', '... .h .h.'],
  ['!(x).', '', '... .h.'],
  ['@(?)', 'h', 'h'],
  ['@(??)', '', '.h .x'],
  ['@(*)', 'h x.h', '... .h .h. .x h x.h'],
  ['@(.*)', '... .h .h. .x', '... .h .h. .x'],
  ['@(.?)', '.h .x', '.h .x'],
  ['[.]h', '', '.h'],
  ['[.]*', '', '... .h .h. .x'],
  ['[!a]h', '', '.h'],
  ['@(.h)', '.h', '.h'],
  ['@(.h|x)', '.h', '.h'],
  ['?h', '', '.h'],
  ['*h', 'h x.h', '.h h x.h'],
  ['@(?h)', '', '.h'],
  ['@(*h)', 'h x.h', '.h h x.h'],
  ['@(*)h', 'h x.h', '.h h x.h'],
  ['+(.)h', '.h', '.h'],
  ['?(.)h', '.h h', '.h h'],
  ['*(.)h', '.h h', '.h h'],
  ['!(x)h', 'h x.h', '.h h x.h'],
  ['.[h]', '.h', '.h'],
  ['.@(h)', '.h', '.h'],
  ['@(.)h', '.h', '.h'],
  ['@([.]h)', '', '.h'],
  ['@([.])', '', ''],
  ['@(\\.)', '', ''],
  ['\\.h', '.h', '.h'],
  ['[.]..', '', '...'],
  ['.[.].', '...', '...'],
  ['*(.)..', '...', '...'],
]

const names = ['.', '..', '...', '.h', '.h.', '.x', 'h', 'x.h']

for (const optimizationLevel of [0, 1, 2]) {
  for (const dot of [false, true]) {
    test(`same as Bash, level ${optimizationLevel}, dot ${dot}`, () => {
      for (const [pattern, noDot, withDot] of bash) {
        // levels 1 and 2 resolve a `..` portion of the pattern
        if (optimizationLevel > 0 && pattern === '\\.\\.') continue
        const want = (dot ? withDot : noDot).split(' ')
        const m = new Minimatch('d/' + pattern, { dot, optimizationLevel })
        for (const name of names) {
          // level 2 resolves a `..` portion of the path
          if (optimizationLevel === 2 && name === '..') continue
          assert.equal(
            m.match('d/' + name),
            want.includes(name),
            `${pattern} ${name}`,
          )
        }
      }
    })
  }
}

test('a class dot that is not at the start stays a literal', () => {
  const m = new Minimatch('d/file[.]js')
  assert.deepEqual(m.set, [['d', 'file.js']])
  assert.equal(m.match('d/file.js'), true)
  // `.[.]x` has an explicit dot at the start, as in Bash
  assert.deepEqual(new Minimatch('.[.]x').set, [['..x']])
  // a portion with a class never matches `.` or `..`
  assert.equal(typeof new Minimatch('.[.]').set[0]![0], 'object')
  assert.equal(typeof new Minimatch('[.]x').set[0]![0], 'object')
})
