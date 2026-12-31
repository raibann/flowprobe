import { TableIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MAX_ROWS, columnsOf, readRows, unusedColumns } from '../shared/rows.ts'
import type { Row } from '../shared/types.ts'
import { errorMessage } from '../shared/util.ts'
import { FileDrop, IconButton, Note, Problem, mono } from './controls.tsx'
import { t } from './i18n.ts'
import { attempt, loadLinks, run, useStore } from './store.ts'

/** Opens the data file dialog. The file stays chosen while the flow is loaded, so it can run again after a change. */
export function DataRunButton() {
  const [open, setOpen] = useState(false)
  const id = useStore((s) => s.id)
  return <>
    <IconButton icon={TableIcon} label={t('Run with a data file')} variant="outline" size="icon" className="" disabled={!id} onClick={() => setOpen(true)} />
    {open && <DataRunDialog onClose={() => setOpen(false)} />}
  </>
}

function DataRunDialog({ onClose }: { onClose: () => void }) {
  const file = useStore((s) => s.dataFile)
  const nodes = useStore((s) => s.nodes)
  const variables = useStore((s) => s.variables)
  const globals = useStore((s) => s.globals)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState('')
  /** Used by the flows that blocks of this one run. Null until they are known, so no column is reported too early. */
  const [inner, setInner] = useState<string[] | null>(null)
  useEffect(() => { void attempt(async () => setInner((await loadLinks()).names)) }, [])
  const read = async (f: File): Promise<Row[] | null> => {
    setError('')
    try {
      let text: string
      // The browser refuses to read a file that was saved again after it was chosen.
      try { text = await f.text() } catch { throw new Error(t('The file has changed or was moved. Choose it again.')) }
      const next = readRows(f.name, text)
      setRows(next)
      return next
    } catch (e) {
      setRows(null)
      setError(errorMessage(e))
      return null
    }
  }
  useEffect(() => { if (file) void read(file) }, [file])
  const start = async () => {
    const next = file && (await read(file))
    if (!next) return
    onClose()
    void run(undefined, next)
  }
  const unused = rows && inner ? unusedColumns(rows, [{ nodes, variables: [...variables, ...globals] }], inner) : []
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{t('Run with a data file')}</DialogTitle><DialogDescription>{t('Runs the flow once for each row. The columns set the variables with the same names.')}</DialogDescription></DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <FileDrop accept=".csv,.json,text/csv,application/json" name={file?.name} title={t('Drop a data file here, or click to choose one')}
            hint={rows ? t('Rows: %n', { n: rows.length }) : file ? t('Choose another file') : t('A .csv file, or a .json file with a list of objects. Up to %n rows.', { n: MAX_ROWS })}
            onFile={(dataFile) => useStore.setState({ dataFile })} />
          {rows && <p className="text-sm">{t('Columns:')} <span className={`${mono} wrap-anywhere text-variable`}>{columnsOf(rows).join(', ')}</span></p>}
          {unused.length > 0 && <Note>{t('No block uses these columns: %list. Check their names.', { list: unused.join(', ') })}</Note>}
          {error && <Problem>{error}</Problem>}
          <DialogFooter><Button type="button" disabled={!rows} onClick={() => void start()}>{t('Run flow')}</Button></DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
