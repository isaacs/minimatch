// The minimatch() cache must not keep an unbounded amount of memory,
// even when each pattern compiles to a very large Minimatch object.

import { spawnSync } from 'node:child_process'
import { expand } from 'brace-expansion'
import { assert, mockImport, test } from 'ubqtest'

const index = new URL('../src/index.ts', import.meta.url).href

// The start of a script for a child process, which loads minimatch
// from the TypeScript source. The source imports its files with a
// `.js` name, so the hook gives the `.ts` file when node finds no
// `.js` file.
const load = `
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve: (spec, context, next) => {
        try {
          return next(spec, context)
        } catch (er) {
          if (!spec.endsWith('.js')) throw er
          return next(spec.slice(0, -3) + '.ts', context)
        }
      },
    })
    const { minimatch } = await import(${JSON.stringify(index)})`

test(
  'large compiled patterns are not all kept',
  { timeout: 30_000 },
  () => {
    // Each of these 84 byte patterns compiles to 8192 rows, which hold
    // several MB. If the cache kept all of them, a 64 MB heap would be
    // exhausted long before the loop ends.
    const script = `${load}
    for (let i = 0; i < 30; i++) {
      if (minimatch('a/b', '{a,b}/'.repeat(13) + '*' + i)) {
        throw new Error('should not match')
      }
    }
    console.log('ok')
  `
    const res = spawnSync(
      process.execPath,
      ['--max-old-space-size=64', '--input-type=module', '-e', script],
      { encoding: 'utf8' },
    )
    assert.equal(res.stdout.trim(), 'ok', 'process survives')
    assert.equal(res.status, 0, 'exit code 0')
  },
)

// GHSA-x3pc-7mcg-p4r2: with optimizationLevel 2, each '**/..' doubles
// the rows, but brace expansion makes only one pattern.
test(
  'large optimizationLevel 2 patterns are not all kept',
  { timeout: 30_000 },
  () => {
    // Each of these 124 byte patterns compiles to 4096 rows, which hold
    // about 12 MB.
    const script = `${load}
    const o = { optimizationLevel: 2 }
    for (let i = 0; i < 30; i++) {
      if (minimatch('q', 'a/**/../b/'.repeat(12) + 'x/y' + i, o)) {
        throw new Error('should not match')
      }
    }
    console.log('ok')
  `
    const res = spawnSync(
      process.execPath,
      ['--max-old-space-size=128', '--input-type=module', '-e', script],
      { encoding: 'utf8' },
    )
    assert.equal(res.stdout.trim(), 'ok', 'process survives')
    assert.equal(res.status, 0, 'exit code 0')
  },
)

test('a pattern too large to keep still matches', async () => {
  const count = { n: 0 }
  const { minimatch, filter }: typeof import('../src/index.js') =
    await mockImport(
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
  const big = `{1..20000..1}/x`
  assert.equal(minimatch('5/x', big), true)
  assert.equal(minimatch('20001/x', big), false)
  assert.equal(filter(big)('77/x'), true)
  // it is compiled each time, because it is not kept
  assert.equal(count.n, 3)

  // small patterns are still kept
  const small = 'a/{b,c}.js'
  assert.equal(minimatch('a/b.js', small), true)
  assert.equal(minimatch('a/c.js', small), true)
  assert.equal(count.n, 4)
})

test('the cache is full when its objects are large', async () => {
  const count = { n: 0 }
  const { minimatch }: typeof import('../src/index.js') = await mockImport(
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
  // 128 rows each, small enough to keep, but far fewer than 256 of
  // them fill the cache
  const medium = (i: number) => '{a,b}/'.repeat(6) + `{x${i},y}`
  assert.equal(minimatch('a/'.repeat(6) + 'x0', medium(0)), true)
  assert.equal(minimatch('b/'.repeat(6) + 'y', medium(0)), true)
  assert.equal(count.n, 1, 'kept')
  for (let i = 1; i < 80; i++) {
    assert.equal(minimatch('a/'.repeat(6) + 'x' + i, medium(i)), true)
  }
  assert.equal(count.n, 80)
  assert.equal(minimatch('a/'.repeat(6) + 'x0', medium(0)), true)
  assert.equal(count.n, 81, 'pushed out by the weight of the others')
})
