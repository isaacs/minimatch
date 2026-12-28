import { assert, test } from 'ubqtest'
import { minimatch as mm } from '../src/index.js'

test('partial matches', () => {
  assert.equal(mm('/a/b', '/*/b/x/y/z', { partial: true }), true)
  assert.equal(mm('/a/b/c', '/*/b/x/y/z', { partial: true }), false)
  assert.equal(mm('/', 'x', { partial: true }), true)
  const m = new mm.Minimatch('/*/b/x/y/z')
  assert.equal(m.match('/a/b', true), true)
  assert.equal(mm('/b/c/d/a', '/**/a/b/c', { partial: true }), true)
  assert.equal(mm('/b/c/d/a', '/**/a/b/c/**', { partial: true }), true)

  assert.equal(mm('a', 'a/**', { partial: true }), true)
  assert.equal(mm('a', '**', { partial: true }), true)
  assert.equal(mm('b/a', 'a/**', { partial: true }), false)
  assert.equal(mm('/b/c/d/a', '/**/a/**/b/c/**', { partial: true }), true)
  assert.equal(mm('/b/c/d/a', '/**/a/**', { partial: true }), true)

  // ** can not walk a dot portion, so nothing under it can match
  assert.equal(mm('.x', '**/b', { partial: true }), false)
  assert.equal(mm('.x', '**/.x', { partial: true }), true)
  assert.equal(mm('.x/', '**/.x', { partial: true }), true)
  assert.equal(mm('a/.x/', 'a/**/.x', { partial: true }), true)
  assert.equal(mm('.x/b', '**/.x', { partial: true }), false)
  // an empty section at the end of the body
  assert.equal(mm('a/a', '*/**/?/**', { partial: true }), true)
  assert.equal(mm('a/a/.x', '*/**/?/**', { partial: true }), false)
  assert.equal(mm('.x/a', '*/**/?/**', { partial: true }), false)
})

test('partial matches of a path with a trailing slash', () => {
  // a/ is the same folder as a, so it can lead to the same paths
  for (const optimizationLevel of [0, 1, 2]) {
    const o = { partial: true, optimizationLevel }
    assert.equal(mm('a/', 'a/b', o), true)
    assert.equal(mm('a/', 'a/*', o), true)
    assert.equal(mm('a/b/', '*/b/*/d', o), true)
    assert.equal(mm('/a/', '/a/b/**', o), true)
    assert.equal(mm('a/', 'a/b/**/c', o), true)

    // still false if a portion in the path does not match
    assert.equal(mm('b/', 'a/b', o), false)
    assert.equal(mm('a/c/', 'a/b/*', o), false)
    assert.equal(mm('.a/', '*/b', o), false)
    // or if the pattern ends before the path does
    assert.equal(mm('a/b/', 'a', o), false)
    // and without partial, a/ is not a/b
    assert.equal(mm('a/', 'a/b', { optimizationLevel }), false)
    assert.equal(mm('a/', 'a/*', { optimizationLevel }), false)
  }

  // the empty portion of // is not a trailing slash
  const slashes = { partial: true, preserveMultipleSlashes: true }
  assert.equal(mm('a/', 'a/b', slashes), true)
  assert.equal(mm('a//', 'a/b', slashes), false)

  const win = { partial: true, platform: 'win32' } as const
  assert.equal(mm('c:\\a\\', 'C:/a/b', win), true)
  assert.equal(mm('//host/share/', '//host/share/a', win), true)
})

test('partial matches with matchBase', () => {
  const o = { partial: true, matchBase: true }
  // a basename pattern can match a file in any folder, as **/*.js can
  assert.equal(mm('src', '*.js', o), true)
  assert.equal(mm('/a/b', '*.js', o), true)
  assert.equal(mm('src/', 'x.js', o), true)
  assert.equal(mm('src', '*.js', { ...o, flipNegate: true }), true)
  // a negated pattern still does not rule out the folder
  assert.equal(mm('src', '!*.js', o), true)
  // patterns with a slash are not matched against the basename
  assert.equal(mm('src', 'lib/*.js', o), false)
  // without partial, the basename must match
  assert.equal(mm('src', '*.js', { matchBase: true }), false)
})
