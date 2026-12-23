/**
 * CodeMirror 6 editor component.
 *
 * Lazy-loaded by FileEditor so the ~150 KB CM bundle (plus per-language
 * grammars) only ships when the user actually opens a text file.
 *
 * Per-extension language extension is also lazy-loaded — typing a Python file
 * doesn't pull in the JavaScript or Rust grammar.
 */

import { useEffect, useRef } from 'react'
import { EditorState, Compartment, type Extension } from '@codemirror/state'
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
} from '@codemirror/language'
import {
  closeSearchPanel,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
  searchPanelOpen,
} from '@codemirror/search'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { editorLook } from '../lib/editor-looks'
import { useUIStore, type Look } from '../store/ui'
import { Cap } from './Cap'

export interface EditorProps {
  initialDoc: string
  filename: string
  fontSize: number
  look: Look
  /** Shows a row of keys that phones don't have. */
  keys: boolean
  /** With one to save, when there is no other button for that. */
  saveKey: boolean
  readOnly?: boolean
  /** Leave carriage returns in the text instead of treating them as line breaks. */
  keepCarriageReturns?: boolean
  /** Called every time the document changes. Debouncing is the caller's job. */
  onChange: (doc: string) => void
  /** Called when the user hits Cmd/Ctrl+S inside the editor. */
  onSaveShortcut?: () => void
}

export function Editor({
  initialDoc,
  filename,
  fontSize,
  look,
  keys,
  saveKey,
  readOnly = false,
  keepCarriageReturns = false,
  onChange,
  onSaveShortcut,
}: EditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const langCompartment = useRef(new Compartment())
  const fontCompartment = useRef(new Compartment())
  const lookCompartment = useRef(new Compartment())
  // Keep the latest onChange/onSaveShortcut in refs so we don't have to
  // rebuild the EditorView on every parent render.
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSaveShortcut)
  useEffect(() => { onChangeRef.current = onChange }, [onChange])
  useEffect(() => { onSaveRef.current = onSaveShortcut }, [onSaveShortcut])

  // Build the EditorView exactly once, on mount.
  useEffect(() => {
    if (!hostRef.current) return
    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          onSaveRef.current?.()
          return true
        },
      },
    ])

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChangeRef.current(update.state.doc.toString())
      }
    })

    const baseExtensions: Extension[] = [
      lineNumbers(),
      foldGutter(),
      highlightSpecialChars(),
      history(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      search({ top: true }),
      highlightSelectionMatches(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      EditorView.lineWrapping,
      saveKeymap,
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        indentWithTab,
      ]),
      updateListener,
      langCompartment.current.of([]),
      fontCompartment.current.of(fontTheme(fontSize)),
      lookCompartment.current.of(editorLook(look)),
      readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
      keepCarriageReturns ? EditorState.lineSeparator.of('\n') : [],
    ]

    const view = new EditorView({
      state: EditorState.create({
        doc: initialDoc,
        extensions: baseExtensions,
      }),
      parent: hostRef.current,
    })
    viewRef.current = view

    // The keyboard may have covered the line that it was opened for.
    const observer = new ResizeObserver(() => {
      if (!useUIStore.getState().keyboardOpen || !view.hasFocus) return
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main) })
    })
    observer.observe(hostRef.current)

    return () => {
      observer.disconnect()
      view.destroy()
      viewRef.current = null
    }
    // initialDoc and the options are captured at mount. Every open file has its
    // own FileEditor, and so its own instance of this one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: fontCompartment.current.reconfigure(fontTheme(fontSize)),
    })
  }, [fontSize])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: lookCompartment.current.reconfigure(editorLook(look)),
    })
  }, [look])

  // Lazy-load and apply the language extension matching the filename.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    let cancelled = false
    void (async () => {
      const ext = await loadLanguageExtension(filename)
      if (cancelled || !viewRef.current) return
      viewRef.current.dispatch({
        effects: langCompartment.current.reconfigure(ext ?? []),
      })
    })()
    return () => { cancelled = true }
  }, [filename])

  const type = (text: string) => {
    const view = viewRef.current!
    view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' })
  }

  return (
    <div className="flex h-full flex-col">
      <div ref={hostRef} className="min-h-0 flex-1" />
      {keys && !readOnly && (
        <div
          role="toolbar"
          aria-label="Keys"
          className="deck grid shrink-0 auto-cols-fr grid-flow-col gap-[3px] px-1.5 pt-3 pb-[max(6px,var(--safe-bottom))]"
        >
          <Cap label="Tab" onPress={() => indentWithTab.run!(viewRef.current!)} />
          <Cap label="Undo" icon="undo" onPress={() => undo(viewRef.current!)} />
          <Cap label="Redo" icon="redo" onPress={() => redo(viewRef.current!)} />
          <Cap label="Find" icon="search" onPress={() => toggleSearch(viewRef.current!)} />
          {['{', '}', '(', ')'].map((sign) => (
            <Cap key={sign} label={sign} className="font-mono text-lg" onPress={() => type(sign)} />
          ))}
          {saveKey && <Cap label="Save" tone="yellow" onPress={() => onSaveRef.current?.()} />}
        </div>
      )}
    </div>
  )
}

function toggleSearch(view: EditorView): void {
  if (searchPanelOpen(view.state)) closeSearchPanel(view)
  else openSearchPanel(view)
}

function fontTheme(size: number): Extension {
  return EditorView.theme({ '&': { fontSize: `${size}px` } })
}

/**
 * Best-effort filename → CodeMirror language extension mapping. Each grammar
 * is its own dynamic import, so opening a Python file doesn't pull in the
 * Rust/Java grammars.
 */
async function loadLanguageExtension(filename: string): Promise<Extension | null> {
  const lower = filename.toLowerCase()
  const ext = lower.includes('.') ? lower.split('.').pop() : ''

  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true })
    case 'ts':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true })
    case 'tsx':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true })
    case 'py':
      return (await import('@codemirror/lang-python')).python()
    case 'json':
    case 'json5':
      return (await import('@codemirror/lang-json')).json()
    case 'md':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown()
    case 'html':
    case 'htm':
      return (await import('@codemirror/lang-html')).html()
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return (await import('@codemirror/lang-css')).css()
    case 'xml':
    case 'svg':
      return (await import('@codemirror/lang-xml')).xml()
    case 'yaml':
    case 'yml':
      return (await import('@codemirror/lang-yaml')).yaml()
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql()
    case 'rs':
      return (await import('@codemirror/lang-rust')).rust()
    case 'go':
      return (await import('@codemirror/lang-go')).go()
    case 'java':
    case 'kt':
      return (await import('@codemirror/lang-java')).java()
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'hh':
      return (await import('@codemirror/lang-cpp')).cpp()
    case 'php':
      return (await import('@codemirror/lang-php')).php()
    default:
      // Special filenames without extension.
      if (lower === 'dockerfile') return null
      if (lower === 'makefile') return null
      return null
  }
}
