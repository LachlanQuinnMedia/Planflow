// src/importGuess.js
// Filling in the details of an old job from what is already there: the words in its folder
// name, the names and dates of the files inside the folder, and the other columns of a
// spreadsheet row. Nothing here opens a file or talks to the database.
//
// Every answer is a best guess. A guess only ever fills a blank: it never replaces something
// the folder name or the spreadsheet said outright. The import page shows each guess so a
// director can check it before anything is saved, and the job's history records what was
// worked out.
import { APP_TYPES, buildJobName } from './jobMeta.js'
import { parseFolderName, splitClient } from './importParse.js'

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const plain = (s) => squash(String(s ?? '').toLowerCase().replace(/[_.,;:()[\]{}|/\\+]+/g, ' ').replace(/['’`]/g, ''))

// ---------------------------------------------------------------------------------------
// Council, from a suburb. South East Queensland first, where most planning work is, then
// the larger regional centres. A suburb name used in more than one council area is left
// out on purpose: no answer is better than a wrong one.
// ---------------------------------------------------------------------------------------
const SUBURBS = {
  'City of Gold Coast': `advancetown|alberton|arundel|ashmore|austinville|benowa|biggera waters|bilinga|bonogin|broadbeach|broadbeach waters|bundall|burleigh heads|burleigh waters|carrara|clagiraba|clear island waters|coolangatta|coombabah|coomera|upper coomera|currumbin|currumbin valley|currumbin waters|elanora|gaven|gilberton|gilston|gold coast|guanaba|helensvale|highland park|hollywell|hope island|jacobs well|kingsholme|labrador|lower beechmont|luscombe|main beach|maudsland|mermaid beach|mermaid waters|merrimac|miami|molendinar|mount nathan|mudgeeraba|natural bridge|neranwood|nerang|norwell|numinbah valley|ormeau|ormeau hills|oxenford|pacific pines|palm beach|paradise point|parkwood|pimpama|reedy creek|robina|runaway bay|south stradbroke|southport|springbrook|stapylton|steiglitz|surfers paradise|tallai|tallebudgera|tallebudgera valley|tugun|varsity lakes|willow vale|wongawallan|woongoolba|worongary|yatala`,
  'Brisbane City Council': `acacia ridge|albion|alderley|algester|annerley|anstead|archerfield|ascot|ashgrove|aspley|auchenflower|bald hills|balmoral|banyo|bardon|bellbowrie|belmont|boondall|bowen hills|bracken ridge|bridgeman downs|brighton|brisbane|brisbane city|brisbane cbd|brookfield|bulimba|calamvale|camp hill|cannon hill|carina|carina heights|carindale|carseldine|chandler|chapel hill|chelmer|chermside|chermside west|clayfield|coopers plains|coorparoo|corinda|darra|deagon|doolandella|drewvale|durack|dutton park|eagle farm|east brisbane|eight mile plains|ellen grove|enoggera|everton park|fairfield|ferny grove|fig tree pocket|fitzgibbon|forest lake|fortitude valley|gaythorne|geebung|gordon park|graceville|grange|greenslopes|gumdale|hamilton|hawthorne|heathwood|hemmant|hendra|herston|highgate hill|holland park|holland park west|inala|indooroopilly|jamboree heights|jindalee|kangaroo point|karawatha|kedron|kelvin grove|kenmore|kenmore hills|keperra|kuraby|lota|lutwyche|lytton|macgregor|mackenzie|manly|manly west|mansfield|mcdowall|middle park|milton|mitchelton|moggill|moorooka|morningside|mount coot-tha|mount gravatt|mount gravatt east|mount ommaney|murarrie|nathan|new farm|newmarket|newstead|norman park|northgate|nudgee|nudgee beach|nundah|oxley|paddington|pallara|parkinson|petrie terrace|pinjarra hills|pinkenba|pullenvale|ransome|red hill|riverhills|robertson|rochedale|rocklea|runcorn|salisbury|sandgate|seven hills|seventeen mile rocks|sherwood|shorncliffe|sinnamon park|south brisbane|spring hill|st lucia|stafford|stafford heights|stretton|sumner|sunnybank|sunnybank hills|taigum|taringa|tarragindi|teneriffe|tennyson|the gap|tingalpa|toowong|upper kedron|upper mount gravatt|virginia|wacol|wakerley|wavell heights|west end|westlake|willawong|wilston|windsor|wishart|woolloongabba|wooloowin|wynnum|wynnum west|yeerongpilly|yeronga|zillmere`,
  'Logan City Council': `bahrs scrub|bannockburn|beenleigh|berrinba|bethania|boronia heights|browns plains|buccan|carbrook|cedar grove|cedar vale|chambers flat|cornubia|crestmead|daisy hill|eagleby|edens landing|flagstone|forestdale|greenbank|heritage park|hillcrest|holmview|jimboomba|kingston|logan central|logan reserve|logan village|loganholme|loganlea|marsden|meadowbrook|mount warren park|munruben|new beith|north maclean|park ridge|park ridge south|priestdale|regents park|rochedale south|shailer park|slacks creek|south maclean|springwood|stockleigh|tanah merah|underwood|waterford|waterford west|windaroo|woodridge|yarrabilba`,
  'Redland City Council': `alexandra hills|amity|birkdale|capalaba|cleveland|coochiemudlo island|dunwich|macleay island|mount cotton|ormiston|point lookout|redland bay|russell island|sheldon|thorneside|thornlands|victoria point|wellington point`,
  'Ipswich City Council': `augustine heights|basin pocket|bellbird park|blackstone|booval|brassall|brookwater|bundamba|camira|carole park|chuwar|coalfalls|collingwood park|deebing heights|dinmore|east ipswich|eastern heights|ebbw vale|flinders view|gailes|goodna|ipswich|karalee|leichhardt|marburg|new chum|north booval|north ipswich|one mile|raceview|redbank|redbank plains|ripley|rosewood|sadliers crossing|silkstone|south ripley|spring mountain|springfield|springfield central|springfield lakes|swanbank|tivoli|walloon|west ipswich|white rock|willowbank|wulkuraka|yamanto`,
  'City of Moreton Bay': `albany creek|arana hills|banksia beach|beachmere|bellara|bellmere|bongaree|bray park|brendale|bribie island|burpengary|burpengary east|caboolture|caboolture south|cashmere|dakabin|dayboro|deception bay|donnybrook|eatons hill|elimbah|everton hills|ferny hills|griffin|joyner|kallangur|kippa-ring|kurwongbah|lawnton|mango hill|margate|morayfield|mount glorious|mount nebo|murrumba downs|narangba|ningi|north lakes|petrie|redcliffe|rothwell|samford valley|samford village|sandstone point|strathpine|toorbul|upper caboolture|wamuran|warner|whiteside|woodford|woody point|woorim`,
  'Sunshine Coast Regional Council': `alexandra headland|aroona|baringa|battery hill|beerburrum|beerwah|bells creek|birtinya|bli bli|bokarina|buddina|buderim|caloundra|caloundra west|chevallum|conondale|coolum beach|currimundi|dicky beach|diddillibah|eudlo|eumundi|forest glen|glass house mountains|golden beach|ilkley|kawana waters|kenilworth|kings beach|kuluin|kunda park|landsborough|little mountain|maleny|mapleton|marcoola|maroochydore|meridan plains|minyama|moffat beach|montville|mooloolaba|mooloolah valley|mount coolum|mountain creek|mudjimba|nambour|nirimba|pacific paradise|palmwoods|parrearra|pelican waters|peregian springs|shelly beach|sippy downs|sunshine coast|tanawha|twin waters|warana|woombye|wurtulla|yandina|yaroomba`,
  'Noosa Shire Council': `boreen point|castaways beach|cooran|cooroibah|cooroy|kin kin|lake macdonald|marcus beach|noosa heads|noosa north shore|noosaville|pomona|sunrise beach|sunshine beach|tewantin|tinbeerwah`,
  'Scenic Rim Regional Council': `aratula|beaudesert|beechmont|boonah|canungra|eagle heights|gleneagle|harrisville|kalbar|kooralbyn|mount tamborine|north tamborine|peak crossing|rathdowney|tamborine mountain`,
  'Toowoomba Regional Council': `cambooya|centenary heights|cotswold hills|cranley|crows nest|darling heights|drayton|east toowoomba|glenvale|gowrie junction|harristown|highfields|hodgson vale|kearneys spring|kleinton|meringandan|middle ridge|millmerran|mount lofty|north toowoomba|oakey|pittsworth|rangeville|south toowoomba|toowoomba|top camp|westbrook|wilsonton|wyreema`,
  'Lockyer Valley Regional Council': `gatton|grantham|helidon|laidley|plainland|withcott`,
  'Somerset Regional Council': `esk|fernvale|kilcoy|lowood|toogoolawah`,
  'Gympie Regional Council': `gympie|rainbow beach|tin can bay`,
  'Fraser Coast Regional Council': `hervey bay|maryborough|pialba|torquay|urangan`,
  'Bundaberg Regional Council': `bargara|bundaberg`,
  'Gladstone Regional Council': `agnes water|gladstone|tannum sands`,
  'Rockhampton Regional Council': `gracemere|rockhampton`,
  'Livingstone Shire Council': `emu park|yeppoon`,
  'Mackay Regional Council': `mackay|sarina`,
  'Whitsunday Regional Council': `airlie beach|bowen|cannonvale|proserpine`,
  'Townsville City Council': `townsville`,
  'Cairns Regional Council': `cairns|palm cove|trinity beach`,
  'Southern Downs Regional Council': `stanthorpe|warwick`,
  'Western Downs Regional Council': `chinchilla|dalby`,
}
const SUBURB_COUNCIL = new Map()
for (const [council, list] of Object.entries(SUBURBS)) for (const suburb of list.split('|')) SUBURB_COUNCIL.set(suburb, council)

// A council named outright, or by the short name planners write on file names
const COUNCIL_WORDS = [
  ['City of Gold Coast', /\b(city of gold coast|gold coast city|gold coast council|gccc|cogc)\b/],
  ['Brisbane City Council', /\b(brisbane city council|bcc)\b/],
  ['Logan City Council', /\b(logan city council|logan council|logan city)\b/],
  ['Redland City Council', /\b(redland city council|redlands? council|redland city|rcc)\b/],
  ['Ipswich City Council', /\b(ipswich city council|ipswich council)\b/],
  ['City of Moreton Bay', /\b(city of moreton bay|moreton bay regional council|moreton bay council|mbrc)\b/],
  ['Sunshine Coast Regional Council', /\b(sunshine coast regional council|sunshine coast council|scrc)\b/],
  ['Noosa Shire Council', /\b(noosa shire council|noosa council|noosa shire)\b/],
  ['Scenic Rim Regional Council', /\b(scenic rim regional council|scenic rim council|srrc)\b/],
  ['Toowoomba Regional Council', /\b(toowoomba regional council|toowoomba council)\b/],
  ['Lockyer Valley Regional Council', /\b(lockyer valley regional council|lockyer valley council|lvrc)\b/],
  ['Somerset Regional Council', /\b(somerset regional council)\b/],
  ['Gympie Regional Council', /\b(gympie regional council)\b/],
  ['Fraser Coast Regional Council', /\b(fraser coast regional council|fcrc)\b/],
]
export function councilInText(text) {
  const t = plain(text)
  return t ? (COUNCIL_WORDS.find(([, re]) => re.test(t))?.[0] || null) : null
}

const STREET_WORD = /^(street|st|road|rd|avenue|ave|av|drive|dr|court|ct|crescent|cres|cr|place|pl|parade|pde|terrace|tce|highway|hwy|lane|ln|way|boulevard|blvd|bvd|close|cl|circuit|cct|esplanade|esp|grove|gr|rise|quay|walk|track|square|sq|promenade|loop|row|chase|outlook|vista|mews|link)$/

// "12 Bay Street, Southport QLD 4215" -> City of Gold Coast. The suburb nearest the end of the
// address wins, and a suburb's name used as a street name ("5 Southport Avenue") is not counted.
export function councilFromAddress(address) {
  const named = councilInText(address)
  if (named) return named
  const words = plain(address).replace(/\b(qld|queensland|australia|aus)\b/g, ' ').replace(/\b\d{4}\b/g, ' ').split(' ').filter(Boolean)
  let best = null
  for (let size = 3; size >= 1; size--) {
    for (let at = words.length - size; at >= 0; at--) {
      const council = SUBURB_COUNCIL.get(words.slice(at, at + size).join(' '))
      if (!council) continue
      if (STREET_WORD.test(words[at + size] || '')) continue // it is the street's name
      const end = at + size
      if (!best || end > best.end || (end === best.end && size > best.size)) best = { council, end, size }
    }
  }
  return best ? best.council : null
}

// ---------------------------------------------------------------------------------------
// Application type, level of assessment, proposed use and lot, from wording
// ---------------------------------------------------------------------------------------
const TYPE_WORDS = [
  ['MCU', /\b(mcu|material change of use|material change)\b/],
  ['ROL', /\b(rol|ral|reconfiguration of a lot|reconfiguring a lot|reconfiguration|reconfig|subdivision|boundary realignment|\d+ into \d+( lots?)?|\d+ lot subdivision)\b/],
  ['OW', /\b(opw|opworks|op works|operational works?)\b/],
  ['MC', /\b(minor change)\b/],
  ['OC', /\b(other change)\b/],
  ['SPS', /\b(superseded planning scheme|superseded scheme)\b/],
  ['PE', /\b(preliminary enquiry|prelodgement|pre lodgement|pre-lodgement|prelodge)\b/],
  ['PDA', /\b(pda|priority development area|edq)\b/],
  ['PS', /\b(plan sealing|survey plan endorsement|plan endorsement)\b/],
  ['RAA', /\b(raa|referral agency assessment|siting variation|siting relaxation|relaxation)\b/],
  ['PM', /\b(project management)\b/],
]
// "MCU and ROL" together is a combined application
export function guessAppType(text) {
  const t = plain(text); if (!t) return null
  const hits = TYPE_WORDS.filter(([, re]) => re.test(t)).map(([code]) => code)
  if (/\bcombined application\b/.test(t) || (hits.includes('MCU') && hits.includes('ROL'))) return 'CDM'
  const code = hits[0] || null
  return code && APP_TYPES.some(a => a.code === code) ? code : null
}

export function guessAssessment(text) {
  const t = plain(text)
  if (/\bimpact( assess\w*)?\b/.test(t)) return 'Impact Assessable'
  if (/\bcode assess\w*\b/.test(t)) return 'Code Assessable'
  return null
}

const USE_WORDS = [
  ['Dual occupancy', /\b(dual occupancy|dual occ|duplex)\b/],
  ['Secondary dwelling', /\b(secondary dwelling|granny flat)\b/],
  ['Multiple dwelling', /\b(multiple dwellings?|multi dwelling|townhouses?|apartments?|unit development|units)\b/],
  ['Dwelling house', /\b(dwelling house|new house|house extension|single dwelling)\b/],
  ['Child care centre', /\b(child ?care( centre)?|early learning)\b/],
  ['Short-term accommodation', /\b(short term accommodation|motel|backpackers)\b/],
  ['Rooming accommodation', /\b(rooming accommodation|boarding house)\b/],
  ['Retirement facility', /\b(retirement (facility|village)|aged care|residential care)\b/],
  ['Service station', /\b(service station|petrol station)\b/],
  ['Food and drink outlet', /\b(food and drink outlet|cafe|restaurant|drive through|drive thru)\b/],
  ['Health care service', /\b(health care services?|medical centre|dental)\b/],
  ['Shopping centre', /\b(shopping centre|supermarket)\b/],
  ['Shop', /\b(shop|retail)\b/],
  ['Office', /\b(offices?)\b/],
  ['Warehouse', /\b(warehouse|self storage)\b/],
  ['Industry', /\b(low impact industry|medium impact industry|high impact industry|industrial)\b/],
  ['Showroom', /\b(showroom)\b/],
  ['Hotel', /\b(hotel|tavern)\b/],
  ['Educational establishment', /\b(educational establishment|school)\b/],
  ['Place of worship', /\b(place of worship|church)\b/],
  ['Indoor sport and recreation', /\b(indoor sport|gym)\b/],
  ['Home-based business', /\b(home based business|home business)\b/],
  ['Telecommunications facility', /\b(telecommunications? (facility|tower))\b/],
  ['Tourist park', /\b(tourist park|caravan park)\b/],
  ['Boundary realignment', /\b(boundary realignment)\b/],
  ['Subdivision', /\b(subdivision|\d+ into \d+( lots?)?)\b/],
  ['Carport', /\b(carport)\b/],
  ['Shed', /\b(shed)\b/],
  ['Swimming pool', /\b(swimming pool|pool)\b/],
  ['Retaining wall', /\b(retaining walls?)\b/],
  ['Due diligence', /\b(due diligence)\b/],
  ['Planning advice', /\b(town planning advice|planning advice)\b/],
]
export function guessUse(text) {
  const t = plain(text); if (!t) return null
  const hit = USE_WORDS.find(([, re]) => re.test(t))
  if (!hit) return null
  // "1 into 3 lots" says more than the bare word
  const split = t.match(/\b(\d+) into (\d+)( lots?)?\b/)
  return hit[0] === 'Subdivision' && split ? `Subdivision (${split[1]} into ${split[2]} lots)` : hit[0]
}

// "Lot 4 on RP123456", "L4 SP 123456", "Lots 1-3 RP12345" -> "Lot 4 RP123456"
export function readLot(text) {
  const t = squash(String(text ?? '').replace(/[_]+/g, ' '))
  const m = t.match(/\b(?:lots?|l)\s*(\d+[a-z]?(?:\s*(?:-|&|and|to)\s*\d+[a-z]?)*)\s*(?:on\s+)?(rp|sp|bup|gtp|cp|wd|sl)\s*(\d{3,7})\b/i)
  if (!m) return null
  const lots = m[1].replace(/\s*(-|to)\s*/gi, '-').replace(/\s*(&|and)\s*/gi, ' & ')
  return `${/[-&]/.test(lots) ? 'Lots' : 'Lot'} ${lots} ${m[2].toUpperCase()}${m[3]}`
}

// ---------------------------------------------------------------------------------------
// What the files inside a job folder say
// ---------------------------------------------------------------------------------------
const DOC_WORDS = [
  ['decision', 'Decision notice', /\b(decision notice|negotiated decision|development approval|development permit|approval)\b/],
  ['ir', 'Information request', /\b(information request|ir response|response to ir|further advice)\b/],
  ['confirmation', 'Confirmation notice', /\b(confirmation notice)\b/],
  ['lodged', 'Lodgement', /\b(lodgement|lodgment|as lodged|lodged)\b/],
  ['proposal', 'Fee proposal', /\b(fee proposal|fee quote|engagement letter)\b/],
]
const day = (iso) => (iso ? String(iso).slice(0, 10) : null)
const mostCommon = (list) => {
  const count = new Map(); let best = null
  for (const v of list) { if (!v) continue; const n = (count.get(v) || 0) + 1; count.set(v, n); if (!best || n > count.get(best)) best = v }
  return best
}
const personKey = (s) => plain(s).replace(/\s+/g, ' ')

// `items`: [{ name, folder, modified, by, in }] for everything found in a job folder (its own
// contents, and the contents of its sub-folders: `in` is the sub-folder's name).
// `people`: [{ username, name }] of the firm's planners, to match who worked in the folder.
export function insideFacts(items, people = []) {
  const list = Array.isArray(items) ? items : []
  const files = list.filter(i => !i.folder)
  const names = list.map(i => `${i.in || ''} ${String(i.name || '').replace(/\.[a-z0-9]{2,5}$/i, '')}`)
  const all = names.join(' | ')
  const found = []
  const docs = {}
  for (const [key, label, re] of DOC_WORDS) {
    const hits = list.filter((i, n) => re.test(plain(names[n])))
    if (!hits.length) continue
    const dates = hits.filter(i => !i.folder).map(i => day(i.modified)).filter(Boolean).sort()
    docs[key] = { count: hits.length, first: dates[0] || null, last: dates[dates.length - 1] || null }
    found.push(label)
  }
  const fileDates = files.map(i => i.modified).filter(Boolean).sort()
  const lastActivity = fileDates[fileDates.length - 1] || null
  const firstFile = fileDates[0] || null
  // The planner: whoever saved the most files here, if they are someone at the firm
  const known = new Map()
  for (const p of people) { for (const n of [p.username, p.name]) if (n) known.set(personKey(n), p.username) }
  const planner = mostCommon(files.map(i => known.get(personKey(i.by))))
  return {
    files: files.length,
    folders: list.length - files.length,
    lastActivity, firstFile,
    docs, found,
    council: mostCommon(names.map(councilInText)),
    app_type: guessAppType(all),
    assessment_level: guessAssessment(all),
    proposed_use: guessUse(all),
    lot_reference: names.map(readLot).find(Boolean) || null,
    planner: planner || null,
    // When it was lodged: the date on what was saved as the lodgement
    lodgement_date: docs.lodged?.first || null,
    decided: !!docs.decision,
  }
}

// Words in an address that are a description, not a place:
//   "12 Bay St, Southport, Dual Occ"   the last part is what is being built
//   "Poinsettia ROL"                   the application type written after the street
//   "Due diligence", "Survey (Elderton)"   a kind of job where the street should be
const TYPE_TAG = /\s+(MCU|ROL|RAL|OPW|OW|RAA|PDA|MC|DA)$/
// A note in brackets after the street says what the job is: "Kerry (Outdoor sales)", "Samuels (OPW)",
// "Glenrowan (Minor change)". A house or lot number in brackets stays with the street: "Fleming (No.47)".
const PART_OF_ADDRESS = /^(no\.?\s*\d+[a-z]?|lots?\s*\d+.*|units?\s*\d+.*|\d+[a-z]?(\s*[-&]\s*\d+[a-z]?)?)$/i
// The short tags planners write for an application type
const TAG_TYPES = { mcu: 'MCU', rol: 'ROL', ral: 'ROL', sub: 'ROL', opw: 'OW', ow: 'OW', raa: 'RAA', pda: 'PDA', mc: 'MC', min: 'MC', minor: 'MC', ps: 'PS' }
const tagType = (text) => TAG_TYPES[plain(text)] || null
const TAG_USES = { secondary: 'Secondary dwelling', sub: 'Subdivision', dual: 'Dual occupancy' }
const NOT_A_PLACE = /^(due diligence|town planning advice|planning advice|advice|survey|feasibility|general|misc|miscellaneous|prelodgement|pre-lodgement)$/i
function peelDescription(address) {
  let text = squash(String(address || '').replace(/\s*\((new folder|copy|\d+)\)\s*/gi, ' '))
  const extra = []
  const parts = text.split(/\s*,\s*/).filter(Boolean)
  while (parts.length > 1) {
    const last = parts[parts.length - 1]
    if (/\d/.test(last) && !/\d+ into \d+/i.test(last)) break
    if (SUBURB_COUNCIL.has(plain(last)) || !(guessAppType(last) || guessUse(last) || guessAssessment(last))) break
    extra.unshift(parts.pop())
  }
  text = parts.join(', ')
  const bracket = text.match(/^(.*\S)\s*\(([^()]+)\)$/)
  if (bracket && !PART_OF_ADDRESS.test(bracket[2].trim()) && !NOT_A_PLACE.test(bracket[1].trim())) { extra.push(bracket[2].trim()); text = bracket[1].trim() }
  const tag = text.match(TYPE_TAG)
  if (tag && text.length > tag[0].length) { extra.push(tag[1]); text = text.slice(0, tag.index) }
  else if (tagType(text)) { extra.push(text); text = '' } // nothing but the application type where the street should be
  // "Survey (Elderton)": the street is in the brackets
  const inBrackets = text.match(/^([^()]+?)\s*\(([^()]+)\)$/)
  if (inBrackets && NOT_A_PLACE.test(inBrackets[1])) { extra.push(inBrackets[1]); text = inBrackets[2] }
  else if (NOT_A_PLACE.test(text)) { extra.push(text); text = '' }
  return { address: squash(text), description: extra.join(', ') }
}

export const GUESS_LABELS = { council: 'council', app_type: 'application type', assessment_level: 'level of assessment', proposed_use: 'proposed use', lot_reference: 'lot', planner: 'planner', lodgement_date: 'lodgement date' }

// A draft with every blank that can be worked out filled in. `guessed` lists what was filled,
// so the preview can mark it and the job's history can say so.
export function enrichDraft(draft, { inside = null, people = [] } = {}) {
  const out = { ...draft }
  const guessed = []
  const fill = (key, value) => { if (value && !squash(out[key])) { out[key] = value; guessed.push(key) } }

  const peeled = peelDescription(out.address)
  if (peeled.address !== squash(out.address)) out.address = peeled.address
  const words = [draft.from, draft.address, peeled.description, draft.proposed_use, draft.notes].filter(Boolean).join(' | ')

  fill('lot_reference', readLot(words))
  fill('council', councilFromAddress(out.address) || councilInText(words))
  const notes = peeled.description.split(/\s*,\s*/).filter(Boolean)
  fill('app_type', notes.map(tagType).find(Boolean) || guessAppType(words))
  fill('assessment_level', guessAssessment(words))
  // What is being proposed: a use QPlan knows, or failing that the firm's own note, as long as
  // the note is not just the application type over again ("Minor change", "OPW")
  const ownWords = notes.filter(n => !tagType(n) && !guessAppType(n) && !TYPE_TAG.test(` ${n}`) && n !== 'DA')
  fill('proposed_use', notes.map(n => TAG_USES[plain(n)]).find(Boolean) || guessUse(peeled.description) || guessUse(words)
    || (ownWords.length ? ownWords.map(n => n.charAt(0).toUpperCase() + n.slice(1)).join(', ') : null))

  const facts = inside ? insideFacts(inside, people) : null
  if (facts) {
    for (const key of ['council', 'app_type', 'assessment_level', 'proposed_use', 'lot_reference', 'planner', 'lodgement_date']) fill(key, facts[key])
    out.inside = { files: facts.files, folders: facts.folders, lastActivity: facts.lastActivity, firstFile: facts.firstFile, found: facts.found, decided: facts.decided }
  }
  // A planner named in a spreadsheet as "T. Grubb" or "todd" is matched to the person at the firm
  if (squash(out.planner) && !guessed.includes('planner')) {
    const want = personKey(out.planner)
    const match = people.find(p => [p.username, p.name].some(n => n && personKey(n) === want))
      || people.find(p => [p.username, p.name].some(n => n && (personKey(n).split(' ')[0] === want || personKey(n).split(' ').pop() === want)))
    if (match) out.planner = match.username
  }
  out.guessed = guessed
  return out
}

// Was this folder worked in recently enough to count as a current job?
export function recentlyActive(draft, months, now = new Date()) {
  const last = draft?.inside?.lastActivity || draft?.folder?.modified || null
  if (!last) return false
  const cutoff = new Date(now); cutoff.setMonth(cutoff.getMonth() - months)
  return new Date(last) >= cutoff
}

// ---------------------------------------------------------------------------------------
// When a job was opened
// ---------------------------------------------------------------------------------------
// The year a job number belongs to: "26454" is job 454 of 2026, "2023-041" is 2023
export function codeYear(code, now = new Date()) {
  const c = squash(code)
  let m = c.match(/^((?:19|20)\d{2})[-_./]\d{1,4}[a-z]?$/i)
  if (m) return Number(m[1])
  m = c.match(/^(\d{2})(\d{3,4})$/)
  if (!m) return null
  const year = 2000 + Number(m[1])
  return year >= 2005 && year <= now.getFullYear() + 1 ? year : null
}
const codeSerial = (code) => { const m = squash(code).match(/(\d{3,4})[a-z]?$/i); return m ? Number(m[1]) : null }

// A folder's own date is often the day the firm moved its files to SharePoint, not the day
// the job started. Job numbers run in order through a year, so a job whose folder date is
// in the wrong year is placed between its numbered neighbours whose dates are right.
// `list`: [{ key, code, created, firstFile }]. Returns a Map of key -> ISO date, for the ones worth changing.
export function settleDates(list, now = new Date()) {
  const out = new Map()
  const byYear = new Map()
  for (const item of list) {
    const year = codeYear(item.code, now), serial = codeSerial(item.code)
    if (!year || serial === null) continue
    const inYear = (iso) => !!iso && new Date(iso).getFullYear() === year
    const good = inYear(item.created) ? item.created : inYear(item.firstFile) ? item.firstFile : null
    if (!byYear.has(year)) byYear.set(year, [])
    byYear.get(year).push({ ...item, serial, good, own: inYear(item.created) })
  }
  for (const [year, items] of byYear) {
    items.sort((a, b) => a.serial - b.serial)
    const anchors = items.filter(i => i.good)
    const start = new Date(Date.UTC(year, 0, 2, 2)).getTime()
    const end = Math.min(new Date(Date.UTC(year, 11, 30, 2)).getTime(), now.getTime())
    const top = Math.max(items[items.length - 1].serial, 1)
    for (const item of items) {
      if (item.own) continue // the folder's own date is already in the right year
      let when
      if (item.good) when = new Date(item.good).getTime()
      else {
        const before = [...anchors].reverse().find(a => a.serial <= item.serial)
        const after = anchors.find(a => a.serial >= item.serial)
        const t0 = before ? new Date(before.good).getTime() : start, s0 = before ? before.serial : 0
        const t1 = after ? new Date(after.good).getTime() : end, s1 = after ? after.serial : Math.max(top, item.serial)
        when = s1 > s0 && t1 >= t0 ? t0 + (t1 - t0) * ((item.serial - s0) / (s1 - s0)) : t0
      }
      out.set(item.key, new Date(Math.min(when, now.getTime() - 1000)).toISOString())
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------
// A job that is already in QPlan: what re-reading its folder would change
// ---------------------------------------------------------------------------------------
const clientText = (job) => squash([job.client_company, job.client_first_name, job.client_last_name].filter(Boolean).join(' '))
const FILL_KEYS = ['council', 'app_type', 'assessment_level', 'proposed_use', 'lot_reference', 'lodgement_date']

// Only blanks are filled. The one exception is what an earlier import plainly got wrong: a job
// number it did not recognise, which it left on the end of the address or the client's name.
// `taken` is every job number already used (upper case); it is added to as numbers are handed out.
export function refillPatch(job, { inside = null, people = [], taken = new Set(), opened = null, now = new Date() } = {}) {
  const folderName = job.onedrive_folder_name || ''
  const parsed = parseFolderName(folderName)
  const patch = {}
  const changed = []
  const placeholder = /^OLD-\d+$/i.test(job.code || '')
  if (parsed.code && placeholder && !taken.has(parsed.code.toUpperCase())) {
    patch.code = parsed.code; taken.add(parsed.code.toUpperCase()); changed.push('job number')
  }
  const draft = enrichDraft({
    ...parsed, from: folderName,
    council: job.council, app_type: job.app_type, assessment_level: job.assessment_level, proposed_use: job.proposed_use,
    lot_reference: job.lot_reference, lodgement_date: job.lodgement_date, planner: job.planner,
  }, { inside, people })

  // The number was left in the address or the client: take both again from the folder name
  const number = parsed.code
  const tangled = !!number && (String(job.address || '').includes(number) || clientText(job).includes(number))
  if (tangled) {
    const who = splitClient(parsed.client)
    if (clientText(job) !== clientText(who)) { Object.assign(patch, who); changed.push('client') }
    if (squash(job.address) !== squash(draft.address)) { patch.address = draft.address || null; changed.push('address') }
  }
  for (const key of FILL_KEYS) {
    if (draft.guessed.includes(key) && !squash(job[key])) { patch[key] = draft[key]; changed.push(GUESS_LABELS[key]) }
  }
  if (draft.guessed.includes('planner') && !squash(job.planner)) {
    patch.planner = draft.planner; patch.planners = [draft.planner]; changed.push('planner')
  }
  if (opened && new Date(opened).getFullYear() !== new Date(job.created_at).getFullYear()) { patch.created_at = opened; changed.push('date opened') }
  if (Object.keys(patch).length) {
    const next = { ...job, ...patch }
    const auto = !job.name || job.name === buildJobName(job) || job.name === job.code || (number && String(job.name).includes(number) && String(job.name).includes(job.code))
    if (auto) { const name = buildJobName(next) || next.code; if (name !== job.name) patch.name = name }
    const was = patch.code ? ` (it was ${job.code})` : ''
    patch.job_history = [{ text: `Details filled in from the job folder: ${[...new Set(changed)].join(', ')}${was}. Worth a check.`, time: now.toISOString() }, ...(Array.isArray(job.job_history) ? job.job_history : [])]
  }
  return { patch, changed: [...new Set(changed)], inside: draft.inside || null, numbered: !!parsed.code || !placeholder }
}

// The sub-folder names that turn up in many job folders ("Correspondence", "Plans"). Kept with
// the firm's settings after a run, so the reading can be tuned to how the firm files things.
export function commonFolders(listOfItems, least = 5, most = 40) {
  const count = new Map()
  for (const items of listOfItems) {
    const seen = new Set((items || []).filter(i => i.folder && !i.in).map(i => squash(String(i.name).replace(/\d+/g, '#')).slice(0, 40)))
    for (const name of seen) count.set(name, (count.get(name) || 0) + 1)
  }
  return [...count.entries()].filter(([, n]) => n >= least).sort((a, b) => b[1] - a[1]).slice(0, most)
}

// Every council name the guesses can produce (a test checks each is on QPlan's own list)
export const GUESS_COUNCILS = [...new Set([...Object.keys(SUBURBS), ...COUNCIL_WORDS.map(c => c[0])])]
