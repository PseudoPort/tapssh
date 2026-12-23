import { useEffect, useState } from 'react'
import { SearchField } from '../screens/Home'
import { onWake } from '../lib/wake'
import { checkRunningSessions } from '../store/running'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'
import { Button } from './Button'
import { Icon } from './Icon'
import { ServerLists, useServerLists } from './ServerLists'

/** With fewer servers than this, looking is quicker than searching. */
const WORTH_A_SEARCH = 8

/** All servers, beside the work on a large screen. */
export function Sidebar() {
  const lists = useServerLists()
  const working = useSessionStore((s) => s.session !== null)
  const openPage = useUIStore((s) => s.openPage)
  const [search, setSearch] = useState('')

  useEffect(() => {
    void checkRunningSessions()
    return onWake(() => void checkRunningSessions())
  }, [])

  const count = lists ? lists.running.length + lists.others.length : 0
  return (
    <nav
      aria-label="Servers"
      className="water relative flex w-[272px] shrink-0 flex-col border-r-[3px] border-ink"
    >
      {/* Until there is work to show, the harbour has all of the space beside this. */}
      {working && (
        <div className="harbour absolute inset-x-0 top-0 h-[210px] [mask-image:linear-gradient(#000_78%,transparent)]" />
      )}
      <h1 className="outlined relative shrink-0 px-4 pt-4 font-fun text-[34px] leading-none font-normal text-cream">
        TapSSH
      </h1>
      <div
        className={`relative min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pt-1 pb-3 ${working ? 'mt-[122px]' : 'mt-5'}`}
      >
        {count >= WORTH_A_SEARCH && <SearchField value={search} onChange={setSearch} />}
        {lists && <ServerLists {...lists} search={search} narrow />}
        <Button icon="plus" className="w-full" onClick={() => openPage({ name: 'new-server' })}>
          New server
        </Button>
      </div>
      <button
        type="button"
        className="outlined m-2 flex min-h-12 shrink-0 cursor-pointer items-center gap-2.5 rounded-2xl px-3 text-[17px] font-extrabold text-cream hover:bg-white/10"
        onClick={() => openPage({ name: 'settings' })}
      >
        <Icon name="gear" size={23} weight={2.4} />
        Settings
      </button>
    </nav>
  )
}
