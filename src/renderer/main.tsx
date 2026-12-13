import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FilePlus2, FileText, FolderOpen, History, Plus, ShieldCheck, X } from 'lucide-react'
import { extensions, type ContextAPI, type SelectedFile } from '../shared/api'
import logo from './logo.svg'
import folder from './folder.svg'
import './style.css'

declare global {
  interface Window { contextOS: ContextAPI }
}

type Panel = 'save' | 'restore'

function App() {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [files, setFiles] = useState<SelectedFile[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (panel) modal.current?.showModal()
  }, [panel])

  function close() {
    if (busy) return
    modal.current?.close()
    setPanel(null)
    setFiles([])
    setError(false)
  }

  async function choose() {
    if (busy) return
    setPanel('save')
    setBusy(true)
    setError(false)
    try {
      const chosen = await window.contextOS.pickResources('file')
      setFiles(previous => {
        const unique = new Map(previous.map(file => [file.path, file]))
        for (const file of chosen) unique.set(file.path, file)
        return [...unique.values()]
      })
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 items-center gap-3">
        <img src={logo} width="32" alt="" />
        <span className="mr-auto text-[20px] font-semibold tracking-tight">ContextOS</span>
        <button className="secondary" onClick={() => setPanel('restore')}><History />恢复快照</button>
        <button className="primary" onClick={() => setPanel('save')}><Plus />保存快照</button>
      </header>
      <main className="flex min-h-0 flex-1 flex-col overflow-auto text-center">
        <div className="m-auto flex flex-col items-center py-5">
          <img src={folder} alt="" className="illustration" />
          <h1 className="mt-4 text-[26px] font-semibold tracking-tight">还没有快照</h1>
          <p className="mt-2 mb-6 text-[15px] text-slate-500">从本地选择文件，预览这次工作需要的资料。</p>
          <button className="primary large" onClick={choose}><FolderOpen />选择本地文件</button>
        </div>
      </main>
      <footer className="flex shrink-0 items-center justify-center gap-1.5 pb-6 text-[13px] text-slate-500">
        <ShieldCheck size={16} />当前仅支持本地预览，关闭面板后会清空选择
      </footer>

      <dialog ref={modal} aria-labelledby="panel-heading"
        onCancel={event => { event.preventDefault(); close() }}>
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 id="panel-heading" className="text-lg font-semibold">{panel === 'save' ? '保存快照' : '恢复快照'}</h2>
          <button className="icon" aria-label="关闭面板" disabled={busy} onClick={close}><X /></button>
        </div>
        {panel === 'save' ? (
          <div className="min-h-0 overflow-y-auto px-6 py-5">
            <h3 className="mb-3 text-sm font-medium" aria-live="polite">本地文件（{files.length}）</h3>
            {files.length ? (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {files.map(file => (
                  <li className="flex items-center gap-3 p-3" key={file.path}>
                    <FileText className="shrink-0 text-indigo-500" size={20} />
                    <div className="min-w-0 flex-1 wrap-anywhere">
                      <p className="text-sm font-medium">{file.label}</p>
                      <p className="mt-1 select-text text-xs leading-5 text-slate-500">{file.path}</p>
                    </div>
                    <button className="icon" aria-label={`移除 ${file.label}`} disabled={busy}
                      onClick={() => setFiles(files.filter(item => item.path !== file.path))}><X /></button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex flex-col items-center rounded-xl border border-dashed border-indigo-200 bg-indigo-50/40 px-3 py-7 text-center">
                <FilePlus2 className="text-indigo-500" size={32} strokeWidth={1.5} />
                <p className="mt-3 text-sm">可以一次选择多个文件</p>
                <p className="mt-1 text-xs text-slate-500">{extensions.join('、').toUpperCase()}</p>
              </div>
            )}
            {error && <p role="alert" className="mt-3 text-sm text-red-700">未能添加文件，请重新选择可读取、不可执行的普通资料文件。</p>}
            <p className="mt-4 text-[13px] text-slate-500">当前仅供预览，关闭后清空选择。原文件不会被修改。</p>
          </div>
        ) : (
          <div className="flex flex-col items-center overflow-y-auto px-6 py-10">
            <History className="mb-4 text-indigo-500" size={40} strokeWidth={1.5} />
            <h3 className="font-semibold">暂无可恢复的快照</h3>
            <p className="mt-2 text-sm text-slate-500">此版本可在保存面板中预览本地文件。</p>
          </div>
        )}
        <div className="flex justify-end gap-3 border-t border-slate-100 px-6 py-4">
          <button className="secondary" disabled={busy} onClick={close}>关闭</button>
          {panel === 'save' && (
            <button className="primary" disabled={busy} onClick={choose}>
              <Plus />{busy ? '正在选择…' : '添加文件'}
            </button>
          )}
        </div>
      </dialog>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
