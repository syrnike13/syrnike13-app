import { describe, expect, it } from 'vitest'

import { splitHighlightedText } from '#/features/search/search-highlight'

describe('splitHighlightedText', () => {
  it('keeps the text as one plain run without terms', () => {
    expect(splitHighlightedText('hello world', [])).toEqual([
      { text: 'hello world', match: false },
    ])
  })

  it('ignores blank terms', () => {
    expect(splitHighlightedText('hello', ['   '])).toEqual([
      { text: 'hello', match: false },
    ])
  })

  it('marks every case-insensitive occurrence and keeps the rest', () => {
    expect(splitHighlightedText('Hello hello', ['hello'])).toEqual([
      { text: 'Hello', match: true },
      { text: ' ', match: false },
      { text: 'hello', match: true },
    ])
  })

  it('prefers the longest term at the same position', () => {
    expect(splitHighlightedText('a foo bar b', ['foo', 'foo bar'])).toEqual([
      { text: 'a ', match: false },
      { text: 'foo bar', match: true },
      { text: ' b', match: false },
    ])
  })

  it('treats regular expression metacharacters as plain text', () => {
    expect(splitHighlightedText('cost is a+b', ['a+b'])).toEqual([
      { text: 'cost is ', match: false },
      { text: 'a+b', match: true },
    ])
  })

  it('never loses text when nothing matches', () => {
    expect(splitHighlightedText('hello', ['zzz'])).toEqual([
      { text: 'hello', match: false },
    ])
  })

  it('handles a match that ends the text', () => {
    expect(splitHighlightedText('say hi', ['hi'])).toEqual([
      { text: 'say ', match: false },
      { text: 'hi', match: true },
    ])
  })

  it('returns an empty plain run for empty text', () => {
    expect(splitHighlightedText('', ['hi'])).toEqual([{ text: '', match: false }])
  })
})
