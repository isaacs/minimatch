import { assert, test } from 'ubqtest'
import { escape, unescape } from '../src/index.js'

test('default mode unescapes adjacent bracket escapes', () => {
  for (const magicalBraces of [false, true]) {
    const options = { magicalBraces }
    for (const value of ['**', '??', '[]', '[a][b]', '*?[]()', '{}{}']) {
      const escaped = escape(value, {
        windowsPathsNoEscape: true,
        magicalBraces,
      })
      assert.equal(
        unescape(escaped, options),
        value,
        JSON.stringify({ value, options }),
      )
    }
    assert.equal(unescape('[a][b][c]', options), 'abc')
    assert.equal(unescape('x[a][b]y', options), 'xaby')
    assert.equal(unescape('\\\\[a][b]', options), '\\ab')
    assert.equal(unescape('\\[a][b]', options), '[a]b')
    assert.equal(unescape('[/][\\]', options), '[/][]')
  }
})

test('backslash and brace options keep their existing behavior', () => {
  for (const magicalBraces of [false, true]) {
    for (const windowsPathsNoEscape of [false, true]) {
      const options = { magicalBraces, windowsPathsNoEscape }
      for (const value of [
        '**',
        '??',
        '[]',
        '[a][b]',
        '*?[]()',
        '{}{}',
        'a/b',
        'a\\b',
      ]) {
        assert.equal(unescape(escape(value, options), options), value)
      }
      assert.equal(unescape('[a][b][c]', options), 'abc')
      assert.equal(
        unescape('[{][}]', options),
        magicalBraces ? '{}' : '[{][}]',
      )
      assert.equal(
        unescape('\\{\\}', options),
        magicalBraces && !windowsPathsNoEscape ? '{}' : '\\{\\}',
      )
      assert.equal(unescape('[/]', options), '[/]')
      assert.equal(
        unescape('\\*', options),
        windowsPathsNoEscape ? '\\*' : '*',
      )
    }
  }
})

test('a bracket escape holds one Unicode code point', () => {
  for (const magicalBraces of [false, true]) {
    for (const windowsPathsNoEscape of [false, true]) {
      const options = { magicalBraces, windowsPathsNoEscape }
      assert.equal(unescape('[🚀][a]', options), '🚀a')
      assert.equal(unescape('[🚀a]', options), '[🚀a]')
    }
  }
})
