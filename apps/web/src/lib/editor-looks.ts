/** Colours of the editor. Loaded together with it. */

import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import type { Look } from '../store/ui'
import { TERMINAL_THEMES } from './looks'

interface Colours {
  gutter: string
  line: string
  match: string
  keyword: string
  string: string
  number: string
  comment: string
  name: string
  type: string
  tag: string
}

const ON_LIGHT = {
  keyword: '#8a2f9e',
  string: '#176b46',
  number: '#9a4a00',
  name: '#1d5fb8',
  type: '#0b6f7f',
  tag: '#b42318',
}

const COLOURS: Record<Look, Colours> = {
  dark: {
    gutter: '#7b8fa6',
    line: '#ffffff12',
    match: '#ffd23f40',
    keyword: '#d3a6ff',
    string: '#8fe0b0',
    number: '#ffb877',
    comment: '#8fa3b8',
    name: '#7cc4ff',
    type: '#74dbe6',
    tag: '#ff9d8f',
  },
  light: { ...ON_LIGHT, gutter: '#6b7785', line: '#fff3cd', match: '#ffe08a', comment: '#5b6775' },
  paper: { ...ON_LIGHT, gutter: '#8a6a4f', line: '#ffe7a8', match: '#ffd05c', comment: '#7a5f4a' },
}

export function editorLook(look: Look): Extension {
  const { background, foreground, selectionBackground } = TERMINAL_THEMES[look]
  const c = COLOURS[look]
  const theme = EditorView.theme(
    {
      '&': { height: '100%', color: foreground!, backgroundColor: background },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        fontWeight: '400',
        fontVariantLigatures: 'none',
        lineHeight: '1.6',
      },
      '.cm-content': { padding: '8px 0', caretColor: foreground! },
      '.cm-gutters': { color: c.gutter, backgroundColor: background, border: 'none' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: c.line },
      '.cm-content ::selection': { backgroundColor: selectionBackground! },
      '.cm-selectionMatch, .cm-searchMatch, &.cm-focused .cm-matchingBracket': {
        backgroundColor: c.match,
        outline: 'none',
      },
      '.cm-searchMatch-selected': { outline: `2px solid ${foreground}` },
      '.cm-foldPlaceholder': { color: 'inherit', backgroundColor: c.line, border: 'none' },
    },
    { dark: look === 'dark' },
  )
  const highlighting = HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier, t.bool, t.null, t.self], color: c.keyword },
    { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: c.string },
    { tag: [t.number, t.atom, t.unit, t.color, t.escape], color: c.number },
    { tag: [t.comment, t.meta, t.processingInstruction], color: c.comment, fontStyle: 'italic' },
    {
      tag: [
        t.function(t.variableName),
        t.function(t.propertyName),
        t.labelName,
        t.definitionKeyword,
      ],
      color: c.name,
    },
    { tag: [t.propertyName, t.attributeName, t.definition(t.variableName)], color: c.name },
    { tag: [t.typeName, t.className, t.namespace, t.changed], color: c.type },
    { tag: [t.tagName, t.deleted, t.invalid], color: c.tag },
    { tag: [t.heading, t.strong], fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.link, color: c.name, textDecoration: 'underline' },
    { tag: t.inserted, color: c.string },
  ])
  return [theme, syntaxHighlighting(highlighting)]
}
