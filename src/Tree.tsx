import { ChevronRightIcon, FolderIcon, FolderOpenIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type Folder<T> = { path: string; name: string; folders: Folder<T>[]; items: T[] }

/** Nested folders are stored as "Events / Admin", so the path is split back into a tree here. */
export function toTree<T extends { folder: string }>(items: T[]): Folder<T> {
  const root: Folder<T> = { path: '', name: '', folders: [], items: [] }
  for (const item of items) {
    let at = root
    for (const name of item.folder ? item.folder.split(' / ') : []) {
      const path = at.path ? `${at.path} / ${name}` : name
      let next = at.folders.find((f) => f.path === path)
      if (!next) at.folders.push(next = { path, name, folders: [], items: [] })
      at = next
    }
    at.items.push(item)
  }
  return root
}
const count = <T,>(f: Folder<T>): number => f.items.length + f.folders.reduce((n, x) => n + count(x), 0)

const CLOSED = 'flowprobe-closed-folders'
const readClosed = (): Set<string> => {
  try { return new Set(JSON.parse(localStorage.getItem(CLOSED) ?? '[]')) } catch { return new Set() }
}
export type Folding = { isOpen: (key: string) => boolean; toggle: (key: string) => void }
/** Remembers closed folders. Everything is open while searching, so a match is never hidden. */
export function useFolding(searching: boolean): Folding {
  const [closed, setClosed] = useState(readClosed)
  return {
    isOpen: (key) => searching || !closed.has(key),
    toggle: (key) => {
      if (searching) return
      const next = new Set(closed)
      if (!next.delete(key)) next.add(key)
      setClosed(next)
      localStorage.setItem(CLOSED, JSON.stringify([...next]))
    },
  }
}

export const Twisty = ({ open, onToggle, children, title }: { open: boolean; onToggle: () => void; children: ReactNode; title: string }) => (
  <Button type="button" variant="ghost" size="sm" aria-expanded={open} title={title} onClick={onToggle} className="w-0 flex-1 justify-start gap-1.5 px-1 aria-expanded:bg-transparent aria-expanded:hover:bg-muted">
    <ChevronRightIcon className={cn('text-muted-foreground', open && 'rotate-90')} />{children}
  </Button>
)

type TreeProps<T> = { folder: Folder<T>; prefix: string; folding: Folding; item: (item: T) => ReactNode; actions?: (folder: Folder<T>) => ReactNode; className?: string }
/** `prefix` keeps folders with the same path in different lists apart. */
export function Tree<T>({ folder, className, ...rest }: TreeProps<T>) {
  const { prefix, folding, item, actions } = rest
  return (
    <ul className={className}>
      {folder.folders.map((f) => {
        const key = `${prefix}/${f.path}`
        const open = folding.isOpen(key)
        const Icon = open ? FolderOpenIcon : FolderIcon
        return (
          <li key={key}>
            <div className="flex items-center"><Twisty open={open} onToggle={() => folding.toggle(key)} title={f.name}>
              <Icon className="text-muted-foreground" /><span className="truncate">{f.name}</span><span className="ml-auto text-xs font-normal text-muted-foreground">{count(f)}</span>
            </Twisty>{actions?.(f)}</div>
            {open && <Tree folder={f} className={BRANCH} {...rest} />}
          </li>
        )
      })}
      {folder.items.map(item)}
    </ul>
  )
}
export const BRANCH = 'ml-[11px] border-l pl-1.5'
