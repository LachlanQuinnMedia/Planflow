// src/ImportJobs.jsx
// Bring a firm's old jobs into QPlan in one go. Directors only.
//
// Two ways in, and neither needs anything filled in by hand:
//   1. Job folders: read the names of the firm's job folders in Microsoft 365. Each folder
//      becomes a job, already linked to its folder, so its documents are one click away.
//   2. A file: any Excel or CSV export from the firm's old system. QPlan works out which
//      column is which.
// Either way there is a preview first, jobs already in QPlan are skipped, and an import can
// be undone as one. Old jobs come in as Complete, which keeps them out of the everyday lists
// (see jobsQuery.js). They are found by searching.
//
// QPlan also fills in what it can of each job's details (importGuess.js): from the words in the
// folder name, and from the names and dates of the files inside the folder. It never opens a
// file. Every detail it worked out is marked in the preview and can be changed there.
// Jobs imported before this existed are filled in the same way from "Jobs already imported".
import { useState, useEffect, useRef } from 'react'
import { supabase, callFunction } from './supabase'
import { callGraph, OneDriveFolderPicker } from './OneDriveBrowser'
import { parseFolderName, looksLikeYearFolders, parseCsv, splitHeader, guessColumns, draftFromRow, jobFromDraft, IMPORT_FIELDS } from './importParse'
import { enrichDraft, refillPatch, settleDates, recentlyActive, commonFolders, GUESS_LABELS } from './importGuess'
import { APP_TYPES } from './jobMeta'
import { COUNCILS } from './councils'
import { useFirm, saveFirm } from './firm'

const CHUNK = 200          // jobs saved per request
const MAX_FOLDERS = 20000  // a stop, in case someone points it at the top of a whole drive
const PER_PAGE = 50
const LOOK_AT_ONCE = 10    // job folders looked inside per request
const RECENT_MONTHS = 12   // a folder with a file saved this recently counts as a current job
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const REFILL_COLUMNS = 'id, code, name, status, client_type, client_company, client_first_name, client_last_name, address, council, app_type, assessment_level, proposed_use, lot_reference, lodgement_date, planner, planners, created_at, job_history, onedrive_folder_id, onedrive_drive_id, onedrive_folder_name'
const fmt = (n) => Number(n || 0).toLocaleString()
const formatDate = (iso) => { try { return new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Brisbane' }).format(new Date(iso)) } catch { return '' } }

// Every job number the firm already has, so nothing is brought in twice
async function existingCodes() {
  const codes = new Set()
  for (let from = 0; from < 100000; from += 1000) {
    const { data, error } = await supabase.from('jobs').select('code').range(from, from + 999)
    if (error || !data) break
    data.forEach(j => codes.add(String(j.code || '').toUpperCase()))
    if (data.length < 1000) break
  }
  return codes
}

// Read every folder inside one folder, a page at a time
async function scanFolder(driveId, folderId, onProgress, stopped) {
  const found = []
  let next = null
  do {
    if (stopped()) break
    const res = await callFunction('job-import', 'scan_folders', next ? { next } : { drive_id: driveId, folder_id: folderId })
    if (!res.success) throw new Error(res.error || 'Microsoft 365 did not answer.')
    found.push(...(res.folders || []))
    onProgress(found.length)
    next = res.next || null
  } while (next && found.length < MAX_FOLDERS)
  return found
}

// Look inside job folders, a few at a time: the names and dates of what is in each one.
// Returns a Map of folder id -> items. Whatever cannot be read is simply left out, so a job
// still comes in with what its folder name says.
async function lookInside(folders, onProgress, stopped) {
  const found = new Map()
  const queue = folders.filter(f => f?.id).map(f => ({ id: f.id, driveId: f.driveId || null }))
  const total = queue.length
  const tries = new Map()
  let misses = 0
  onProgress(0, total)
  while (queue.length && !stopped()) {
    const lot = queue.splice(0, LOOK_AT_ONCE)
    const res = await callFunction('job-import', 'look_inside', { folders: lot }).catch(() => null)
    if (!res?.success) {
      // Microsoft 365 is not answering, or this is not available: carry on with the folder names alone
      if (++misses >= 3) break
      await sleep(1500); continue
    }
    misses = 0
    for (const [id, value] of Object.entries(res.inside || {})) found.set(id, Array.isArray(value?.items) ? value.items : [])
    for (const id of res.later || []) {
      const n = (tries.get(id) || 0) + 1; tries.set(id, n)
      const again = lot.find(f => f.id === id)
      if (again && n <= 2) queue.push(again)
    }
    onProgress(Math.min(total, total - queue.length), total)
    if (res.wait) await sleep(Math.min(Number(res.wait) || 5, 30) * 1000) // Microsoft asked for a pause
  }
  return found
}

// Everyone at the firm, to match "who saved the files" and a planner's name in a spreadsheet
async function firmPeople(companyId) {
  const [{ data: users }, { data: profiles }] = await Promise.all([
    supabase.from('app_users').select('id, username, is_active, is_approved').eq('company_id', companyId).not('is_platform_admin', 'is', true),
    supabase.from('planner_profiles').select('user_id, full_name').eq('company_id', companyId),
  ])
  return (users || []).filter(u => u.is_approved && u.is_active !== false)
    .map(u => ({ username: u.username, name: (profiles || []).find(p => p.user_id === u.id)?.full_name || u.username }))
}

// How many jobs had each detail worked out: "council on 310, application type on 120"
function filledSummary(lists) {
  const count = {}
  for (const keys of lists) for (const key of keys || []) count[key] = (count[key] || 0) + 1
  return Object.entries(count).sort((a, b) => b[1] - a[1])
}

function Tile({ label, value, tone = 'gray' }) {
  const tones = { gray: 'bg-gray-50 border-gray-200', green: 'bg-emerald-50 border-emerald-200', amber: 'bg-amber-50 border-amber-200' }
  return (
    <div className={`rounded-lg border px-3 py-2 ${tones[tone]}`}>
      <div className="text-lg font-semibold">{fmt(value)}</div>
      <div className="text-xs text-gray-600">{label}</div>
    </div>
  )
}

export default function ImportJobs({ currentUser, onNavigate }) {
  const [step, setStep] = useState('choose')   // choose | scanning | columns | preview | importing | done
  const [source, setSource] = useState(null)   // folders | file
  const [label, setLabel] = useState('')       // the folder or file the jobs came from
  const [ms, setMs] = useState(null)           // the firm's Microsoft 365 connection
  const [picker, setPicker] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [drafts, setDrafts] = useState([])     // one per folder or row: { code, client, address, ... }
  const [known, setKnown] = useState(new Set())
  const [sheet, setSheet] = useState(null)     // a file waiting for its columns to be confirmed: { headers, body, map }
  const [status, setStatus] = useState('Complete')
  const [includeUnnumbered, setIncludeUnnumbered] = useState(false)
  const [filter, setFilter] = useState('ready')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState(null)
  const [batches, setBatches] = useState([])
  const [undoing, setUndoing] = useState(null)
  const [reloads, setReloads] = useState(0)
  const [people, setPeople] = useState([])     // the firm's planners
  const [activeRecent, setActiveRecent] = useState(false) // bring recently worked folders in as Active
  const [already, setAlready] = useState(0)    // imported jobs that are linked to a folder
  const [refill, setRefill] = useState(null)   // re-reading jobs already imported: { rows, strays, summary }
  const [refillOptions, setRefillOptions] = useState({ complete: false, strays: false })
  const stopRef = useRef(false)
  const skipRef = useRef(false)
  const firm = useFirm()
  const isDirector = currentUser?.role === 'director'
  const companyId = currentUser?.company_id

  useEffect(() => {
    if (!isDirector || !companyId) return
    let cancelled = false
    callGraph('status', { company_id: companyId }).catch(() => ({})).then(res => { if (!cancelled) setMs({ connected: !!res?.connected, jobsFolder: res?.jobsFolder || null }) })
    supabase.from('import_batches').select('*').order('created_at', { ascending: false }).limit(20).then(({ data }) => { if (!cancelled) setBatches(data || []) })
    firmPeople(companyId).then(list => { if (!cancelled) setPeople(list) }, () => {})
    supabase.from('jobs').select('id', { count: 'exact', head: true }).not('import_batch_id', 'is', null).not('onedrive_folder_id', 'is', null)
      .then(({ count }) => { if (!cancelled) setAlready(count || 0) })
    return () => { cancelled = true }
  }, [isDirector, companyId, reloads])

  if (!isDirector) return <div className="bg-white rounded-xl border border-gray-200 p-6 text-center text-sm text-gray-500">Importing jobs is for directors.</div>

  const reset = () => { setStep('choose'); setSource(null); setDrafts([]); setSheet(null); setError(''); setProgress(''); setResult(null); setRefill(null); setActiveRecent(false); setRefillOptions({ complete: false, strays: false }); setPage(0); setFilter('ready'); setReloads(n => n + 1) }

  const toPreview = async (list, from, what, codes) => {
    if (!codes) setProgress('Checking which jobs are already in QPlan...')
    setKnown(codes || await existingCodes())
    setDrafts(list.map((d, i) => ({ ...d, key: i })))
    setSource(from); setLabel(what); setPage(0); setFilter('ready'); setStep('preview'); setProgress('')
  }
  const lookingProgress = (what) => (n, total) => setProgress(`Looking inside each ${what} for more details... ${fmt(n)} of ${fmt(total)}`)

  // ---------- 1. job folders ----------
  const scan = async (folder) => {
    setPicker(false); setError(''); setStep('scanning'); stopRef.current = false; skipRef.current = false
    const stopped = () => stopRef.current
    try {
      setProgress('Reading your job folders...')
      let folders = await scanFolder(folder.driveId, folder.folderId, n => setProgress(`Reading your job folders... ${fmt(n)} found`), stopped)
      // Grouped by year? Then the jobs are one level down.
      if (!stopped() && looksLikeYearFolders(folders.map(f => f.name))) {
        const years = folders; folders = []
        for (const year of years) {
          if (stopped() || folders.length >= MAX_FOLDERS) break
          const inside = await scanFolder(year.driveId || folder.driveId, year.id, n => setProgress(`Your folders are grouped by year. Reading ${year.name}... ${fmt(folders.length + n)} found`), stopped)
          folders.push(...inside)
        }
      }
      if (stopped()) { reset(); return }
      if (folders.length === 0) { setStep('choose'); setError(`No folders were found inside "${folder.name}". Choose the folder that holds your job folders.`); return }
      setProgress('Checking which jobs are already in QPlan...')
      const codes = await existingCodes()
      let list = folders.map(f => ({ ...parseFolderName(f.name), folder: f, created: f.created, from: f.name }))
      // Look inside the folders that are not in QPlan yet, to fill in more than the name gives
      setStep('looking')
      const fresh = list.filter(d => !d.code || !codes.has(d.code.toUpperCase())).map(d => d.folder)
      const inside = await lookInside(fresh, lookingProgress('job folder'), () => stopRef.current || skipRef.current)
      if (stopped()) { reset(); return }
      list = list.map(d => enrichDraft(d, { inside: inside.get(d.folder.id) || null, people }))
      // A folder's own date is often the day the files were moved, not the day the job began
      const dates = settleDates(list.map((d, i) => ({ key: i, code: d.code, created: d.created, firstFile: d.inside?.firstFile })))
      list = list.map((d, i) => (dates.has(i) ? { ...d, created: dates.get(i), createdGuessed: true } : d))
      await toPreview(list, 'folders', folder.path || folder.name, codes)
    } catch (e) {
      setStep('choose'); setError('Could not read the folders: ' + e.message)
    }
  }

  // ---------- 2. a file ----------
  const readFile = async (file) => {
    if (!file) return
    setError(''); setStep('scanning'); setProgress(`Reading ${file.name}...`)
    try {
      let rows
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import('read-excel-file/browser')
        rows = (await readSheet(file)).map(r => r.map(c => (c === null || c === undefined ? '' : c)))
      } else if (/\.xls$/i.test(file.name)) {
        throw new Error('That is an older Excel file (.xls). Open it in Excel and save it as .xlsx or .csv, then choose it again.')
      } else {
        rows = parseCsv(await file.text())
      }
      const { headers, body } = splitHeader(rows)
      if (!headers.length || !body.length) throw new Error('No rows of jobs were found in that file.')
      setSheet({ headers, body, map: guessColumns(headers), name: file.name })
      setStep('columns'); setProgress('')
    } catch (e) {
      setStep('choose'); setProgress(''); setError(e.message || 'That file could not be read.')
    }
  }
  const confirmColumns = async () => {
    if (sheet.map.code === undefined || sheet.map.code === '') { setError('Choose the column that holds the job number.'); return }
    setError(''); setStep('scanning')
    await toPreview(sheet.body.map((row, i) => ({ ...draftFromRow(row, sheet.map), from: `Row ${i + 2}` })).filter(d => d.code || d.client || d.address)
      .map(d => { const { from, ...rest } = d; return { ...enrichDraft(rest, { people }), from } }), 'file', sheet.name)
  }

  // ---------- preview ----------
  const seen = new Set()
  const rows = drafts.map(d => {
    const code = String(d.code || '').toUpperCase()
    let state = 'ready'
    if (!code) state = 'unnumbered'
    else if (known.has(code)) state = 'exists'
    else if (seen.has(code)) state = 'twice'
    if (code) seen.add(code)
    return { ...d, state }
  })
  const counts = { ready: 0, unnumbered: 0, exists: 0, twice: 0 }
  rows.forEach(r => { counts[r.state]++ })
  const willImport = counts.ready + (includeUnnumbered ? counts.unnumbered : 0)
  const shown = rows.filter(r => filter === 'all' || r.state === filter || (filter === 'skipped' && (r.state === 'exists' || r.state === 'twice')))
  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE))
  const pageRows = shown.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE)
  // A detail changed by hand is no longer a guess
  const edit = (key, patch) => setDrafts(prev => prev.map(d => (d.key === key ? { ...d, ...patch, guessed: (d.guessed || []).filter(g => !(g in patch)) } : d)))
  const importing = rows.filter(r => r.state === 'ready' || (includeUnnumbered && r.state === 'unnumbered'))
  const filled = filledSummary(importing.map(r => r.guessed))
  const datesFixed = importing.filter(r => r.createdGuessed).length
  const recentCount = source === 'folders' ? importing.filter(r => recentlyActive(r, RECENT_MONTHS)).length : 0

  // ---------- import ----------
  const runImport = async () => {
    setError(''); setStep('importing'); setProgress('Starting...')
    const { data: batch, error: batchError } = await supabase.from('import_batches')
      .insert({ company_id: companyId, source, label, created_by: currentUser.username }).select('*').single()
    if (batchError || !batch) { setStep('preview'); setError('Could not start the import: ' + (batchError?.message || 'unknown error')); return }

    // Folders with no job number get one of their own: OLD-0001, OLD-0002 ...
    let made = 0
    const taken = new Set([...known, ...rows.map(r => String(r.code || '').toUpperCase())])
    const nextCode = () => { let c; do { made++; c = `OLD-${String(made).padStart(4, '0')}` } while (taken.has(c)); taken.add(c); return c }
    const now = new Date()
    const jobs = importing
      .map(r => jobFromDraft({ ...r, code: r.code || nextCode() }, { companyId, batchId: batch.id, source, username: currentUser.username, now,
        status: status === 'Complete' && activeRecent && recentlyActive(r, RECENT_MONTHS, now) ? 'Active' : status }))

    let saved = 0; const failed = []
    for (let i = 0; i < jobs.length; i += CHUNK) {
      const chunk = jobs.slice(i, i + CHUNK)
      const { error: chunkError } = await supabase.from('jobs').insert(chunk)
      if (!chunkError) saved += chunk.length
      else {
        // One bad row should not sink the other 199: save this lot one at a time
        for (const job of chunk) {
          const { error: rowError } = await supabase.from('jobs').insert(job)
          if (rowError) failed.push({ code: job.code, why: rowError.code === '23505' ? 'That job number is already in QPlan' : rowError.message })
          else saved++
        }
      }
      setProgress(`${fmt(saved)} of ${fmt(jobs.length)} jobs saved`)
    }
    await supabase.from('import_batches').update({ job_count: saved }).eq('id', batch.id)
    setResult({ saved, failed, skipped: rows.length - jobs.length, batchId: batch.id })
    setStep('done'); setProgress('')
  }

  // Take an import back out. A job that has had time or documents put on it since is kept.
  const undo = async (batch) => {
    if (!window.confirm(`Undo this import?\n\n${fmt(batch.job_count)} jobs from "${batch.label || 'the import'}" will be removed from QPlan. Nothing in Microsoft 365 is touched. Any of them with time or documents added since are kept.`)) return
    setUndoing(batch.id); setError('')
    try {
      const ids = []
      for (let from = 0; from < 100000; from += 1000) {
        const { data } = await supabase.from('jobs').select('id').eq('import_batch_id', batch.id).range(from, from + 999)
        if (!data || !data.length) break
        ids.push(...data.map(j => j.id)); if (data.length < 1000) break
      }
      let removed = 0, kept = 0
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100)
        const [{ data: logs }, { data: docs }] = await Promise.all([
          supabase.from('time_logs').select('job_id').in('job_id', chunk),
          supabase.from('documents').select('job_id').in('job_id', chunk),
        ])
        const used = new Set([...(logs || []), ...(docs || [])].map(x => x.job_id))
        const free = chunk.filter(id => !used.has(id)); kept += chunk.length - free.length
        if (free.length) { const { error: delError } = await supabase.from('jobs').delete().in('id', free); if (delError) throw new Error(delError.message); removed += free.length }
      }
      await supabase.from('import_batches').update({ undone_at: new Date().toISOString(), job_count: kept }).eq('id', batch.id)
      setError(''); setResult(null); setStep('choose'); setReloads(n => n + 1)
      setProgress(`${fmt(removed)} jobs removed.${kept ? ` ${fmt(kept)} kept because they have time or documents on them.` : ''}`)
    } catch (e) {
      setError('Could not undo the import: ' + e.message)
    }
    setUndoing(null)
  }

  // ---------- jobs already imported: read each folder again and fill in what is missing ----------
  const checkImported = async () => {
    setError(''); setStep('looking'); stopRef.current = false; skipRef.current = false
    try {
      setProgress('Loading the jobs already imported...')
      const jobs = []
      for (let from = 0; from < 100000; from += 1000) {
        const { data, error: loadError } = await supabase.from('jobs').select(REFILL_COLUMNS)
          .not('import_batch_id', 'is', null).not('onedrive_folder_id', 'is', null).order('code').range(from, from + 999)
        if (loadError) throw new Error(loadError.message)
        jobs.push(...(data || [])); if (!data || data.length < 1000) break
      }
      if (!jobs.length) { setStep('choose'); setProgress('There are no imported jobs linked to a folder.'); return }
      const taken = await existingCodes()
      const inside = await lookInside(jobs.map(j => ({ id: j.onedrive_folder_id, driveId: j.onedrive_drive_id })), lookingProgress('job folder'), () => stopRef.current || skipRef.current)
      if (stopRef.current) { reset(); return }
      const now = new Date()
      const facts = (job) => inside.get(job.onedrive_folder_id) || null
      // When each job was opened, going by the number it will have
      const numbers = jobs.map(job => (/^OLD-\d+$/i.test(job.code || '') ? parseFolderName(job.onedrive_folder_name).code : '') || job.code)
      const firstFiles = jobs.map(job => (facts(job) || []).filter(i => !i.folder && i.modified).map(i => i.modified).sort()[0] || null)
      const dates = settleDates(jobs.map((job, i) => ({ key: i, code: numbers[i], created: job.created_at, firstFile: firstFiles[i] })), now)
      const rows = jobs.map((job, i) => {
        const r = refillPatch(job, { inside: facts(job), people, taken, opened: dates.get(i) || null, now })
        // Nothing saved in the folder for a long time: probably finished
        const stale = job.status === 'Active' && !!r.inside?.lastActivity && !recentlyActive({ inside: r.inside }, RECENT_MONTHS, now)
        return { job, ...r, stale, key: job.id }
      })
      setRefill({
        rows, looked: inside.size,
        folders: commonFolders([...inside.values()]),
      })
      setRefillOptions({ complete: false, strays: false }); setPage(0); setStep('refill'); setProgress('')
    } catch (e) {
      setStep('choose'); setProgress(''); setError('Could not read the folders: ' + e.message)
    }
  }
  const refillRows = refill?.rows || []
  const refillChanging = refillRows.filter(r => Object.keys(r.patch).length > 0)
  const refillStale = refillRows.filter(r => r.stale)
  const refillStrays = refillRows.filter(r => !r.numbered)
  const refillFilled = filledSummary(refillRows.map(r => r.changed))
  const refillWork = refillRows.filter(r => !(refillOptions.strays && !r.numbered) && (Object.keys(r.patch).length > 0 || (refillOptions.complete && r.stale)))

  const applyRefill = async () => {
    setError(''); setStep('importing'); setProgress('Starting...')
    const now = new Date().toISOString()
    let done = 0; const failed = []
    for (let i = 0; i < refillWork.length; i += 8) {
      await Promise.all(refillWork.slice(i, i + 8).map(async (r) => {
        const patch = { ...r.patch }
        if (refillOptions.complete && r.stale) {
          patch.status = 'Complete'
          patch.job_history = [{ text: `Marked Complete: nothing has been saved in its folder for over ${RECENT_MONTHS} months`, time: now }, ...(patch.job_history || (Array.isArray(r.job.job_history) ? r.job.job_history : []))]
        }
        let { error: saveError } = await supabase.from('jobs').update(patch).eq('id', r.job.id)
        if (saveError?.code === '23505' && patch.code) { // that number is taken after all: keep the rest
          const { code: _code, name: _name, ...rest } = patch
          r.patch = rest; ({ error: saveError } = await supabase.from('jobs').update(rest).eq('id', r.job.id))
        }
        if (saveError) failed.push({ code: r.job.code, why: saveError.message }); else done++
      }))
      setProgress(`${fmt(done)} of ${fmt(refillWork.length)} jobs filled in`)
    }
    // Time already logged on a job follows it to its new number
    const renumbered = refillWork.filter(r => r.patch.code)
    for (let i = 0; i < renumbered.length; i += 100) {
      const chunk = renumbered.slice(i, i + 100)
      const { data: logs } = await supabase.from('time_logs').select('job_id').in('job_id', chunk.map(r => r.job.id))
      for (const id of new Set((logs || []).map(l => l.job_id))) {
        const r = chunk.find(x => x.job.id === id)
        await supabase.from('time_logs').update({ job_code: r.patch.code }).eq('job_id', id)
        await supabase.from('active_timers').update({ job_code: r.patch.code }).eq('job_id', id)
      }
    }
    // Folders that are not jobs: taken out again, unless someone has put time or documents on them
    let removed = 0, kept = 0
    if (refillOptions.strays && refillStrays.length) {
      const ids = refillStrays.map(r => r.job.id)
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100)
        const [{ data: logs }, { data: docs }] = await Promise.all([
          supabase.from('time_logs').select('job_id').in('job_id', chunk),
          supabase.from('documents').select('job_id').in('job_id', chunk),
        ])
        const used = new Set([...(logs || []), ...(docs || [])].map(x => x.job_id))
        const free = chunk.filter(id => !used.has(id)); kept += chunk.length - free.length
        if (free.length) { const { error: delError } = await supabase.from('jobs').delete().in('id', free); if (delError) failed.push({ code: 'Removing folders', why: delError.message }); else removed += free.length }
      }
    }
    // Kept with the firm's settings: what was found, so the reading can be tuned to how the firm files things
    try {
      await saveFirm(companyId, { setup: { ...firm.setup, import_summary: { at: now, jobs: refillRows.length, looked: refill.looked, filled: Object.fromEntries(refillFilled), folders: refill.folders } } }, currentUser.username)
      await firm.reload?.()
    } catch { /* the summary is a nicety */ }
    setResult({ refilled: done, failed, removed, kept, completed: refillOptions.complete ? refillStale.length : 0 })
    setStep('done'); setProgress('')
  }

  const card = 'bg-white rounded-xl border border-gray-200 p-4'
  const input = 'w-full px-2 py-1 text-xs border border-gray-200 rounded-md focus:outline-none focus:border-emerald-400 bg-white'

  return (
    <div data-testid="import-page" className="max-w-5xl">
      {picker && (
        <OneDriveFolderPicker currentUser={currentUser} onPick={scan} onClose={() => setPicker(false)}
          title="Which folder holds your job folders?" subtitle={'Browse to the folder with one folder per job inside it, then click "Use this folder".'} />
      )}
      {error && <div data-testid="import-error" className="mb-4 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700">{error}</div>}
      {progress && step === 'choose' && <div className="mb-4 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-xs text-emerald-800">{progress}</div>}

      {step === 'choose' && (
        <>
          <div className="mb-4">
            <div className="text-sm font-semibold">Bring in your old jobs</div>
            <div className="text-xs text-gray-500">Nothing to fill in. QPlan reads what you already have, shows you what it found, and imports it when you say so.</div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div className={card} data-testid="import-folders">
              <div className="text-sm font-semibold mb-1">From your job folders</div>
              <div className="text-xs text-gray-500 mb-3">Best if you keep a folder for each job in OneDrive or SharePoint. Each folder becomes a job, linked to its folder. QPlan reads the job number, client and address from the folder name, then looks at the names of the files inside to fill in the council, application type, lot and planner where it can. It never opens a file. Year folders are handled.</div>
              {ms === null ? <div className="text-xs text-gray-500">Checking Microsoft 365...</div> : !ms.connected ? (
                <>
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-2">Microsoft 365 is not connected yet.</div>
                  <button onClick={() => onNavigate('microsoft')} className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Connect Microsoft 365</button>
                </>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {ms.jobsFolder?.folderId && (
                    <button onClick={() => scan({ driveId: ms.jobsFolder.driveId, folderId: ms.jobsFolder.folderId, name: ms.jobsFolder.name, path: ms.jobsFolder.path })}
                      className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">Read "{ms.jobsFolder.name}"</button>
                  )}
                  <button onClick={() => setPicker(true)} className={`px-3 py-1.5 text-xs rounded-lg font-medium ${ms.jobsFolder?.folderId ? 'border border-gray-200 hover:bg-gray-50' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}>
                    {ms.jobsFolder?.folderId ? 'Choose another folder' : 'Choose the folder'}
                  </button>
                </div>
              )}
            </div>
            <div className={card} data-testid="import-file">
              <div className="text-sm font-semibold mb-1">From a file</div>
              <div className="text-xs text-gray-500 mb-3">Any Excel or CSV list of jobs, such as an export from your old system. The columns can be in any order with any headings. QPlan matches them up and you check the match. A missing council or application type is worked out from the address and description where it can be.</div>
              <label className="inline-block px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium cursor-pointer">
                Choose a file
                <input type="file" data-testid="import-file-input" accept=".csv,.xlsx,.xls,.txt,.tsv" className="hidden" onChange={e => { readFile(e.target.files?.[0]); e.target.value = '' }} />
              </label>
            </div>
          </div>
          {already > 0 && (
            <div className={`${card} mb-4`} data-testid="import-refill-card">
              <div className="text-sm font-semibold mb-1">Jobs already imported</div>
              <div className="text-xs text-gray-500 mb-3">{fmt(already)} imported job{already === 1 ? ' is' : 's are'} linked to a folder. QPlan can read each folder again and fill in what is missing: the job number, council, application type, lot, planner and the date the job was opened. It only fills blanks, and shows you everything first.</div>
              {ms && !ms.connected
                ? <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Microsoft 365 is not connected, so the folders cannot be read.</div>
                : <button onClick={checkImported} data-testid="import-refill-start" className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">Check {fmt(already)} job{already === 1 ? '' : 's'}</button>}
            </div>
          )}
          {batches.length > 0 && (
            <div className={card} data-testid="import-history">
              <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Past imports</div>
              {batches.map(b => (
                <div key={b.id} className="flex flex-wrap items-center gap-3 py-2 border-b border-gray-100 last:border-0">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{fmt(b.job_count)} job{b.job_count === 1 ? '' : 's'} from {b.source === 'folders' ? 'job folders' : 'a file'}{b.label ? `: ${b.label}` : ''}</div>
                    <div className="text-xs text-gray-500">{formatDate(b.created_at)} · {b.created_by || 'Unknown'}{b.undone_at ? ' · undone' : ''}</div>
                  </div>
                  {!b.undone_at && <button onClick={() => undo(b)} disabled={!!undoing} className="px-2.5 py-1 text-xs text-red-600 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50">{undoing === b.id ? 'Undoing...' : 'Undo'}</button>}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {(step === 'scanning' || step === 'looking' || step === 'importing') && (
        <div className={`${card} text-center py-10`} data-testid="import-working">
          <div className="text-sm font-medium mb-1">{step === 'importing' ? 'Saving...' : 'Working...'}</div>
          <div className="text-xs text-gray-500 mb-4">{progress}</div>
          {step === 'looking' && (
            <>
              <div className="text-xs text-gray-500 mb-4 max-w-md mx-auto">QPlan is reading the names of the files in each folder, never what is in them. A thousand folders takes a few minutes. Keep this page open.</div>
              <div className="flex justify-center gap-2">
                <button onClick={() => { skipRef.current = true }} data-testid="import-skip-look" className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Skip the rest and carry on</button>
                <button onClick={() => { stopRef.current = true }} className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Stop</button>
              </div>
            </>
          )}
          {step === 'scanning' && <button onClick={() => { stopRef.current = true }} className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Stop</button>}
          {step === 'importing' && <div className="text-xs text-gray-500">Keep this page open until it finishes.</div>}
        </div>
      )}

      {step === 'columns' && sheet && (
        <div className={card} data-testid="import-columns">
          <div className="text-sm font-semibold mb-1">Check the columns</div>
          <div className="text-xs text-gray-500 mb-3">{sheet.name}: {fmt(sheet.body.length)} rows. QPlan has matched your columns to its own. Change any that are wrong. Leave the rest as "Not in this file".</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
            {IMPORT_FIELDS.map(f => {
              const at = sheet.map[f.key]
              const sample = at === undefined || at === '' ? '' : String(sheet.body.find(r => String(r[at] ?? '').trim())?.[at] ?? '')
              return (
                <div key={f.key}>
                  <label className="text-xs text-gray-600 mb-1 block">{f.label}{f.need ? ' (needed)' : ''}</label>
                  <select value={at === undefined ? '' : at} data-testid={`col-${f.key}`}
                    onChange={e => setSheet(s => { const map = { ...s.map }; if (e.target.value === '') delete map[f.key]; else map[f.key] = Number(e.target.value); return { ...s, map } })}
                    className="w-full px-2 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                    <option value="">Not in this file</option>
                    {sheet.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                  <div className="text-xs text-gray-500 mt-0.5 truncate h-4">{sample && `e.g. ${sample instanceof Date ? sample.toLocaleDateString('en-AU') : sample}`}</div>
                </div>
              )
            })}
          </div>
          <div className="flex gap-2">
            <button onClick={reset} className="px-4 py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Back</button>
            <button onClick={confirmColumns} className="px-4 py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">Looks right, show me the jobs</button>
          </div>
        </div>
      )}

      {step === 'preview' && (
        <div data-testid="import-preview">
          <div className="mb-3">
            <div className="text-sm font-semibold">Here is what QPlan found</div>
            <div className="text-xs text-gray-500">From {source === 'folders' ? 'the job folders in' : 'the file'} "{label}". Nothing is saved until you click Import.</div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
            <Tile label="Ready to import" value={counts.ready} tone="green" />
            <Tile label="Already in QPlan (skipped)" value={counts.exists + counts.twice} />
            <Tile label="No job number found" value={counts.unnumbered} tone={counts.unnumbered ? 'amber' : 'gray'} />
            <Tile label={source === 'folders' ? 'Folders read' : 'Rows read'} value={rows.length} />
          </div>
          <div className={`${card} mb-3`}>
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <label className="text-xs text-gray-600 mb-1 block">Bring them in as</label>
                <select value={status} onChange={e => setStatus(e.target.value)} data-testid="import-status" className="px-2 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                  <option value="Complete">Complete (past jobs)</option><option value="Active">Active (current jobs)</option><option value="Draft">Draft</option>
                </select>
              </div>
              <div className="text-xs text-gray-500 flex-1 min-w-[220px]">
                {status === 'Complete' ? 'Past jobs stay out of the everyday lists and the time tracker. Find one by searching, and reopen it by changing its status.' : 'These will show in the everyday lists straight away.'}
                {source === 'file' && ' A row with its own status keeps it.'}
              </div>
              {counts.unnumbered > 0 && (
                <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                  <input type="checkbox" checked={includeUnnumbered} onChange={e => setIncludeUnnumbered(e.target.checked)} data-testid="import-unnumbered" />
                  Also import the {fmt(counts.unnumbered)} with no job number (they get OLD-0001, OLD-0002...)
                </label>
              )}
            </div>
            {status === 'Complete' && recentCount > 0 && (
              <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer mt-3">
                <input type="checkbox" checked={activeRecent} onChange={e => setActiveRecent(e.target.checked)} data-testid="import-recent-active" />
                Bring the {fmt(recentCount)} worked on in the last {RECENT_MONTHS} months in as Active (current jobs)
              </label>
            )}
            <div className="text-xs text-gray-600 mt-3 pt-3 border-t border-gray-100" data-testid="import-filled">
              {filled.length || datesFixed
                ? <>QPlan worked out more for you: {[...filled.map(([key, n]) => `${GUESS_LABELS[key] || key} on ${fmt(n)}`), ...(datesFixed ? [`date opened on ${fmt(datesFixed)}`] : [])].join(', ')}. Each is marked <span className="px-1 rounded bg-amber-50 border border-amber-300">like this</span> in the list. Check a few before importing.</>
                : 'QPlan could not work out any more than the job number, client and address. The rest can be filled in on each job.'}
            </div>
          </div>
          <div className={`${card} mb-3 !p-0 overflow-hidden`}>
            <div className="flex flex-wrap gap-1 px-3 pt-3">
              {[['ready', `Ready (${fmt(counts.ready)})`], ['unnumbered', `No job number (${fmt(counts.unnumbered)})`], ['skipped', `Skipped (${fmt(counts.exists + counts.twice)})`], ['all', `All (${fmt(rows.length)})`]].map(([id, text]) => (
                <button key={id} onClick={() => { setFilter(id); setPage(0) }} className={`px-2.5 py-1 text-xs rounded-lg ${filter === id ? 'bg-emerald-50 text-emerald-700 font-medium' : 'text-gray-600 hover:bg-gray-50'}`}>{text}</button>
              ))}
            </div>
            <div className="overflow-x-auto">
              <div className="min-w-[760px]">
                <div className="grid grid-cols-[130px_1fr_1.3fr_1.2fr] gap-2 px-3 py-2 text-xs font-medium text-gray-500 border-b border-gray-100">
                  <div>Job number</div><div>Client</div><div>Address</div><div>{source === 'folders' ? 'Folder' : 'From'}</div>
                </div>
                {pageRows.length === 0 && <div className="px-3 py-6 text-center text-xs text-gray-500">Nothing here.</div>}
                {pageRows.map(r => {
                  const mark = (key) => ((r.guessed || []).includes(key) ? '!border-amber-300 bg-amber-50' : '')
                  const hint = (key) => ((r.guessed || []).includes(key) ? 'Worked out by QPlan. Check it.' : undefined)
                  const skipped = r.state === 'exists' || r.state === 'twice'
                  return (
                    <div key={r.key} data-testid="import-row" data-state={r.state} className="border-b border-gray-100 py-1.5">
                      <div className="grid grid-cols-[130px_1fr_1.3fr_1.2fr] gap-2 px-3 items-center">
                        <input value={r.code || ''} onChange={e => edit(r.key, { code: e.target.value.toUpperCase() })} placeholder="None found" aria-label="Job number" className={`${input} font-mono ${skipped ? 'text-gray-400' : ''}`} />
                        <input value={r.client || ''} onChange={e => edit(r.key, { client: e.target.value })} aria-label="Client" className={input} />
                        <input value={r.address || ''} onChange={e => edit(r.key, { address: e.target.value })} aria-label="Address" className={input} />
                        <div className="text-xs text-gray-500 truncate" title={r.from}>
                          {r.state === 'exists' ? <span className="text-gray-600">Already in QPlan · </span> : r.state === 'twice' ? <span className="text-gray-600">Same number as another row · </span> : null}{r.from}
                        </div>
                      </div>
                      {!skipped && (
                        <div className="grid grid-cols-[130px_1fr] gap-2 px-3 mt-1" data-testid="import-details">
                          <div className="text-[11px] text-gray-500 self-center text-right pr-1">{r.created ? `Opened ${String(r.created).slice(0, 4)}` : ''}{r.createdGuessed ? ' (est.)' : ''}</div>
                          <div className="flex flex-wrap gap-1.5">
                            <select value={r.app_type || ''} onChange={e => edit(r.key, { app_type: e.target.value || null })} aria-label="Application type" title={hint('app_type')} data-field="app_type" className={`${input} !w-24 ${mark('app_type')}`}>
                              <option value="">Type</option>{APP_TYPES.map(a => <option key={a.code} value={a.code}>{a.code}</option>)}
                            </select>
                            <select value={COUNCILS.includes(r.council) ? r.council : ''} onChange={e => edit(r.key, { council: e.target.value })} aria-label="Council" title={hint('council')} data-field="council" className={`${input} !w-52 ${mark('council')}`}>
                              <option value="">{r.council && !COUNCILS.includes(r.council) ? r.council : 'Council'}</option>{COUNCILS.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                            <input value={r.lot_reference || ''} onChange={e => edit(r.key, { lot_reference: e.target.value })} placeholder="Lot / plan" aria-label="Lot and plan" title={hint('lot_reference')} data-field="lot_reference" className={`${input} !w-36 ${mark('lot_reference')}`} />
                            <input value={r.proposed_use || ''} onChange={e => edit(r.key, { proposed_use: e.target.value })} placeholder="Proposed use" aria-label="Proposed use" title={hint('proposed_use')} data-field="proposed_use" className={`${input} !w-44 ${mark('proposed_use')}`} />
                            <select value={r.planner || ''} onChange={e => edit(r.key, { planner: e.target.value })} aria-label="Planner" title={hint('planner')} data-field="planner" className={`${input} !w-36 ${mark('planner')}`}>
                              <option value="">Planner</option>
                              {r.planner && !people.some(p => p.username === r.planner) && <option value={r.planner}>{r.planner}</option>}
                              {people.map(p => <option key={p.username} value={p.username}>{p.name}</option>)}
                            </select>
                            {r.inside?.found?.length > 0 && <span className="text-[11px] text-gray-500 self-center" title="Found among the file names in the folder">In the folder: {r.inside.found.join(', ').toLowerCase()}</span>}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-between px-3 py-2 text-xs text-gray-500">
                <span>Showing {fmt(page * PER_PAGE + 1)} to {fmt(Math.min(shown.length, (page + 1) * PER_PAGE))} of {fmt(shown.length)}</span>
                <span className="flex gap-1">
                  <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0} className="px-2 py-1 border border-gray-200 rounded-lg disabled:opacity-40">Previous</button>
                  <button onClick={() => setPage(p => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} className="px-2 py-1 border border-gray-200 rounded-lg disabled:opacity-40">Next</button>
                </span>
              </div>
            )}
          </div>
          <div className="text-xs text-gray-500 mb-3">You can fix anything in the list before importing. What is still blank can be filled in on each job later.</div>
          <div className="flex gap-2">
            <button onClick={reset} className="px-4 py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={runImport} disabled={willImport === 0} data-testid="import-go" className="px-4 py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 font-medium">Import {fmt(willImport)} job{willImport === 1 ? '' : 's'}</button>
          </div>
        </div>
      )}

      {step === 'refill' && refill && (
        <div data-testid="import-refill">
          <div className="mb-3">
            <div className="text-sm font-semibold">Here is what QPlan can fill in</div>
            <div className="text-xs text-gray-500">On the {fmt(refillRows.length)} jobs already imported. Only blanks are filled, plus job numbers the first import left in the address. Nothing is saved until you click the button.</div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
            <Tile label="Jobs with something to fill in" value={refillChanging.length} tone="green" />
            <Tile label="Job numbers found" value={refillRows.filter(r => r.patch.code).length} />
            <Tile label="Folders QPlan could look inside" value={refill.looked} />
            <Tile label="Folders with no job number" value={refillStrays.length} tone={refillStrays.length ? 'amber' : 'gray'} />
          </div>
          <div className={`${card} mb-3`}>
            <div className="text-xs text-gray-600" data-testid="refill-filled">
              {refillFilled.length ? <>Filling in: {refillFilled.map(([what, n]) => `${what} on ${fmt(n)}`).join(', ')}.</> : 'QPlan found nothing more to fill in from these folders.'}
            </div>
            {refill.looked < refillRows.length && <div className="text-xs text-amber-700 mt-2">{fmt(refillRows.length - refill.looked)} folders could not be looked inside (moved, or Microsoft 365 was busy). Those are filled in from the folder name only. Run this again later to pick them up.</div>}
            {refillStale.length > 0 && (
              <label className="flex items-start gap-2 text-xs text-gray-700 cursor-pointer mt-3">
                <input type="checkbox" className="mt-0.5" checked={refillOptions.complete} onChange={e => setRefillOptions(o => ({ ...o, complete: e.target.checked }))} data-testid="refill-complete" />
                <span>Mark the {fmt(refillStale.length)} Active jobs with nothing saved in their folder for over {RECENT_MONTHS} months as Complete. They leave the everyday lists and the time tracker, and are found by searching. Reopen one by changing its status.</span>
              </label>
            )}
            {refillStrays.length > 0 && (
              <label className="flex items-start gap-2 text-xs text-gray-700 cursor-pointer mt-3">
                <input type="checkbox" className="mt-0.5" checked={refillOptions.strays} onChange={e => setRefillOptions(o => ({ ...o, strays: e.target.checked }))} data-testid="refill-strays" />
                <span>Take the {fmt(refillStrays.length)} folders with no job number out of QPlan. They look like client or general folders, not jobs: <span className="text-gray-500">{refillStrays.slice(0, 8).map(r => r.job.onedrive_folder_name).join(', ')}{refillStrays.length > 8 ? ` and ${fmt(refillStrays.length - 8)} more` : ''}</span>. Any with time or documents on them are kept. Nothing in Microsoft 365 is touched.</span>
              </label>
            )}
          </div>
          <div className={`${card} mb-3 !p-0 overflow-hidden`}>
            <div className="overflow-x-auto">
              <div className="min-w-[760px]">
                <div className="grid grid-cols-[1.2fr_110px_1fr_1.6fr] gap-2 px-3 py-2 text-xs font-medium text-gray-500 border-b border-gray-100">
                  <div>Folder</div><div>Job number</div><div>Client and address</div><div>Filled in</div>
                </div>
                {refillChanging.length === 0 && <div className="px-3 py-6 text-center text-xs text-gray-500">Nothing to fill in.</div>}
                {refillChanging.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE).map(r => {
                  const after = { ...r.job, ...r.patch }
                  const details = ['council', 'app_type', 'assessment_level', 'proposed_use', 'lot_reference', 'planner', 'lodgement_date'].filter(k => k in r.patch).map(k => r.patch[k])
                  return (
                    <div key={r.key} data-testid="refill-row" className="grid grid-cols-[1.2fr_110px_1fr_1.6fr] gap-2 px-3 py-1.5 border-b border-gray-50 items-center text-xs">
                      <div className="truncate text-gray-500" title={r.job.onedrive_folder_name}>{r.job.onedrive_folder_name}</div>
                      <div className="font-mono">{r.patch.code ? <><span className="text-gray-400 line-through mr-1">{r.job.code}</span>{r.patch.code}</> : r.job.code}</div>
                      <div className="truncate" title={after.name}>{[after.client_company || [after.client_first_name, after.client_last_name].filter(Boolean).join(' '), after.address].filter(Boolean).join(' · ')}</div>
                      <div className="truncate text-gray-700" title={details.join(' · ')}>{[...details, ...('created_at' in r.patch ? [`opened ${String(r.patch.created_at).slice(0, 4)}`] : [])].join(' · ') || <span className="text-gray-400">job number and address only</span>}</div>
                    </div>
                  )
                })}
              </div>
            </div>
            {refillChanging.length > PER_PAGE && (
              <div className="flex items-center justify-between px-3 py-2 text-xs text-gray-500">
                <span>Showing {fmt(page * PER_PAGE + 1)} to {fmt(Math.min(refillChanging.length, (page + 1) * PER_PAGE))} of {fmt(refillChanging.length)}</span>
                <span className="flex gap-1">
                  <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0} className="px-2 py-1 border border-gray-200 rounded-lg disabled:opacity-40">Previous</button>
                  <button onClick={() => setPage(p => p + 1)} disabled={(page + 1) * PER_PAGE >= refillChanging.length} className="px-2 py-1 border border-gray-200 rounded-lg disabled:opacity-40">Next</button>
                </span>
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={reset} className="px-4 py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={applyRefill} disabled={refillWork.length === 0 && !(refillOptions.strays && refillStrays.length)} data-testid="refill-go" className="px-4 py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 font-medium">
              Fill in {fmt(refillWork.length)} job{refillWork.length === 1 ? '' : 's'}{refillOptions.strays && refillStrays.length ? ` and take out ${fmt(refillStrays.length)}` : ''}
            </button>
          </div>
        </div>
      )}

      {step === 'done' && result && result.refilled !== undefined && (
        <div className={`${card} text-center py-8`} data-testid="refill-done">
          <div className="text-base font-semibold mb-1">{fmt(result.refilled)} job{result.refilled === 1 ? '' : 's'} filled in</div>
          <div className="text-xs text-gray-500 mb-4">
            {result.completed > 0 && `${fmt(result.completed)} marked Complete. `}
            {result.removed > 0 && `${fmt(result.removed)} folders that were not jobs taken out. `}
            {result.kept > 0 && `${fmt(result.kept)} kept because they have time or documents on them. `}
            Each job's history says what was filled in.
          </div>
          {result.failed.length > 0 && (
            <div className="text-left bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 mb-4 max-h-40 overflow-y-auto">
              <div className="font-medium mb-1">{fmt(result.failed.length)} could not be saved:</div>
              {result.failed.slice(0, 50).map((f, n) => <div key={n}>{f.code}: {f.why}</div>)}
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => onNavigate('jobs')} className="px-4 py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">Go to Jobs</button>
            <button onClick={reset} className="px-4 py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Back to importing</button>
          </div>
        </div>
      )}

      {step === 'done' && result && result.refilled === undefined && (
        <div className={`${card} text-center py-8`} data-testid="import-done">
          <div className="text-base font-semibold mb-1">{fmt(result.saved)} job{result.saved === 1 ? '' : 's'} imported</div>
          <div className="text-xs text-gray-500 mb-4">
            {result.skipped > 0 && `${fmt(result.skipped)} skipped. `}
            {status === 'Complete' ? 'They are kept as past jobs. Search for one on the Jobs page or the Dashboard.' : 'They are on the Jobs page now.'}
          </div>
          {result.failed.length > 0 && (
            <div className="text-left bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-800 mb-4 max-h-40 overflow-y-auto">
              <div className="font-medium mb-1">{fmt(result.failed.length)} could not be saved:</div>
              {result.failed.slice(0, 50).map(f => <div key={f.code}>{f.code}: {f.why}</div>)}
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => onNavigate('jobs')} className="px-4 py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-medium">Go to Jobs</button>
            <button onClick={reset} className="px-4 py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Import more</button>
          </div>
        </div>
      )}
    </div>
  )
}
