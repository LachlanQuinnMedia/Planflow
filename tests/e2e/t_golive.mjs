// What had to be true before a whole firm could use QPlan for every new job:
// only directors delete jobs and touch Xero, job numbers carry on in the firm's own style,
// and passwords from before the security upgrade are replaced.
import { open, db, ME, authState, msState } from './harness.mjs'
import assert from 'node:assert/strict'
import { nextJobNumber, jobNumberFormat, highestJobNumber } from '../../src/newJobHelp.js'
import { parseFolderName } from '../../src/importParse.js'
import { enrichDraft, settleDates, refillPatch, codeYear, councilFromAddress, readLot, guessAppType, GUESS_COUNCILS } from '../../src/importGuess.js'
import { COUNCILS } from '../../src/councils.js'

const asStaff = () => Object.assign(ME, { role: 'employee', id: 'u-todd', username: 'Todd Grubb' })
const asDirector = () => Object.assign(ME, { role: 'director', id: 'u-quinn', username: 'Lachlan Quinn' })
const bodyText = (page) => page.evaluate(() => document.body.innerText)
const year = new Date().getFullYear(), yy = String(year).slice(2)

// ---------- 0. The working-out, on its own
{
  // job numbers, both styles
  assert.equal(nextJobNumber(['2026-003', '2026-011', '2025-400'], {}, 2026), '2026-012')
  assert.equal(nextJobNumber(['2026-003'], { job_numbers: { year: 2026, next: 45 } }, 2026), '2026-045')
  assert.equal(nextJobNumber(['2026-090'], { job_numbers: { year: 2026, next: 45 } }, 2026), '2026-091', 'never goes back over a number already used')
  assert.equal(nextJobNumber(['2026-090'], { job_numbers: { year: 2025, next: 45 } }, 2026), '2026-091', 'last year\'s starting number is not this year\'s')
  assert.equal(nextJobNumber([], {}, 2027), '2027-001', 'starts again each January')
  const hpc = ['26454', '26855', '25665', '21288', 'OLD-0003', '2026-001', '2026-003']
  assert.equal(jobNumberFormat({}, hpc), 'YYNNN', 'goes by how most of the firm\'s jobs are numbered')
  assert.equal(highestJobNumber(hpc, 2026, 'YYNNN'), 855)
  assert.equal(nextJobNumber(hpc, {}, 2026), '26856'); assert.equal(nextJobNumber(hpc, {}, 2027), '27001')
  assert.equal(nextJobNumber(hpc, { job_numbers: { format: 'YYYY-NNN' } }, 2026), '2026-004', 'the firm\'s own choice wins')
  assert.equal(nextJobNumber(['2026-001'], { job_numbers: { format: 'YYNNN', year: 2026, next: 856 } }, 2026), '26856')
  // folder names, as HPC writes them
  const p = (n) => { const r = parseFolderName(n); return [r.code, r.client, r.address] }
  assert.deepEqual(p('Isaacs_Kootingal 26454'), ['26454', 'Isaacs', 'Kootingal'])
  assert.deepEqual(p('Hastings Deering - Industroplex (road crossing) 25509'), ['25509', 'Hastings Deering', 'Industroplex (road crossing)'])
  assert.deepEqual(p('Terra Homes-Wembley 22176'), ['22176', 'Terra Homes', 'Wembley'])
  assert.deepEqual(p('Debret_Fleming 23096 (No.47)'), ['23096', 'Debret', 'Fleming (No.47)'])
  assert.deepEqual(p('Charter Hall'), ['', 'Charter Hall', ''])
  assert.deepEqual(p('45 Ocean Parade, Southport 4215'), ['', '', '45 Ocean Parade, Southport 4215'], 'a postcode is not a job number')
  assert.deepEqual(p('2023-041 Smith - 12 Example St, Southport'), ['2023-041', 'Smith', '12 Example St, Southport'])
  // HPC's own shorthand: a note in brackets after the street says what the job is
  const e = (n) => { const d = enrichDraft({ ...parseFolderName(n), from: n }); return [d.address, d.app_type || null, d.proposed_use || null] }
  assert.deepEqual(e('Hastings Deering - Industroplex (road crossing) 25509'), ['Industroplex', null, 'Road crossing'])
  assert.deepEqual(e('Hamilton_Samuels (OPW) 23498'), ['Samuels', 'OW', null]); assert.deepEqual(e('Brydon_Vantage (MIN) 23521'), ['Vantage', 'MC', null])
  assert.deepEqual(e('Symcorp_Yunga 24318 (Minor change)'), ['Yunga', 'MC', null]); assert.deepEqual(e('Andres Bone_Karragata (sub) 21406'), ['Karragata', 'ROL', 'Subdivision'])
  assert.deepEqual(e('Debret_Fleming 23096 (No.47)'), ['Fleming (No.47)', null, null], 'a house number in brackets stays with the street')
  assert.deepEqual(e('Nurse_Advice 25395'), ['', null, 'Advice']); assert.deepEqual(e('Goris_Poinsettia ROL 25415'), ['Poinsettia', 'ROL', null])
  // councils: only names QPlan knows, and never from a street that shares a suburb's name
  for (const c of GUESS_COUNCILS) assert.ok(COUNCILS.includes(c), 'a council the guesses use is on QPlan\'s list: ' + c)
  assert.equal(councilFromAddress('12 Bay Street, Southport QLD 4215'), 'City of Gold Coast')
  assert.equal(councilFromAddress('5 Southport Avenue, Tamborine Mountain'), 'Scenic Rim Regional Council')
  assert.equal(councilFromAddress('12 Labrador Street'), null); assert.equal(councilFromAddress('Kootingal'), null)
  assert.equal(readLot('Planning report Lot 12 on SP304455'), 'Lot 12 SP304455'); assert.equal(readLot('Lots 1-3 RP12345'), 'Lots 1-3 RP12345'); assert.equal(readLot('Level 4 plan'), null)
  assert.equal(guessAppType('MCU and ROL report'), 'CDM'); assert.equal(guessAppType('opw drawings'), 'OW'); assert.equal(guessAppType('letter to owner'), null)
  // a guess only fills a blank
  const kept = enrichDraft({ code: '1', client: 'A', address: '1 Bay St, Southport', council: 'Logan City Council', from: 'x' })
  assert.equal(kept.council, 'Logan City Council'); assert.ok(!kept.guessed.includes('council'))
  // dates: a job whose folder is dated in the wrong year sits between its numbered neighbours
  assert.equal(codeYear('26454'), 2026); assert.equal(codeYear('2023-041'), 2023); assert.equal(codeYear('OLD-0001'), null)
  const dates = settleDates([{ key: 'a', code: '21100', created: '2021-03-01T00:00:00Z' }, { key: 'b', code: '21200', created: '2025-11-17T00:00:00Z' }, { key: 'c', code: '21300', created: '2021-09-01T00:00:00Z' }], new Date('2026-12-01T00:00:00Z'))
  assert.deepEqual([...dates.keys()], ['b']); assert.ok(dates.get('b') > '2021-03-01' && dates.get('b') < '2021-09-01', dates.get('b'))
  // a job already in QPlan: nothing a person typed is replaced
  const mine = refillPatch({ code: 'OLD-0009', name: 'My own name', client_type: 'company', client_company: 'Lantrak', address: '12 Linkfield Road', council: 'City of Moreton Bay', onedrive_folder_name: 'Lantrak_Linkfield 25122', created_at: '2025-03-14T00:00:00Z' }, { taken: new Set() })
  assert.deepEqual(Object.keys(mine.patch).sort(), ['code', 'job_history'])
  assert.equal(refillPatch({ code: 'OLD-0009', onedrive_folder_name: 'Lantrak_Linkfield 25122', created_at: '2025-03-14T00:00:00Z' }, { taken: new Set(['25122']) }).patch.code, undefined, 'a number already used is not handed out twice')
  console.log('0 job numbers in both styles, HPC folder names, councils, lots, dates and the only-fill-blanks rule: ok')
}

// ---------- 1. Staff cannot delete a job or change Xero. Directors can.
{
  asStaff()
  const { browser, page, errors } = await open('/')
  await page.waitForSelector('[data-tour=dash-stats]'); await page.locator('[data-tour=nav-jobs]').click(); await page.waitForSelector('[data-tour=jobs-first]:visible')
  assert.equal(await page.getByTestId('job-delete').count(), 0, 'staff see no delete button')
  assert.ok(!(await bodyText(page)).includes('Push to Xero'), 'staff see no Push to Xero button')
  // ...and going round the page gets nowhere: the database refuses
  const before = db.jobs.length
  const status = await page.evaluate(async () => {
    const key = Object.keys(localStorage).find(k => k.endsWith('-auth-token')); const token = JSON.parse(localStorage.getItem(key)).access_token
    const r = await fetch('https://sltaaiumviyzgdsdkkbe.supabase.co/rest/v1/jobs?id=eq.j1', { method: 'DELETE', headers: { apikey: 'x', Authorization: `Bearer ${token}` } }); return r.status
  })
  assert.ok(status < 500); assert.equal(db.jobs.length, before, 'a staff member\'s delete removes nothing'); assert.equal((authState.refusedDeletes || []).length, 1)
  await page.locator('[data-tour=nav-xero]').click(); await page.waitForSelector('[data-tour=xero-main]')
  const xero = await bodyText(page)
  assert.ok(xero.includes('Connected to Xero') && !xero.includes('Disconnect') && !xero.includes('Push Invoice'), 'staff can look at Xero but not disconnect it or push an invoice')
  const refused = await page.evaluate(async () => {
    const key = Object.keys(localStorage).find(k => k.endsWith('-auth-token')); const token = JSON.parse(localStorage.getItem(key)).access_token
    const call = (action) => fetch(`https://sltaaiumviyzgdsdkkbe.supabase.co/functions/v1/xero-auth?action=${action}`, { method: 'POST', headers: { apikey: 'x', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.status)
    return [await call('disconnect'), await call('create_invoice'), await call('invoices')]
  })
  assert.deepEqual(refused, [403, 403, 200])
  console.log('1 staff: no delete, no Push to Xero, no Disconnect, and the server refuses all three', errors); assert.deepEqual(errors, [])
  await browser.close(); asDirector()

  const d = await open('/')
  await d.page.waitForSelector('[data-tour=dash-stats]'); await d.page.locator('[data-tour=nav-jobs]').click(); await d.page.waitForSelector('[data-tour=jobs-first]:visible')
  assert.equal(await d.page.locator('[data-testid=job-delete]:visible').count(), db.jobs.filter(j => !j.import_batch_id).length, 'a director has a delete button on every job')
  assert.ok((await bodyText(d.page)).includes('Push to Xero'))
  await d.page.locator('[data-tour=nav-xero]').click(); await d.page.waitForSelector('[data-tour=xero-main]')
  assert.ok((await bodyText(d.page)).includes('Disconnect') && (await bodyText(d.page)).includes('Push Invoice'))
  console.log('1 director: delete, Push to Xero and Disconnect are all there', d.errors); assert.deepEqual(d.errors, [])
  await d.browser.close()
}

// ---------- 2. Job numbers: the firm's own style, carrying on from where it is up to
{
  const fs = db.firm_settings.find(f => f.company_id === ME.company_id); const keepSetup = JSON.parse(JSON.stringify(fs.setup || {}))
  const { browser, page, errors } = await open('/')
  await page.waitForSelector('[data-tour=dash-stats]'); await page.locator('[data-tour=nav-firm]').click(); await page.waitForSelector('[data-testid=job-numbers-card]')
  const top = Math.max(...db.jobs.map(j => (String(j.code).match(new RegExp(`^${year}-(\\d+)$`)) || [0, 0])[1]).map(Number))
  const shown = () => page.getByTestId('next-job-number').innerText()
  await page.waitForFunction((want) => document.querySelector('[data-testid=next-job-number]')?.innerText === want, `${year}-${String(top + 1).padStart(3, '0')}`)
  await page.getByTestId('job-number-input').fill('45'); await page.getByTestId('job-number-save').click()
  await page.waitForFunction((want) => document.querySelector('[data-testid=next-job-number]')?.innerText === want, `${year}-045`)
  assert.deepEqual(db.firm_settings.find(f => f.company_id === ME.company_id).setup.job_numbers, { format: 'YYYY-NNN', year, next: 45 })
  // HPC writes 26045, not 2026-045
  await page.getByTestId('job-format-YYNNN').click()
  await page.waitForFunction((want) => document.querySelector('[data-testid=next-job-number]')?.innerText === want, `${yy}045`)
  assert.equal(await shown(), `${yy}045`)
  assert.equal(db.firm_settings.find(f => f.company_id === ME.company_id).setup.job_numbers.format, 'YYNNN')
  assert.equal(nextJobNumber(db.jobs.map(j => j.code), db.firm_settings.find(f => f.company_id === ME.company_id).setup, year), `${yy}045`, 'New Job hands out the same number')
  console.log('2 job numbers: next number shown, carried on from 45, switched to the two-digit-year style', errors); assert.deepEqual(errors, [])
  await browser.close(); fs.setup = keepSetup
}

// ---------- 3. A password from before the security upgrade has to be replaced, once, before anything else
{
  authState.mustChange = true
  const keepPassword = authState.password
  const { browser, page, errors } = await open('/', { tour: true })
  await page.waitForSelector('[data-testid=change-password][data-forced=yes]')
  const box = page.getByTestId('change-password')
  assert.ok((await box.innerText()).includes('Please choose a new password')); assert.equal(await box.getByRole('button', { name: 'Cancel' }).count(), 0, 'it cannot be put off')
  assert.equal(await box.getByRole('button', { name: 'Log out' }).count(), 1)
  await page.waitForTimeout(1500); assert.equal(await page.getByTestId('tour').count(), 0, 'the tutorial waits until the password is done')
  await page.keyboard.press('Escape'); assert.equal(await page.getByTestId('change-password').count(), 1)
  await box.locator('#cp-current').fill('wrong'); await box.locator('#cp-new').fill('Brand-New-Pass-9'); await box.locator('#cp-again').fill('Brand-New-Pass-9')
  await box.getByRole('button', { name: 'Save new password' }).click(); await page.waitForSelector('[data-testid=cp-error]')
  await box.locator('#cp-current').fill(keepPassword); await box.getByRole('button', { name: 'Save new password' }).click()
  await page.waitForFunction(() => !document.querySelector('[data-testid=change-password]'))
  assert.deepEqual(authState.changed.slice(-1), ['Brand-New-Pass-9']); assert.equal(authState.mustChange, false)
  await page.waitForSelector('[data-testid=tour]', { timeout: 8000 }) // now the tutorial
  console.log('3 old password: must be replaced first, cannot be dismissed, then the tutorial starts', errors); assert.deepEqual(errors, [])
  await browser.close()
  // not asked again
  const again = await open('/'); await again.page.waitForSelector('[data-tour=dash-stats]'); await again.page.waitForTimeout(600)
  assert.equal(await again.page.getByTestId('change-password').count(), 0)
  // and the ordinary Change password still has its Cancel
  await again.page.getByTestId('open-change-password').click(); await again.page.waitForSelector('[data-testid=change-password][data-forced=no]')
  assert.equal(await again.page.getByTestId('change-password').getByRole('button', { name: 'Cancel' }).count(), 1)
  console.log('3 not asked a second time; Change password is unchanged', again.errors); assert.deepEqual(again.errors, [])
  await again.browser.close(); authState.password = keepPassword
}

// ---------- 4. The Dashboard never turns into one long list: grouped, most urgent first
{
  const keep = db.jobs
  const soon = (n) => { const d = new Date(Date.now() + n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const job = (n, extra = {}) => ({ id: `dj-${n}`, company_id: ME.company_id, code: `26${String(n).padStart(3, '0')}`, name: `Client ${n} - Street ${n} 26${String(n).padStart(3, '0')}`, client_type: 'individual', client_last_name: `Client ${n}`, address: `Street ${n}`,
    status: 'Active', planner: null, planners: [], created_at: `2026-0${(n % 9) + 1}-10T01:00:00Z`, ...extra })
  db.jobs = [
    ...Array.from({ length: 60 }, (_, i) => job(i + 1)),                                                             // nobody on them yet, as after an import
    ...Array.from({ length: 12 }, (_, i) => job(100 + i, { planner: 'Todd Grubb', planners: ['Todd Grubb'] })),
    ...Array.from({ length: 5 }, (_, i) => job(200 + i, { planner: 'Lachlan Quinn', planners: ['Lachlan Quinn'] })),
    job(300, { planner: 'Todd Grubb', planners: ['Todd Grubb'], decision_due_date: soon(9) }),
    job(301, { planner: 'Clare Harvey', planners: ['Clare Harvey', 'Todd Grubb'], date_ir_response: soon(2) }),
    job(302, { planner: 'Lachlan Quinn', planners: ['Lachlan Quinn'], decision_due_date: soon(-3) }),             // just missed
    job(303, { planner: 'Todd Grubb', planners: ['Todd Grubb'], decision_due_date: soon(40) }),                    // not close enough to need attention
    job(304, { decision_due_date: soon(-400) }),                                                                     // an old imported job: not "overdue"
  ]
  const { browser, page, errors } = await open('/')
  await page.waitForSelector('[data-testid=dash-jobs]')
  const panel = page.getByTestId('dash-jobs')
  const tabs = await panel.locator('[role=tab]').allInnerTexts()
  assert.deepEqual(tabs.map(t => t.replace(/\s+/g, ' ').trim()), ['Needs attention 3', 'Mine 6', 'Todd Grubb 15', 'Clare Harvey 1', 'No planner yet 61'], 'a tab for what needs attention, the director\'s own, each planner busiest first, and the unassigned')
  const codes = () => panel.locator('[data-testid=dash-job]').evaluateAll(rows => rows.map(r => r.firstElementChild.innerText.trim()))
  assert.deepEqual(await codes(), ['26302', '26301', '26300'], 'what needs attention opens first: the missed date, then the nearest')
  assert.ok((await panel.innerText()).includes('Overdue') && (await panel.innerText()).includes('IR response'))
  await panel.locator('[data-tab="planner:Todd Grubb"]').click()
  const todd = await codes()
  assert.equal(todd.length, 8, 'a long group shows its first eight'); assert.deepEqual(todd.slice(0, 3), ['26301', '26300', '26303'], 'dated jobs first, soonest at the top (a job shared with Todd counts as his too)')
  assert.ok((await panel.innerText()).includes('Showing 8 of 15, most urgent first'))
  await page.getByTestId('dash-more').click(); assert.equal((await codes()).length, 15)
  await panel.locator('[data-tab=unassigned]').click()
  assert.equal((await codes()).length, 8); assert.ok(!(await panel.innerText()).includes('Overdue'), 'a date from long ago does not make an old job overdue')
  assert.ok(await page.locator('[data-testid=dash-job]').count() <= 8, 'the Dashboard holds a handful of rows, not every job in the firm')
  assert.ok(await page.evaluate(() => document.querySelector('.qp-scroll, [data-tour=page]').scrollHeight) < 2600, 'no long scroll')
  await panel.locator('[data-testid=dash-job]').first().click(); await page.waitForSelector('[data-tour=job-tabs]')
  console.log('4 director dashboard: grouped tabs, urgent first, eight rows at a time', errors); assert.deepEqual(errors, [])
  await browser.close()
  // staff: their own jobs only, same order
  asStaff()
  const s = await open('/'); await s.page.waitForSelector('[data-testid=dash-my-jobs]')
  const mine = await s.page.getByTestId('dash-my-jobs').locator('[data-testid=dash-job]').evaluateAll(rows => rows.map(r => r.firstElementChild.innerText.trim()))
  assert.equal(mine.length, 8); assert.deepEqual(mine.slice(0, 3), ['26301', '26300', '26303'])
  assert.equal(await s.page.getByTestId('dash-jobs').count(), 0)
  // a phone: the same handful of rows, nothing wider than the screen
  const ph = await open('/', { viewport: { width: 390, height: 844 } }); await ph.page.waitForSelector('[data-testid=dash-my-jobs]')
  assert.ok(await ph.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  console.log('4 staff dashboard: my jobs, urgent first, capped; fits a phone', s.errors, ph.errors); assert.deepEqual(s.errors, []); assert.deepEqual(ph.errors, [])
  await s.browser.close(); await ph.browser.close(); asDirector(); db.jobs = keep
}

// ---------- 5. Edit opens Word, Excel and PowerPoint on the computer, not in a browser tab
{
  msState.moreFiles = [
    { id: 'w1', name: '23037 Town Planning Brief.docx', isFolder: false, size: 113000, webUrl: 'https://example.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=1', driveId: 'd2', path: 'Current Projects/Smith & Co_Bay 26001/23037 Town Planning Brief.docx' },
    { id: 'p1', name: 'Decision Notice.pdf', isFolder: false, size: 550000, webUrl: 'https://example.sharepoint.com/dn.pdf', driveId: 'd2', path: 'Current Projects/Decision Notice.pdf' },
  ]
  const { browser, page, errors } = await open('/')
  await page.waitForSelector('[data-tour=dash-stats]'); await page.locator('[data-tour=nav-docs]').click()
  await page.getByRole('button', { name: 'OneDrive · Microsoft 365' }).click(); await page.waitForSelector('text=23037 Town Planning Brief.docx')
  await page.locator('text=23037 Town Planning Brief.docx').click(); await page.waitForSelector('[data-testid=doc-open-desktop]')
  const word = page.getByTestId('doc-open-desktop').first()
  assert.equal((await word.innerText()).trim(), 'Edit in Word')
  assert.equal(await word.getAttribute('href'), 'ms-word:ofe|u|https://example.sharepoint.com/sites/HPC/Shared%20Documents/Current%20Projects/Smith%20%26%20Co_Bay%2026001/23037%20Town%20Planning%20Brief.docx', 'the file\'s own address, opened for editing in Word')
  assert.equal(await word.getAttribute('target'), null, 'no new browser tab')
  assert.equal(await page.getByTestId('doc-open-browser').getAttribute('href'), 'https://example.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=1', 'the browser is still there for a computer without Word')
  assert.ok((await page.getByTestId('doc-footer').innerText()).includes('in Word on this computer'))
  await page.getByRole('button', { name: /Close/ }).click()
  await page.locator('text=Fee schedule.xlsx').click(); await page.waitForSelector('[data-testid=doc-open-desktop]')
  assert.equal(await page.getByTestId('doc-open-desktop').first().getAttribute('href'), 'ms-excel:ofe|u|https://example-my.sharepoint.com/personal/office_hpc_example/Documents/Fee%20schedule.xlsx')
  assert.equal((await page.getByTestId('doc-open-desktop').first().innerText()).trim(), 'Edit in Excel')
  await page.getByRole('button', { name: /Close/ }).click()
  // a PDF has no such link: it is not offered Word, and the footer says how to get it into its own program
  await page.locator('text=Decision Notice.pdf').click(); await page.waitForSelector('[data-testid=doc-open-browser-main]')
  assert.equal(await page.getByTestId('doc-open-desktop').count(), 0)
  assert.ok(!(await page.locator('.fixed').last().innerText()).includes('Word')); assert.ok((await page.getByTestId('doc-footer').innerText()).includes('Open in app'))
  console.log('5 Edit in Word and Excel open the desktop program on the file itself; a PDF is not offered Word', errors); assert.deepEqual(errors, [])
  await browser.close(); msState.moreFiles = []
}
console.log('GO-LIVE TESTS PASSED')
