import { useState, useEffect } from 'react'
import { SeasonBanner } from './Seasonal'
import SetupChecklist from './SetupChecklist'
import { fetchWorkingJobs, searchArchive } from './jobsQuery'
import { useAutoRefresh } from './useAutoRefresh'
import { supabase } from './supabase'
import { sendIRDeadlineAlert } from './notifications'
import { appTypeBadge, jobListName, jobSearchText } from './jobMeta'
import { businessDaysUntil, calendarDaysUntil, todayBrisbane, stageDayRules } from './businessDays'

const statusBadge = {
  Active: 'bg-emerald-100 text-emerald-700',
  Review: 'bg-amber-100 text-amber-700',
  Draft: 'bg-gray-100 text-gray-600',
  Complete: 'bg-green-100 text-green-700',
}

function isUrgent(dateStr) {
  if (!dateStr) return false
  const date = new Date(dateStr)
  const now = new Date()
  const diff = (date - now) / (1000 * 60 * 60 * 24)
  return diff >= 0 && diff <= 7
}

function isPast(dateStr) {
  if (!dateStr) return false
  return new Date(dateStr) < new Date()
}

function daysUntil(dateStr) {
  if (!dateStr) return null
  const diff = new Date(dateStr) - new Date()
  return Math.ceil(diff / (1000 * 60 * 60 * 24))
}

function formatDateShort(dateStr) {
  if (!dateStr) return '-'
  return new Date(dateStr).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
}

// Time-aware greeting based on Brisbane local time (UTC+10, no DST)
function getTimeGreeting() {
  try {
    const hourStr = new Date().toLocaleString('en-AU', {
      timeZone: 'Australia/Brisbane',
      hour: 'numeric',
      hour12: false,
    })
    const h = parseInt(hourStr, 10)
    if (h >= 5 && h < 12) return 'Good morning'
    if (h >= 12 && h < 17) return 'Good afternoon'
    return 'Good evening'
  } catch {
    return 'Hello'
  }
}

// Start of current week (Monday 00:00 local time)
function getStartOfWeek() {
  const d = new Date()
  const day = d.getDay() // 0 = Sun, 1 = Mon, ... 6 = Sat
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  d.setHours(0, 0, 0, 0)
  return d
}

function formatHours(h) {
  if (!h || h === 0) return '0h'
  if (h % 1 === 0) return `${h}h`
  return `${h.toFixed(1)}h`
}

// Extract all upcoming due dates from a job (within 30 days)
function extractDueDates(job, withinDays = 30) {
  const dates = []
  const today = todayBrisbane()

  const checkDate = (label, dateStr, rules = {}) => {
    if (!dateStr) return
    const diff = calendarDaysUntil(dateStr, today)
    if (diff === null) return
    if (diff >= -1 && diff <= withinDays) {
      dates.push({
        label,
        date: dateStr,
        daysUntil: diff,
        // Business days left: skips weekends, public holidays, the council's show day and 26 Dec to 1 Jan
        businessDays: businessDaysUntil(dateStr, job.council, today, rules),
        jobCode: job.code,
        jobName: jobListName(job),
        planner: job.planner,
        planners: job.planners || (job.planner ? [job.planner] : []),
      })
    }
  }

  // Key dates from job fields
  checkDate('Lodgement', job.lodgement_date)
  checkDate('Decision due', job.decision_due_date)
  checkDate('Confirmation', job.date_confirmation)
  checkDate('IR response', job.date_ir_response)
  checkDate('Referral', job.date_referral)
  checkDate('Public notice start', job.date_public_notice_start)
  checkDate('Public notice end', job.date_public_notice_end, stageDayRules('notification'))
  checkDate('Decision', job.date_decision)

  // DA stage end dates
  if (job.da_stages) {
    const stageLabels = {
      application: 'Application stage',
      referral: 'Referral stage',
      information: 'Information request',
      notification: 'Public notification',
      decision: 'Decision stage',
    }
    for (const [key, label] of Object.entries(stageLabels)) {
      const stage = job.da_stages[key]
      if (stage?.status === 'active' && stage?.endDate) {
        checkDate(label, stage.endDate, stageDayRules(key))
      }
    }
  }

  return dates.sort((a, b) => a.daysUntil - b.daysUntil)
}

// The next date a job has coming up (or has just missed), which is what decides how urgent it is.
// A date long past is left out: an old job brought in from a folder is not "overdue".
function nextDue(job, today = todayBrisbane()) {
  let best = null
  const look = (label, dateStr, rules = {}) => {
    if (!dateStr) return
    const days = calendarDaysUntil(dateStr, today)
    if (days === null || days < -60) return
    if (best === null || days < best.days) best = { days, label, date: dateStr, rules }
  }
  look('Decision due', job.decision_due_date)
  look('IR response', job.date_ir_response)
  look('Referral', job.date_referral)
  look('Public notice ends', job.date_public_notice_end, stageDayRules('notification'))
  look('Decision', job.date_decision)
  if (job.da_stages) {
    const stageLabels = { application: 'Application stage', referral: 'Referral stage', information: 'Information request', notification: 'Public notification', decision: 'Decision stage' }
    for (const [key, label] of Object.entries(stageLabels)) {
      const stage = job.da_stages[key]
      if (stage?.status === 'active' && stage?.endDate) look(label, stage.endDate, stageDayRules(key))
    }
  }
  return best ? { ...best, businessDays: businessDaysUntil(best.date, job.council, today, best.rules) } : null
}
// Most urgent first: overdue, then the nearest date, then jobs with no date (the newest of those first)
function byPriority(a, b) {
  const da = a.due ? a.due.days : Infinity, dbb = b.due ? b.due.days : Infinity
  if (da !== dbb) return da - dbb
  return String(b.job.created_at || '').localeCompare(String(a.job.created_at || ''))
}
const ATTENTION_DAYS = 14 // a date this close (or missed) puts a job under "Needs attention"
const FIRST_ROWS = 8      // rows shown before "Show more"

// The firm's current jobs, a group at a time and most urgent first, so the Dashboard never
// turns into one long list. Directors get a tab for what needs attention and one per planner.
// `groups`: [{ id, label, jobs }]. The first group with anything in it is shown.
function JobGroups({ title, groups, onNavigate, showPlanner = true, emptyText = 'No active jobs.', testId = 'dash-jobs' }) {
  const [picked, setPicked] = useState(null)
  const [rows, setRows] = useState(FIRST_ROWS)
  const today = todayBrisbane()
  const tab = groups.find(g => g.id === picked) || groups.find(g => g.jobs.length > 0) || groups[0]
  const list = (tab?.jobs || []).map(job => ({ job, due: nextDue(job, today) })).sort(byPriority)
  const shown = list.slice(0, rows)
  const choose = (id) => { setPicked(id); setRows(FIRST_ROWS) }
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 mb-4" data-testid={testId}>
      <div className="flex items-center justify-between mb-3 gap-3">
        <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">{title}</div>
        <button onClick={() => onNavigate('jobs')} className="text-xs text-emerald-600 hover:underline flex-shrink-0">All jobs →</button>
      </div>
      {groups.length > 1 && (
        <div className="flex flex-wrap gap-1.5 mb-3" role="tablist" aria-label={title}>
          {groups.map(g => (
            <button key={g.id} role="tab" aria-selected={tab?.id === g.id} data-tab={g.id} onClick={() => choose(g.id)}
              className={`px-2.5 py-1 text-xs rounded-lg border transition-colors ${tab?.id === g.id ? 'bg-emerald-50 border-emerald-300 text-emerald-700 font-medium' : 'border-gray-200 text-gray-600 hover:bg-gray-50'} ${g.jobs.length === 0 ? 'opacity-60' : ''}`}>
              {g.label} <span className={g.tone === 'alert' && g.jobs.length > 0 ? 'ml-0.5 px-1.5 rounded-full bg-amber-100 text-amber-700 font-semibold' : 'ml-0.5 text-gray-500'}>{g.jobs.length.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}
      {list.length === 0 ? (
        <div className="text-xs text-gray-500 py-2">{tab?.empty || emptyText}</div>
      ) : shown.map(({ job, due }) => (
        <div key={job.id} data-testid="dash-job" onClick={() => onNavigate('jobdetail', job)} className="flex items-center gap-2 py-2 border-b border-gray-100 last:border-0 cursor-pointer hover:bg-gray-50 rounded-lg px-1">
          <div className="text-xs font-medium text-emerald-600 w-[72px] flex-shrink-0">{job.code}</div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium truncate">{jobListName(job)}</div>
            {showPlanner && <div className="text-xs text-gray-500 truncate md:hidden">{job.planner || 'No planner yet'}</div>}
          </div>
          {showPlanner && <div className="hidden md:block w-28 flex-shrink-0 text-xs text-gray-600 truncate">{job.planner || <span className="text-gray-400">No planner yet</span>}</div>}
          <div className="hidden sm:block w-12 flex-shrink-0 text-center">{job.app_type && <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${appTypeBadge(job.app_type)}`}>{job.app_type}</span>}</div>
          {job.status !== 'Active' && <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium flex-shrink-0 ${statusBadge[job.status] || 'bg-gray-100 text-gray-600'}`}>{job.status}</span>}
          <div className="flex items-center justify-end gap-1.5 flex-shrink-0 sm:w-48">
            {due ? <><span className="hidden sm:inline text-xs text-gray-500 truncate">{due.label}</span><DueDateBadge daysUntil={due.days} businessDays={due.days >= 0 ? due.businessDays : null} /></> : <span className="hidden sm:inline text-xs text-gray-400">No dates set</span>}
          </div>
        </div>
      ))}
      {list.length > FIRST_ROWS && (
        <div className="flex items-center justify-between pt-2 text-xs text-gray-500">
          <span>Showing {Math.min(rows, list.length).toLocaleString()} of {list.length.toLocaleString()}, most urgent first</span>
          <span className="flex gap-3">
            {rows > FIRST_ROWS && <button onClick={() => setRows(FIRST_ROWS)} className="text-gray-600 hover:underline">Show fewer</button>}
            {rows < list.length && <button onClick={() => setRows(r => r + 20)} data-testid="dash-more" className="text-emerald-600 hover:underline font-medium">Show more</button>}
          </span>
        </div>
      )}
    </div>
  )
}

// Countdown in business days (falls back to calendar days if business days are not supplied)
function DueDateBadge({ daysUntil, businessDays }) {
  const base = 'text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap'
  if (daysUntil < 0) return <span className={`${base} bg-red-100 text-red-700`}>Overdue</span>
  if (daysUntil === 0) return <span className={`${base} bg-red-100 text-red-700`}>Today</span>
  const hasBusiness = businessDays !== null && businessDays !== undefined
  const n = hasBusiness ? businessDays : daysUntil
  const text = hasBusiness ? `${n} bus. day${n === 1 ? '' : 's'}` : `${n}d`
  const title = hasBusiness ? `${n} business day${n === 1 ? '' : 's'} left (${daysUntil} calendar)` : undefined
  const tone = n <= 2 ? 'bg-red-100 text-red-700' : n <= 5 ? 'bg-amber-100 text-amber-700' : n <= 10 ? 'bg-yellow-100 text-yellow-700' : 'bg-gray-100 text-gray-600'
  return <span title={title} className={`${base} ${tone}`}>{text}</span>
}

function StatStrip({ myJobs, planner, onNavigate }) {
  const [weekStats, setWeekStats] = useState({ hours: 0, jobsTouched: 0, loading: true })

  useEffect(() => {
    const fetchStats = async () => {
      if (!planner) { setWeekStats({ hours: 0, jobsTouched: 0, loading: false }); return }
      const monday = getStartOfWeek()
      const { data } = await supabase
        .from('time_logs')
        .select('duration_seconds, job_id, hours')
        .eq('planner', planner)
        .gte('created_at', monday.toISOString())
      if (!data) { setWeekStats({ hours: 0, jobsTouched: 0, loading: false }); return }
      const totalSecs = data.reduce(
        (sum, l) => sum + (l.duration_seconds || Math.round((l.hours || 0) * 3600)),
        0
      )
      const uniqueJobs = new Set(data.map(l => l.job_id).filter(Boolean)).size
      setWeekStats({ hours: totalSecs / 3600, jobsTouched: uniqueJobs, loading: false })
    }
    fetchStats()
  }, [planner])

  const activeJobs = myJobs.length
  const dueIn30 = myJobs.flatMap(j => extractDueDates(j, 30)).length
  const dueIn7 = myJobs.flatMap(j => extractDueDates(j, 7)).length
  const weeklyBudget = 40
  const hoursPct = Math.min(100, (weekStats.hours / weeklyBudget) * 100)
  const overBudget = weekStats.hours > weeklyBudget
  const nearBudget = !overBudget && weekStats.hours > weeklyBudget * 0.85

  return (
    <div data-tour="dash-stats" className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
      {/* Active jobs */}
      <button
        onClick={() => onNavigate('jobs')}
        className="bg-emerald-50 rounded-xl p-3 text-left hover:bg-emerald-100/70 transition-colors group"
      >
        <div className="text-xs text-emerald-700 mb-1">Active jobs</div>
        <div className="text-2xl font-semibold text-emerald-700">{activeJobs}</div>
        <div className="text-xs text-emerald-600/70 mt-0.5 group-hover:underline">View all →</div>
      </button>

      {/* Hours this week */}
      <button
        onClick={() => onNavigate('time')}
        className="bg-blue-50 rounded-xl p-3 text-left hover:bg-blue-100/70 transition-colors"
      >
        <div className="text-xs text-blue-700 mb-1">Hours this week</div>
        <div className="flex items-baseline gap-1">
          <div className="text-2xl font-semibold text-blue-700">{formatHours(weekStats.hours)}</div>
          <div className="text-xs text-blue-600/70">/ {weeklyBudget}h</div>
        </div>
        <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden mt-1.5">
          <div
            className={`h-full rounded-full transition-all ${
              overBudget ? 'bg-red-500' : nearBudget ? 'bg-amber-400' : 'bg-blue-500'
            }`}
            style={{ width: `${hoursPct}%` }}
          />
        </div>
      </button>

      {/* Jobs touched this week */}
      <div className="bg-gray-50 rounded-xl p-3">
        <div className="text-xs text-gray-600 mb-1">Jobs touched</div>
        <div className="text-2xl font-semibold">{weekStats.jobsTouched}</div>
        <div className="text-xs text-gray-500 mt-0.5">This week</div>
      </div>

      {/* Due in 30 days */}
      <button
        onClick={() => onNavigate('jobs')}
        className={`rounded-xl p-3 text-left transition-colors group ${
          dueIn7 > 0
            ? 'bg-red-50 hover:bg-red-100/70'
            : dueIn30 > 0
              ? 'bg-amber-50 hover:bg-amber-100/70'
              : 'bg-gray-50 hover:bg-gray-100'
        }`}
      >
        <div className={`text-xs mb-1 ${dueIn7 > 0 ? 'text-red-700' : dueIn30 > 0 ? 'text-amber-700' : 'text-gray-600'}`}>
          Due in 30 days
        </div>
        <div className={`text-2xl font-semibold ${dueIn7 > 0 ? 'text-red-700' : dueIn30 > 0 ? 'text-amber-700' : ''}`}>
          {dueIn30}
        </div>
        <div className={`text-xs mt-0.5 ${dueIn7 > 0 ? 'text-red-600/70' : dueIn30 > 0 ? 'text-amber-600/70' : 'text-gray-500'} group-hover:underline`}>
          {dueIn7 > 0 ? `${dueIn7} this week →` : dueIn30 > 0 ? 'View →' : 'All clear'}
        </div>
      </button>
    </div>
  )
}

function KeyDatesPanel({ myJobs, allJobs, viewingAs }) {
  // My jobs due dates - only jobs assigned to this user
  const myDueDates = myJobs.flatMap(job => extractDueDates(job, 30))
    .sort((a, b) => a.daysUntil - b.daysUntil)

  // All firm due dates - every active job within 30 days
  const allDueDates = allJobs.flatMap(job => extractDueDates(job, 30))
    .sort((a, b) => a.daysUntil - b.daysUntil)

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
      {/* Left - my jobs */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 bg-gray-50">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">My upcoming deadlines</div>
          <div className="text-xs text-gray-500 mt-0.5">Dates due within 30 days: {viewingAs}</div>
        </div>
        {myDueDates.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-gray-500">No deadlines in the next 30 days.</div>
        ) : myDueDates.map((d, i) => (
          <div key={i} className={`flex items-center gap-3 px-4 py-3 border-b border-gray-100 last:border-0 ${d.daysUntil <= 7 ? 'bg-amber-50/40' : ''}`}>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-xs font-semibold text-emerald-600">{d.jobCode}</span>
                <span className="text-xs text-gray-600 truncate">{d.label}</span>
              </div>
              <div className="text-xs text-gray-500 truncate">{d.jobName}</div>
              <div className="text-xs text-gray-500">{formatDateShort(d.date)}</div>
            </div>
            <DueDateBadge daysUntil={d.daysUntil} businessDays={d.businessDays} />
          </div>
        ))}
      </div>

      {/* Right - all firm jobs */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100 bg-gray-50">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Firm-wide upcoming deadlines</div>
          <div className="text-xs text-gray-500 mt-0.5">All active jobs due within 30 days</div>
        </div>
        {allDueDates.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-gray-500">No firm-wide deadlines in the next 30 days.</div>
        ) : allDueDates.map((d, i) => (
          <div key={i} className={`flex items-center gap-3 px-4 py-3 border-b border-gray-100 last:border-0 ${d.daysUntil <= 7 ? 'bg-amber-50/40' : ''}`}>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-xs font-semibold text-emerald-600">{d.jobCode}</span>
                <span className="text-xs text-gray-600 truncate">{d.label}</span>
              </div>
              <div className="text-xs text-gray-500 truncate">{d.jobName}</div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500">{formatDateShort(d.date)}</span>
                <span className="text-xs text-gray-300">·</span>
                <span className="text-xs text-gray-500">{d.planner}</span>
              </div>
            </div>
            <DueDateBadge daysUntil={d.daysUntil} businessDays={d.businessDays} />
          </div>
        ))}
      </div>
    </div>
  )
}

function JobSearchPanel({ onNavigate, isDirector, jobs }) {
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [plannerFilter, setPlannerFilter] = useState('All')

  // Past jobs brought in by an import are not loaded with the rest. They are looked up as you type.
  const [archive, setArchive] = useState([])
  useEffect(() => {
    const term = search.trim()
    if (term.length < 2) { const clear = setTimeout(() => setArchive([]), 0); return () => clearTimeout(clear) }
    let cancelled = false
    const wait = setTimeout(async () => { const { data } = await searchArchive(term, 50); if (!cancelled) setArchive(data) }, 300)
    return () => { cancelled = true; clearTimeout(wait) }
  }, [search])
  const everything = archive.length ? [...jobs, ...archive.filter(a => !jobs.some(j => j.id === a.id))] : jobs
  const uniquePlanners = [...new Set(jobs.map(j => j.planner).filter(Boolean))].sort()

  const filtered = everything.filter(j => {
    const matchSearch = search === '' || jobSearchText(j).includes(search.toLowerCase().trim())
    const matchType = typeFilter === 'All' || j.app_type === typeFilter
    const matchStatus = statusFilter === 'All' || j.status === statusFilter
    const matchPlanner = plannerFilter === 'All' || j.planner === plannerFilter
    return matchSearch && matchType && matchStatus && matchPlanner
  })

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 mb-4">
      <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Search all jobs, active and past</div>
      <div className="flex flex-col sm:flex-row gap-2 mb-3">
        <input
          type="text"
          placeholder="Search by job code, client, address, planner..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="flex-1 px-3 py-2 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400"
        />
        <div className="flex gap-2">
          <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="flex-1 px-2 py-2 text-xs border border-gray-200 rounded-lg">
            <option>All</option><option>MCU</option><option>ROL</option><option>RAA</option><option>OW</option><option>SPS</option>
          </select>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="flex-1 px-2 py-2 text-xs border border-gray-200 rounded-lg">
            <option>All</option><option>Active</option><option>Review</option><option>Draft</option><option>Complete</option>
          </select>
          {isDirector && (
            <select value={plannerFilter} onChange={e => setPlannerFilter(e.target.value)} className="flex-1 px-2 py-2 text-xs border border-gray-200 rounded-lg">
              <option>All</option>
              {uniquePlanners.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          )}
        </div>
      </div>
      {search || typeFilter !== 'All' || statusFilter !== 'All' || plannerFilter !== 'All' ? (
        <div>
          <div className="text-xs text-gray-500 mb-2">{filtered.length} result{filtered.length !== 1 ? 's' : ''} found</div>
          {filtered.length === 0 ? (
            <div className="text-xs text-gray-500 py-4 text-center">No jobs match your search.</div>
          ) : filtered.map(job => (
            <div key={job.id || job.code} onClick={() => onNavigate('jobdetail', job)} className="flex items-center gap-2 py-2.5 border-b border-gray-100 last:border-0 cursor-pointer hover:bg-gray-50 rounded-lg px-2">
              <div className="text-xs font-medium text-emerald-600 w-16 flex-shrink-0">{job.code}</div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-medium truncate">{jobListName(job)}</div>
                <div className="text-xs text-gray-500 truncate">{[job.lot_reference, job.council].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="hidden sm:block text-xs text-gray-500 w-20 text-right flex-shrink-0">{job.planner || '-'}</div>
              <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium flex-shrink-0 ${appTypeBadge(job.app_type)}`}>{job.app_type}</span>
              <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium flex-shrink-0 ${statusBadge[job.status] || 'bg-gray-100 text-gray-600'}`}>{job.status}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-gray-500 text-center py-2">Type to search across all jobs including past completed jobs</div>
      )}
    </div>
  )
}

function PlannerView({ planner, onNavigate, allJobs }) {
  // My jobs - jobs where this planner is assigned
  const myJobs = allJobs.filter(j =>
    j.status !== 'Complete' &&
    (j.planner === planner || j.planners?.includes(planner))
  )

  const urgentDates = myJobs.flatMap(j => {
    const dates = []
    const checkDate = (label, dateStr) => {
      if (dateStr && isUrgent(dateStr)) dates.push({ job: j.code, label, date: dateStr, name: jobListName(j) })
    }
    checkDate('IR response', j.date_ir_response)
    checkDate('Decision', j.date_decision)
    checkDate('Referral', j.date_referral)
    checkDate('Public notice', j.date_public_notice_start)
    if (j.da_stages) {
      const stageLabels = { application: 'Application stage', referral: 'Referral stage', information: 'Information request', notification: 'Public notification', decision: 'Decision stage' }
      for (const [key, label] of Object.entries(stageLabels)) {
        const stage = j.da_stages[key]
        if (stage?.status === 'active' && stage?.endDate && isUrgent(stage.endDate)) {
          dates.push({ job: j.code, label, date: stage.endDate, name: jobListName(j) })
        }
      }
    }
    return dates
  })

  // Active jobs excluding complete
  const activeAllJobs = allJobs.filter(j => j.status !== 'Complete')

  return (
    <div>
      <div className="mb-4">
        <div className="text-base font-semibold">{getTimeGreeting()}, {planner.split(' ')[0]}</div>
      </div>

      <StatStrip myJobs={myJobs} planner={planner} onNavigate={onNavigate} />

      {urgentDates.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4">
          <div className="text-xs font-semibold text-amber-700 mb-2">Dates due this week</div>
          {urgentDates.map((d, i) => (
            <div key={i} className="flex flex-col sm:flex-row sm:items-center sm:justify-between text-xs py-1 border-b border-amber-100 last:border-0 gap-0.5">
              <span className="text-amber-800 font-medium">{d.job} · {d.name}</span>
              <span className="text-amber-600">{d.label} · {formatDateShort(d.date)}</span>
            </div>
          ))}
        </div>
      )}

      <JobSearchPanel onNavigate={onNavigate} isDirector={false} jobs={allJobs} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
        <div>
          <JobGroups title="My active jobs" testId="dash-my-jobs" onNavigate={onNavigate} showPlanner={false} emptyText="No active jobs assigned."
            groups={[{ id: 'mine', label: 'Mine', jobs: myJobs }]} />
        </div>

        <div className="flex flex-col gap-3">
          <div className="bg-white rounded-xl border border-gray-200 p-4">
            <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">Quick actions</div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => onNavigate('newjob')} className="py-2 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700">+ New job</button>
              <button onClick={() => onNavigate('time')} className="py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Log time</button>
              <button onClick={() => onNavigate('docs')} className="py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Documents</button>
              <button onClick={() => onNavigate('calendar')} className="py-2 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">Calendar</button>
            </div>
          </div>
        </div>
      </div>

      {/* Key dates - two column panel */}
      <KeyDatesPanel myJobs={myJobs} allJobs={activeAllJobs} viewingAs={planner} />
    </div>
  )
}

function DirectorView({ onNavigate, allJobs, viewingAs }) {
  const activeJobs = allJobs.filter(j => j.status !== 'Complete')
  const allPlanners = [...new Set(allJobs.map(j => j.planner).filter(Boolean))]

  const urgentAll = activeJobs.flatMap(j => {
    const dates = []
    const checkDate = (label, dateStr) => {
      if (dateStr && isUrgent(dateStr)) dates.push({ job: j.code, planner: j.planner, label, date: dateStr, name: jobListName(j) })
    }
    checkDate('IR response', j.date_ir_response)
    checkDate('Decision', j.date_decision || j.decision_due_date)
    checkDate('Referral', j.date_referral)
    if (j.da_stages) {
      const stageLabels = { application: 'Application stage', referral: 'Referral stage', information: 'Information request', notification: 'Public notification', decision: 'Decision stage' }
      for (const [key, label] of Object.entries(stageLabels)) {
        const stage = j.da_stages[key]
        if (stage?.status === 'active' && stage?.endDate && isUrgent(stage.endDate)) {
          dates.push({ job: j.code, planner: j.planner, label, date: stage.endDate, name: jobListName(j) })
        }
      }
    }
    return dates
  })

  // The tabs on the Active jobs panel. "Needs attention" is any job with a date in the next two
  // weeks, or just missed. Then the director's own jobs, each planner busiest first, and the
  // jobs nobody has been given yet.
  const today = todayBrisbane()
  const onJob = (j, p) => j.planner === p || (Array.isArray(j.planners) && j.planners.includes(p))
  const people = [...new Set(activeJobs.flatMap(j => [j.planner, ...(Array.isArray(j.planners) ? j.planners : [])]).filter(Boolean))]
    .map(p => ({ p, jobs: activeJobs.filter(j => onJob(j, p)) }))
    .sort((a, b) => (a.p === viewingAs ? -1 : b.p === viewingAs ? 1 : b.jobs.length - a.jobs.length || a.p.localeCompare(b.p)))
  const unassigned = activeJobs.filter(j => !j.planner && !(Array.isArray(j.planners) && j.planners.length))
  const jobTabs = [
    { id: 'attention', label: 'Needs attention', tone: 'alert', empty: 'Nothing is due in the next two weeks.', jobs: activeJobs.filter(j => { const d = nextDue(j, today); return !!d && d.days <= ATTENTION_DAYS }) },
    ...people.map(({ p, jobs }) => ({ id: `planner:${p}`, label: p === viewingAs ? 'Mine' : p, jobs })),
    ...(unassigned.length ? [{ id: 'unassigned', label: 'No planner yet', jobs: unassigned }] : []),
  ]

  // My jobs as director (for left column of key dates)
  const myJobs = allJobs.filter(j =>
    j.status !== 'Complete' &&
    (j.planner === viewingAs || j.planners?.includes(viewingAs))
  )

  return (
    <div>
      <div className="mb-4">
        <div className="text-base font-semibold">Director overview</div>
        <div className="text-xs text-gray-500 mt-0.5">{activeJobs.length} active jobs · {allPlanners.length} planners · {urgentAll.length} dates due this week</div>
      </div>

      <div data-tour="dash-stats" className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3 mb-4">
        <div className="bg-gray-50 rounded-lg p-3"><div className="text-xs text-gray-500 mb-1">Active jobs</div><div className="text-xl font-semibold">{activeJobs.length}</div></div>
        <div className="bg-gray-50 rounded-lg p-3"><div className="text-xs text-gray-500 mb-1">Total jobs</div><div className="text-xl font-semibold">{allJobs.length}</div></div>
        <div className="bg-emerald-50 rounded-lg p-3"><div className="text-xs text-emerald-600 mb-1">Planners</div><div className="text-xl font-semibold text-emerald-600">{allPlanners.length}</div></div>
        <div className="bg-amber-50 rounded-lg p-3"><div className="text-xs text-amber-600 mb-1">Due this week</div><div className="text-xl font-semibold text-amber-600">{urgentAll.length}</div></div>
        <div className="bg-red-50 rounded-lg p-3 col-span-2 sm:col-span-1"><div className="text-xs text-red-400 mb-1">Due in 30 days</div><div className="text-xl font-semibold text-red-600">{activeJobs.flatMap(j => extractDueDates(j, 30)).length}</div></div>
      </div>

      <JobSearchPanel onNavigate={onNavigate} isDirector={true} jobs={allJobs} />

      {urgentAll.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4">
          <div className="text-xs font-semibold text-amber-700 mb-2">Firm-wide dates due this week</div>
          {urgentAll.map((d, i) => (
            <div key={i} className="flex flex-col sm:flex-row sm:items-center sm:justify-between text-xs py-1 border-b border-amber-100 last:border-0 gap-0.5">
              <span className="text-amber-800 font-medium">{d.job} · {d.name}</span>
              <span className="text-amber-600">{d.planner} · {d.label} · {formatDateShort(d.date)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Current jobs: what needs attention first, then a tab for each planner */}
      <JobGroups title="Active jobs" onNavigate={onNavigate} groups={jobTabs} />

      {/* Key dates - two column panel */}
      <KeyDatesPanel myJobs={myJobs} allJobs={activeJobs} viewingAs={viewingAs} />
    </div>
  )
}

export default function Dashboard({ onNavigate, currentUser }) {
  // No switch to choose a view: directors get the firm-wide view, everyone else gets their own.
  const isDirector = currentUser?.role === 'director'
  const me = currentUser?.username || ''
  const [allJobs, setAllJobs] = useState([])
  const [loadingJobs, setLoadingJobs] = useState(true)

  useEffect(() => {
    const fetchJobs = async () => {
      setLoadingJobs(true)
      const { data } = await fetchWorkingJobs('*')
      if (data) setAllJobs(data)
      setLoadingJobs(false)
    }
    fetchJobs()
  }, [])
  // The numbers and lists keep themselves up to date
  useAutoRefresh(async () => { const { data } = await fetchWorkingJobs('*'); if (data) setAllJobs(data) })

  if (loadingJobs) {
    return <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-xs text-gray-500">Loading dashboard...</div>
  }
  return (
    <>
      <SeasonBanner />
      {isDirector && <SetupChecklist currentUser={currentUser} onNavigate={onNavigate} />}
      {isDirector
        ? <DirectorView onNavigate={onNavigate} allJobs={allJobs} viewingAs={me} />
        : <PlannerView planner={me} onNavigate={onNavigate} allJobs={allJobs} />}
    </>
  )
}
