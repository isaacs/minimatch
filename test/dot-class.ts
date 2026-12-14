import { assert, test } from 'ubqtest'
import { minimatch } from '../src/index.js'

test('single-char bracket classes do not bypass dot rules', () => {
  // leading dotfile requires a literal `.` when dot is not set
  assert.equal(minimatch('.a', '[.]a'), false)
  assert.equal(minimatch('.gitignore', '[.]gitignore'), false)
  assert.equal(minimatch('.a', '[\\.]a'), false)
  assert.equal(minimatch('a/.b', 'a/[.]b'), false)
  assert.equal(minimatch('x/.a', '[.]a', { matchBase: true }), false)

  // `.` and `..` only match literal dots, even with dot: true
  for (const dot of [false, true]) {
    assert.equal(minimatch('.', '[.]', { dot }), false)
    assert.equal(minimatch('.', '[\\.]', { dot }), false)
    assert.equal(minimatch('..', '[.][.]', { dot }), false)
    assert.equal(minimatch('..', '.[.]', { dot }), false)
    assert.equal(minimatch('..', '[.].', { dot }), false)
    assert.equal(minimatch('a/.', 'a/[.]', { dot }), false)
    assert.equal(minimatch('a/..', 'a/[.][.]', { dot }), false)
  }

  // with dot: true, dotfiles other than `.` and `..` match
  assert.equal(minimatch('.a', '[.]a', { dot: true }), true)
  assert.equal(minimatch('a/.b', 'a/[.]b', { dot: true }), true)

  // escaped literal dots and non-leading `[.]` still match
  assert.equal(minimatch('.a', '\\.a'), true)
  assert.equal(minimatch('.', '\\.'), true)
  assert.equal(minimatch('..', '\\.\\.'), true)
  assert.equal(minimatch('a.b', 'a[.]b'), true)
})

test('normalized single-char bracket classes obey dot rules', () => {
  const o = { normalize: 'NFKC' } as const
  assert.equal(minimatch('.a', '[\uFF0E]a', o), false)
  assert.equal(minimatch('.a', '[\uFF0E]a', { ...o, dot: true }), true)
  assert.equal(minimatch('.', '[\uFF0E]', { ...o, dot: true }), false)
  assert.equal(minimatch('..', '[\uFF0E][\uFF0E]', { ...o, dot: true }), false)
})
