import { useEffect, useState } from 'react'
import { Button, RoundButton } from '../components/Button'
import { Icon, type IconName } from '../components/Icon'
import { ServerLists, useServerLists } from '../components/ServerLists'
import { useLayout } from '../lib/layout'
import { onWake } from '../lib/wake'
import { checkRunningSessions } from '../store/running'
import { useUIStore } from '../store/ui'

/** All servers, on a phone. */
export function Home() {
  const lists = useServerLists()
  const openPage = useUIStore((s) => s.openPage)
  const keyboardOpen = useUIStore((s) => s.keyboardOpen)
  const landscape = useLayout() === 'landscape'
  const [search, setSearch] = useState('')

  useEffect(() => {
    void checkRunningSessions()
    return onWake(() => void checkRunningSessions())
  }, [])

  const empty = lists && lists.running.length + lists.others.length === 0
  const title = (
    <header className="flex shrink-0 items-start justify-between px-4 pt-3.5">
      <h1 className="outlined font-fun text-[38px] leading-none font-normal text-cream">TapSSH</h1>
      <RoundButton
        icon="gear"
        label="Settings"
        iconSize={26}
        onClick={() => openPage({ name: 'settings' })}
      />
    </header>
  )
  const addServer = (
    <Button
      tone="yellow"
      icon="plus"
      className="min-h-[60px] w-full text-[21px]"
      onClick={() => openPage({ name: 'new-server' })}
    >
      {empty ? 'Add your first server' : 'New server'}
    </Button>
  )
  const content =
    lists &&
    (empty ? (
      <Welcome />
    ) : (
      <>
        <SearchField value={search} onChange={setSearch} />
        <ServerLists {...lists} search={search} />
      </>
    ))

  if (landscape) {
    return (
      <div className="harbour safe-x flex h-full">
        <div className="flex w-[38%] flex-col justify-between pb-[max(14px,var(--safe-bottom))]">
          {title}
          <div className="px-4">{addServer}</div>
        </div>
        <div className="min-w-0 flex-1 space-y-3 overflow-y-auto overscroll-contain py-3 pr-4">
          {content}
        </div>
      </div>
    )
  }
  return (
    <div className="harbour safe-top flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {title}
        {/* Leaves the harbour in sight, unless every line counts. */}
        <div className={keyboardOpen ? 'h-3' : 'h-[clamp(40px,24vh,184px)]'} />
        <div className="mx-auto max-w-[620px] space-y-4 px-4 pb-4">{content}</div>
      </div>
      {!keyboardOpen && (
        <div className="mx-auto w-full max-w-[620px] shrink-0 px-4 pt-1 pb-[max(16px,var(--safe-bottom))]">
          {addServer}
        </div>
      )}
    </div>
  )
}

export function SearchField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="well flex h-[50px] items-center gap-2.5 pl-4">
      <Icon name="search" size={20} className="text-brown" />
      <input
        type="search"
        aria-label="Search servers"
        placeholder="Search servers"
        className="h-11 min-w-0 flex-1 appearance-none bg-transparent pr-3 font-bold placeholder:text-brown"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        value={value}
        onChange={(ev) => onChange(ev.target.value)}
      />
    </div>
  )
}

const POINTS: { icon: IconName; text: string }[] = [
  { icon: 'keys', text: 'A terminal with keys for your thumbs' },
  { icon: 'folder', text: 'Browse, edit and upload files' },
  { icon: 'lock', text: 'Passwords and keys are never saved' },
]

/** What someone sees who has no servers here yet. */
export function Welcome() {
  return (
    <section className="board px-5 pt-5 pb-7">
      <h2 className="font-fun text-[29px] leading-[1.12] font-normal text-balance">
        Your servers, from any browser
      </h2>
      <ul className="mt-4 space-y-3">
        {POINTS.map(({ icon, text }) => (
          <li key={text} className="flex items-center gap-3">
            <Icon name={icon} size={24} />
            {text}
          </li>
        ))}
      </ul>
    </section>
  )
}
