// supabase/functions/job-import/index.ts
// Reads the names of a firm's job folders from its Microsoft 365, so old jobs can be brought
// into QPlan in one go. Directors only. It reads names and dates only: the folders, and the
// files and sub-folders inside each job folder. It never opens a file, never changes anything
// in Microsoft 365, and creates no jobs: the app shows a preview first and the director confirms.
//
// Actions:
//   scan_folders { drive_id, folder_id, next } -> one page of folders, and where to carry on from
//   look_inside  { folders: [{ id, driveId }] } -> for up to 12 job folders, the names and dates of
//                what is in each one and in its sub-folders, so the job's details can be worked out

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CLIENT_ID = Deno.env.get('OUTLOOK_CLIENT_ID')!
const CLIENT_SECRET = Deno.env.get('OUTLOOK_CLIENT_SECRET')!
const SERVICE_ROLE_KEY = Deno.env.get('SERVICE_ROLE_KEY')!
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
const GRAPH = 'https://graph.microsoft.com/v1.0'

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

// The firm's Microsoft 365 sign-in, refreshed if it is about to run out
async function getValidToken(company_id: string): Promise<string | null> {
  const { data } = await supabase.from('msgraph_tokens').select('*').eq('company_id', company_id).maybeSingle()
  if (!data || !data.access_token) return null
  if (new Date(data.expires_at).getTime() - Date.now() > 5 * 60 * 1000) return data.access_token
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: data.refresh_token, grant_type: 'refresh_token' }),
  })
  const refreshed = await res.json()
  if (!refreshed.access_token) return null
  await supabase.from('msgraph_tokens').update({
    access_token: refreshed.access_token,
    refresh_token: refreshed.refresh_token || data.refresh_token,
    expires_at: new Date(Date.now() + (refreshed.expires_in || 3600) * 1000).toISOString(),
  }).eq('company_id', company_id)
  return refreshed.access_token
}

// Who is calling, from their QPlan sign-in. Never from what the browser sends.
async function getCaller(req: Request) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return null
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data?.user) return null
  const { data: u } = await supabase.from('app_users')
    .select('id, username, role, company_id, is_approved, is_active, is_platform_admin')
    .eq('id', data.user.id).maybeSingle()
  if (!u || !u.is_approved || u.is_active === false) return null
  return u
}

// ---- looking inside job folders ----
const SAFE_ID = /^[A-Za-z0-9!_.\-%]{1,200}$/
const INSIDE_SELECT = 'id,name,folder,file,lastModifiedDateTime,fileSystemInfo,lastModifiedBy,createdBy'
const MAX_LOOK = 12       // job folders per call
const MAX_SUBFOLDERS = 6  // sub-folders read in each job folder
const MAX_ITEMS = 250     // names kept per job folder
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

// Up to 20 Microsoft Graph reads in one request. Returns a Map of request id -> { status, body },
// or { busy: seconds } when Microsoft asks for a pause.
async function graphBatch(token: string, requests: { id: string, url: string }[]) {
  const res = await fetch(`${GRAPH}/$batch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: requests.map(r => ({ id: r.id, method: 'GET', url: r.url })) }),
  })
  if (res.status === 429 || res.status === 503) return { busy: Math.min(60, Number(res.headers.get('Retry-After')) || 10) }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || 'Microsoft 365 did not answer.')
  const out = new Map<string, { status: number, body: any }>()
  for (const r of data.responses || []) out.set(String(r.id), { status: Number(r.status), body: r.body })
  return { out }
}
const childrenUrl = (driveId: string, itemId: string) =>
  `${driveId ? `/drives/${encodeURIComponent(driveId)}` : '/me/drive'}/items/${encodeURIComponent(itemId)}/children?$top=200&$select=${INSIDE_SELECT}`
// One thing in a folder, cut down to what the app needs: its name, its date and who saved it
const slim = (i: any, inFolder?: string) => ({
  name: String(i?.name || '').slice(0, 160),
  folder: !!i?.folder,
  modified: i?.fileSystemInfo?.lastModifiedDateTime || i?.lastModifiedDateTime || null,
  by: i?.lastModifiedBy?.user?.displayName || i?.createdBy?.user?.displayName || null,
  ...(inFolder ? { in: inFolder.slice(0, 80) } : {}),
})

// The names and dates of what is in up to 12 job folders, and one level down in each.
// Returns { inside: { folderId: { items } }, later: [ids to ask for again], wait?: seconds }.
async function lookInside(token: string, folders: any[]) {
  const asked = folders.slice(0, MAX_LOOK)
    .map((f: any) => ({ id: String(f?.id || ''), driveId: String(f?.driveId || '') }))
    .filter((f: any) => SAFE_ID.test(f.id) && (!f.driveId || SAFE_ID.test(f.driveId)))
  const inside: Record<string, any> = {}
  const later: string[] = []
  if (!asked.length) return { inside, later }

  // 1. What is in each job folder
  const first: any = await graphBatch(token, asked.map((f: any, n: number) => ({ id: String(n), url: childrenUrl(f.driveId, f.id) })))
  if ('busy' in first) return { inside, later: asked.map((f: any) => f.id), wait: first.busy }
  const subs: { job: string, driveId: string, id: string, name: string }[] = []
  asked.forEach((f: any, n: number) => {
    const r = first.out.get(String(n))
    if (!r || r.status === 429 || r.status >= 500) { later.push(f.id); return }
    if (r.status !== 200) { inside[f.id] = { missing: true, items: [] }; return }
    const kids = Array.isArray(r.body?.value) ? r.body.value : []
    inside[f.id] = { items: kids.slice(0, MAX_ITEMS).map((k: any) => slim(k)) }
    for (const k of kids.filter((k: any) => !!k.folder && SAFE_ID.test(String(k.id || ''))).slice(0, MAX_SUBFOLDERS)) {
      subs.push({ job: f.id, driveId: f.driveId, id: String(k.id), name: String(k.name || '') })
    }
  })

  // 2. One level down: firms keep the real documents in sub-folders ("Council", "Reports")
  for (let at = 0; at < subs.length; at += 20) {
    const lot = subs.slice(at, at + 20)
    const ask = () => graphBatch(token, lot.map((s, n) => ({ id: String(n), url: childrenUrl(s.driveId, s.id) })))
    let res: any = await ask()
    if ('busy' in res) { await wait(Math.min(res.busy, 8) * 1000); res = await ask() }
    if ('busy' in res) break // what has been read so far is still returned
    lot.forEach((s, n) => {
      const r = res.out.get(String(n))
      if (!r || r.status !== 200 || !inside[s.job]) return
      const room = MAX_ITEMS - inside[s.job].items.length
      if (room > 0) inside[s.job].items.push(...(Array.isArray(r.body?.value) ? r.body.value : []).slice(0, room).map((k: any) => slim(k, s.name)))
    })
  }
  return { inside, later }
}

function cleanPath(parentPath?: string | null, name?: string | null) {
  const base = (parentPath || '').replace(/^\/drives\/[^/]+\/root:?/, '').replace(/^\/drive\/root:?/, '')
  return decodeURIComponent([base.replace(/^\//, ''), name || ''].filter(Boolean).join('/'))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ success: false, error: 'Not found' }, 404)
  try {
    const caller = await getCaller(req)
    if (!caller) return json({ success: false, error: 'Please sign in to QPlan again.' }, 401)
    if (caller.role !== 'director' && caller.is_platform_admin !== true) return json({ success: false, error: 'Only a director can import jobs.' }, 403)
    const action = new URL(req.url).searchParams.get('action')
    const body = await req.json().catch(() => ({}))

    if (action === 'scan_folders') {
      const token = await getValidToken(caller.company_id)
      if (!token) return json({ success: false, connected: false, error: 'Microsoft 365 is not connected.' })

      // Carry on from where the last page stopped. Only ever a Microsoft Graph address.
      let url: string
      const next = typeof body.next === 'string' ? body.next : ''
      if (next) {
        if (!next.startsWith(`${GRAPH}/`)) return json({ success: false, error: 'That page could not be loaded.' }, 400)
        url = next
      } else {
        const drive = body.drive_id ? `/drives/${encodeURIComponent(String(body.drive_id))}` : '/me/drive'
        const where = body.folder_id ? `${drive}/items/${encodeURIComponent(String(body.folder_id))}/children` : `${drive}/root/children`
        url = `${GRAPH}${where}?$top=200&$select=id,name,folder,webUrl,parentReference,createdDateTime,lastModifiedDateTime,fileSystemInfo,createdBy`
      }
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.error) return json({ success: false, error: data?.error?.message || 'Microsoft 365 did not answer.' })

      const folders = (data.value || []).filter((i: any) => !!i.folder).map((i: any) => ({
        id: i.id, name: i.name, childCount: i.folder?.childCount ?? null, webUrl: i.webUrl ?? null,
        driveId: i.parentReference?.driveId ?? null, path: cleanPath(i.parentReference?.path, i.name),
        created: i.createdDateTime ?? null, modified: i.fileSystemInfo?.lastModifiedDateTime ?? i.lastModifiedDateTime ?? null,
        by: i.createdBy?.user?.displayName ?? null,
      }))
      return json({ success: true, folders, next: data['@odata.nextLink'] || null })
    }

    if (action === 'look_inside') {
      const token = await getValidToken(caller.company_id)
      if (!token) return json({ success: false, connected: false, error: 'Microsoft 365 is not connected.' })
      const asked = (Array.isArray(body.folders) ? body.folders : []).slice(0, MAX_LOOK)
      return json({ success: true, ...(await lookInside(token, asked)) })
    }

    return json({ success: false, error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('job-import error', e)
    return json({ success: false, error: 'Something went wrong. Please try again.' }, 500)
  }
})
