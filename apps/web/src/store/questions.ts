import { create } from 'zustand'

/**
 * Questions of the app, one at a time, instead of the dialogs of the browser.
 */

export interface Choice {
  label: string
  /** The first choice stands out, unless it says otherwise. */
  tone?: 'main' | 'danger' | 'plain' | 'plain-danger'
}

export interface Question {
  title: string
  text?: string
  /** The first one gets a row of its own. Closing the question picks none. */
  choices: Choice[]
  /** A text to type. An empty one can't be chosen. */
  input?: { label: string; value: string; placeholder?: string; multiline?: boolean }
}

interface Asked extends Question {
  id: number
  answer: (choice: number | null, text: string) => void
}

interface QuestionsState {
  questions: Asked[]
}

export const useQuestionsStore = create<QuestionsState>(() => ({ questions: [] }))

let count = 0

function put(question: Question): Promise<{ choice: number | null; text: string }> {
  return new Promise((resolve) => {
    const id = ++count
    const answer: Asked['answer'] = (choice, text) => {
      useQuestionsStore.setState((s) => ({ questions: s.questions.filter((q) => q.id !== id) }))
      resolve({ choice, text })
    }
    useQuestionsStore.setState((s) => ({
      questions: [...s.questions, { ...question, id, answer }],
    }))
  })
}

/** Resolves to the position of the choice, or null if the question was closed. */
export async function choose(question: Omit<Question, 'input'>): Promise<number | null> {
  return (await put(question)).choice
}

/** A question that can be answered with yes or no. */
export async function ask(question: {
  title: string
  text?: string
  yes: string
  no?: string
  /** Something gets lost with a yes. */
  danger?: boolean
}): Promise<boolean> {
  const { title, text, yes, no = 'Cancel', danger } = question
  const choices: Choice[] = [
    { label: yes, tone: danger ? 'danger' : 'main' },
    { label: no, tone: 'plain' },
  ]
  return (await choose({ title, text, choices })) === 0
}

/** Resolves to null if nothing was typed. */
export async function askText(question: {
  title: string
  text?: string
  yes: string
  input: NonNullable<Question['input']>
}): Promise<string | null> {
  const { title, text, yes, input } = question
  const choices: Choice[] = [{ label: yes }, { label: 'Cancel', tone: 'plain' }]
  const answer = await put({ title, text, choices, input })
  if (answer.choice !== 0) return null
  return (input.multiline ? answer.text : answer.text.trim()) || null
}

/** Something to know, with nothing to decide. */
export async function tell(title: string, text: string): Promise<void> {
  await choose({ title, text, choices: [{ label: 'OK' }] })
}

// ───────── Short notes above everything else ─────────

interface Note {
  id: number
  text: string
  /** Until something is over. Others go away by themselves. */
  stays?: true
}

export const useNoteStore = create<{ note: Note | null }>(() => ({ note: null }))

/** Shows a short note, such as "Copied". */
export function note(text: string): void {
  useNoteStore.setState({ note: { id: ++count, text } })
}

/** What takes less than this needs no words. */
const MOMENT_MS = 400

/** Says what is going on for as long as `work` takes. */
export async function during<T>(text: string, work: Promise<T>): Promise<T> {
  const id = ++count
  const timer = setTimeout(
    () => useNoteStore.setState({ note: { id, text, stays: true } }),
    MOMENT_MS,
  )
  try {
    return await work
  } finally {
    clearTimeout(timer)
    if (useNoteStore.getState().note?.id === id) useNoteStore.setState({ note: null })
  }
}
