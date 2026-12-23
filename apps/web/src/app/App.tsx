import { useEffect } from 'react'
import { Button } from '../components/Button'
import { LoginSheet } from '../components/LoginSheet'
import { Notes, Questions } from '../components/Questions'
import { SelectPage } from '../components/SelectPage'
import { useServerLists } from '../components/ServerLists'
import { Sidebar } from '../components/Sidebar'
import { Workspace } from '../components/Workspace'
import { useBack } from '../lib/back'
import { useLayout } from '../lib/layout'
import { Home, Welcome } from '../screens/Home'
import { ChangeServerPage, NewServerPage } from '../screens/ServerForm'
import { KeyBarPage, SettingsPage, TrustedServersPage } from '../screens/Settings'
import { useSessionStore } from '../store/session'
import { useTerminalStore } from '../store/terminal'
import { useUIStore, useViewportSync, type Page } from '../store/ui'

/** Files that miss the folder would open in place of the app. */
function ignoreFile(ev: DragEvent): void {
  if (ev.defaultPrevented || !ev.dataTransfer?.types.includes('Files')) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = 'none'
}

export function App() {
  useViewportSync()
  useEffect(() => {
    const listening = new AbortController()
    window.addEventListener('dragover', ignoreFile, { signal: listening.signal })
    window.addEventListener('drop', ignoreFile, { signal: listening.signal })
    return () => listening.abort()
  }, [])
  const session = useSessionStore((s) => s.session)
  const { view, showHome, pages } = useUIStore()
  const selecting = useTerminalStore((s) => s.selecting)
  const desktop = useLayout() === 'desktop'
  const working = session !== null && view === 'workspace'
  useBack(showHome, working && !desktop)

  return (
    <div className="flex h-full">
      {desktop && <Sidebar />}
      <main className="relative min-w-0 flex-1">
        {desktop ? !session && <NothingOpen /> : !working && <Home />}
        {session && (
          <Workspace key={session.sessionId} session={session} visible={working || desktop} />
        )}
      </main>
      {pages.map((page, i) => (
        <PageContents key={`${i} ${page.name}`} page={page} />
      ))}
      {selecting && <SelectPage />}
      <LoginSheet />
      <Questions />
      <Notes />
    </div>
  )
}

/** On a large screen, before a server was chosen. */
function NothingOpen() {
  const lists = useServerLists()
  const openPage = useUIStore((s) => s.openPage)
  if (!lists) return null
  const empty = lists.running.length + lists.others.length === 0
  return (
    <div className="harbour flex h-full items-end justify-center pb-[12vh]">
      <div className="w-[440px]">
        {empty ? (
          <>
            <Welcome />
            <Button
              tone="yellow"
              icon="plus"
              className="mt-3 min-h-[60px] w-full text-[21px]"
              onClick={() => openPage({ name: 'new-server' })}
            >
              Add your first server
            </Button>
          </>
        ) : (
          <p className="board px-6 pt-5 pb-7 text-center text-lg">
            Choose a server on the left to open its terminal and files.
          </p>
        )}
      </div>
    </div>
  )
}

function PageContents({ page }: { page: Page }) {
  switch (page.name) {
    case 'new-server':
      return <NewServerPage />
    case 'change-server':
      return <ChangeServerPage server={page.server} />
    case 'settings':
      return <SettingsPage />
    case 'key-bar':
      return <KeyBarPage />
    case 'trusted-servers':
      return <TrustedServersPage />
  }
}
