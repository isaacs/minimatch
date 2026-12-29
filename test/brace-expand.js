import { assert, test } from 'ubqtest'
import { braceExpand, minimatch } from '../src/index.js'

test('brace expansion', function () {
  // [ pattern, [expanded] ]
  const patterns = [
    [
      'a{b,c{d,e},{f,g}h}x{y,z}',
      [
        'abxy',
        'abxz',
        'acdxy',
        'acdxz',
        'acexy',
        'acexz',
        'afhxy',
        'afhxz',
        'aghxy',
        'aghxz',
      ],
    ],
    ['a{1..5}b', ['a1b', 'a2b', 'a3b', 'a4b', 'a5b']],
    ['a{b}c', ['a{b}c']],
    ['a{00..05}b', ['a00b', 'a01b', 'a02b', 'a03b', 'a04b', 'a05b']],
    ['z{a,b},c}d', ['za,c}d', 'zb,c}d']],
    ['z{a,b{,c}d', ['z{a,bd', 'z{a,bcd']],
    ['a{b{c{d,e}f}g}h', ['a{b{cdf}g}h', 'a{b{cef}g}h']],
    [
      'a{b{c{d,e}f{x,y}}g}h',
      ['a{b{cdfx}g}h', 'a{b{cdfy}g}h', 'a{b{cefx}g}h', 'a{b{cefy}g}h'],
    ],
    [
      'a{b{c{d,e}f{x,y{}g}h',
      ['a{b{cdfxh', 'a{b{cdfy{}gh', 'a{b{cefxh', 'a{b{cefy{}gh'],
    ],
    ['{a,b}${c}${d}', ['a${c}${d}', 'b${c}${d}']],
    ['${a}${b}{c,d}', ['${a}${b}c', '${a}${b}d']],
  ]
  patterns.forEach(function (tc) {
    const [p, expect] = tc
    assert.deepEqual(minimatch.braceExpand(p), expect, p)
  })
})

test('brace alternatives can contain line breaks', () => {
  const pattern = 'report-{one,\ntwo}.txt'
  const files = ['report-one.txt', 'report-\ntwo.txt']
  const options = { platform: 'linux' }

  assert.deepEqual(braceExpand(pattern, options), files)
  assert.deepEqual(minimatch.match(files, pattern, options), files)
  assert.deepEqual(braceExpand(pattern, { nobrace: true }), [pattern])
})

test('limit brace expansion', () => {
  const p = '{' + 'a,'.repeat(1000) + 'x}'
  const expanded = braceExpand(p, { braceExpandMax: 10 })
  assert.deepEqual(expanded, 'a'.repeat(10).split(''))
})

test('windowsPathsNoEscape treats backslashes as separators', () => {
  const opts = { windowsPathsNoEscape: true }
  const legacyOpts = { allowWindowsEscape: false }
  const cases = [
    ['dir\\{a,b}', ['dir\\a', 'dir\\b']],
    ['dir\\{a,b}\\file.js', ['dir\\a\\file.js', 'dir\\b\\file.js']],
    ['{a\\,b}', ['a\\', 'b']],
    ['{a,b\\}', ['a', 'b\\']],
    ['dir\\\\{a,b}', ['dir\\\\a', 'dir\\\\b']],
    ['dir\\[{]a,b[}]', ['dir\\[{]a,b[}]']],
    ['a\\b{c,d}', ['a\\bc', 'a\\bd']],
    ['dir\\.{a,b}', ['dir\\.a', 'dir\\.b']],
    ['{1\\.2,3}', ['1\\.2', '3']],
  ]
  for (const [pattern, expected] of cases) {
    assert.deepEqual(braceExpand(pattern, opts), expected, pattern)
    assert.deepEqual(braceExpand(pattern, legacyOpts), expected, pattern)
  }
  assert.deepEqual(braceExpand('dir\\{a,b}'), ['dir{a,b}'])
})

test('empty brace alternative at the top level', () => {
  assert.deepEqual(braceExpand('{a,}'), ['a', ''])
  assert.deepEqual(braceExpand('{,b}'), ['', 'b'])
  assert.deepEqual(braceExpand('{,}'), ['', ''])
  assert.deepEqual(braceExpand('{a,,b}'), ['a', '', 'b'])
  assert.deepEqual(braceExpand('{a,}{b,}'), ['ab', 'a', 'b', ''])
  assert.equal(minimatch('', '{a,}'), true)
  assert.equal(minimatch('a', '{a,}'), true)
  // a leading '{}' stays literal, as brace-expansion treats it
  assert.deepEqual(braceExpand('{},a}b'), ['{},a}b'])
  assert.equal(minimatch('{},a}b', '{},a}b'), true)
  assert.equal(minimatch('ab', '{},a}b'), false)
  // the empty alternative counts against braceExpandMax, like any other
  assert.deepEqual(braceExpand('{,a}', { braceExpandMax: 1 }), [''])
})
