// Contrasta los datos generados desde MHWorldData con Kiranico (datos extraídos del juego,
// versión 15.11) y guarda las correcciones en data-overrides/kiranico.json.
// build-data.mjs aplica ese archivo al generar public/data/mhw-data.json.
//
// Uso: node scripts/sync-kiranico.mjs [/ruta/MHWorldData]   (necesita acceso a mhworld.kiranico.com)
// Después: npm run data   (para regenerar los datos con las correcciones)
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
// Se compara contra los datos SIN correcciones previas, para que el resultado sea estable
const DATA = path.join(os.tmpdir(), `mhw-raw-${process.pid}.json`)
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-data.mjs'), ...process.argv.slice(2), '--raw', DATA], { stdio: 'inherit' })
const OUT = path.join(ROOT, 'data-overrides/kiranico.json')
const BASE = 'https://mhworld.kiranico.com/en'

// Orden de los listados de armas de Kiranico (?type=N)
const KIR_TYPES = ['great-sword', 'sword-and-shield', 'dual-blades', 'long-sword', 'hammer', 'hunting-horn', 'lance', 'gunlance', 'switch-axe', 'charge-blade', 'insect-glaive', 'bow', 'heavy-bowgun', 'light-bowgun']
const ICON_ELEMENT = { element_1: 'Fire', element_2: 'Water', element_3: 'Ice', element_4: 'Thunder', element_5: 'Dragon', element_6: 'Poison', element_7: 'Paralysis', element_8: 'Sleep', element_9: 'Blast' }

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()
const norm = (s) => decode(s).replace(/["“”]/g, '').replace(/’/g, "'").replace(/ \(MR\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

async function get(url) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url)
    if (res.ok) return (await res.text()).replace(/\s+/g, ' ')
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i))
  }
  throw new Error(`No se pudo descargar ${url}`)
}

// ---------- Armas ----------
async function kiranicoWeapons() {
  const map = new Map()
  for (let ti = 0; ti < KIR_TYPES.length; ti++) {
    const html = await get(`${BASE}/weapons?type=${ti}`)
    for (const row of html.split('<tr data-f=').slice(1)) {
      const name = row.match(/<a href="\/en\/weapons\/[^"]+">([^<]+)<\/a>/)
      if (!name) continue
      const rarity = Number(row.match(/Rarity (\d+)/)?.[1])
      const attack = Number(row.match(/<ruby>(\d+)/)?.[1])
      const cells = [...row.matchAll(/<div[^>]*> ?<img src="[^"]*\/icon\/([a-z_0-9]+)\.png"[^>]*> ?([^<]*)<\/div>/g)].map((m) => [m[1], m[2].trim()])
      const bars = []
      for (const m of row.matchAll(/width: ([\d.]+)px" class="sharpness-(\w+)"/g)) {
        if (m[2] === 'red') bars.push([])
        bars.at(-1)?.push(Math.round(Number(m[1]) * 4))
      }
      const slots = [...row.matchAll(/slot_size_(\d)/g)].map((m) => Number(m[1]))
      const key = `${KIR_TYPES[ti]}|${norm(name[1])}|${rarity}`
      const entry = { attack, cells, bars, slots }
      if (map.has(key) && JSON.stringify(map.get(key)) !== JSON.stringify(entry)) map.set(key, null)
      else if (!map.has(key)) map.set(key, entry)
    }
  }
  return map
}

// ---------- Armaduras ----------
async function kiranicoArmor() {
  const map = new Map()
  for (let r = 1; r <= 12; r++) {
    const html = await get(`${BASE}/armorseries?rarity=${r}`)
    const re = /<tr> <td> <div class="d-flex justify-content-between"> <span>([^<]+)<\/span> <\/div> <\/td>(.*?)<\/tr>/g
    for (const m of html.matchAll(re)) {
      const tds = [...m[2].matchAll(/<td class="text-center">(.*?)<\/td>/g)].map((x) => x[1])
      if (tds.length < 8) continue
      const def = (tds[1].match(/\d+/g) ?? []).map(Number)
      const num = (s) => Number(s.replace(/<[^>]+>/g, '').replace('+', '').trim() || 0)
      // Columnas de Kiranico: fuego, agua, hielo, trueno, dragón → orden de la app: fuego, agua, trueno, hielo, dragón
      const k = tds.slice(2, 7).map(num)
      const res = [k[0], k[1], k[3], k[2], k[4]]
      const slots = [...tds[7].matchAll(/slot_size_(\d)/g)].map((x) => Number(x[1]))
      const key = norm(m[1])
      const entry = { def, res, slots }
      // Nombres repetidos con datos distintos (p. ej. versiones de cada género): no se usan
      if (map.has(key) && JSON.stringify(map.get(key)) !== JSON.stringify(entry)) map.set(key, null)
      else if (!map.has(key)) map.set(key, entry)
    }
  }
  return map
}

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const sortDesc = (a) => [...a].sort((x, y) => y - x)

const data = JSON.parse(await fs.readFile(DATA, 'utf8'))
console.log('Descargando Kiranico…')
const [kw, ka] = await Promise.all([kiranicoWeapons(), kiranicoArmor()])

const weapons = {}
let wMissing = 0
let wAmbiguous = 0
for (const w of data.weapons) {
  const k = kw.get(`${w.type}|${norm(w.en)}|${w.rarity}`)
  if (k === null) { wAmbiguous++; continue }
  if (!k) { wMissing++; continue }
  const fix = {}
  if (k.attack && k.attack !== w.attack) fix.attack = k.attack
  const cells = Object.fromEntries(k.cells.filter(([i]) => !i.startsWith('element_')))
  const affinity = Number((cells.affinity ?? '0').replace('%', '')) || 0
  if (affinity !== w.affinity) fix.affinity = affinity
  const defense = Number((cells.defense ?? '0').replace(/[^\d-]/g, '')) || 0
  if (defense !== w.defense) fix.defense = defense
  const dual = k.cells.filter(([i]) => i.startsWith('element_')).length > 1 && w.type === 'dual-blades'
  const elements = k.cells.filter(([i]) => i.startsWith('element_')).map(([i, v]) => ({
    type: ICON_ELEMENT[i] ?? i,
    // Kiranico muestra los dobles elementos de espadas dobles divididos entre 10
    value: (Number(v.replace(/\D/g, '')) || 0) * (dual ? 10 : 1),
  }))
  const key = (els) => els.map((e) => `${e.type}:${e.value}`).sort().join(',')
  if (key(elements) !== key(w.elements)) fix.elements = elements
  if (k.bars.length) {
    const full = k.bars.at(-1)
    const maxed = k.bars.length === 1 || sameList(k.bars[0], full)
    if (!sameList(full, w.sharpness ?? [])) fix.sharpness = full
    if (maxed !== w.sharpnessMaxed) fix.sharpnessMaxed = maxed
  }
  if (!sameList(sortDesc(k.slots), sortDesc(w.slots))) fix.slots = sortDesc(k.slots)
  const es = (cells.elderseal ?? '').toLowerCase() || null
  if (es !== (w.elderseal ?? null)) fix.elderseal = es
  if (Object.keys(fix).length) weapons[w.id] = { en: w.en, ...fix }
}

const armor = {}
let aMissing = 0
let aAmbiguous = 0
for (const a of data.armor) {
  const k = ka.get(norm(a.en))
  if (k === null) { aAmbiguous++; continue }
  if (!k) { aMissing++; continue }
  const fix = {}
  if (!sameList(k.res, a.res)) fix.res = k.res
  if (k.def[0] !== a.def[0]) fix.defBase = k.def[0]
  if (k.def[1] != null && k.def[1] !== a.def[2]) fix.defAugmented = k.def[1]
  if (!sameList(sortDesc(k.slots), sortDesc(a.slots))) fix.slots = sortDesc(k.slots)
  if (Object.keys(fix).length) armor[a.id] = { en: a.en, ...fix }
}

const prev = JSON.parse(await fs.readFile(OUT, 'utf8').catch(() => '{}'))
const out = {
  source: 'mhworld.kiranico.com (datos del juego, versión 15.11)',
  generatedAt: new Date().toISOString(),
  weapons,
  armor,
  // Correcciones manuales de habilidades por pieza (Kiranico solo lista totales por set en las tablas)
  armorSkills: prev.armorSkills ?? {},
}
await fs.mkdir(path.dirname(OUT), { recursive: true })
await fs.writeFile(OUT, JSON.stringify(out, null, 1))
await fs.unlink(DATA).catch(() => {})
console.log(`Armas corregidas: ${Object.keys(weapons).length} (sin equivalente: ${wMissing}, nombre ambiguo: ${wAmbiguous})`)
console.log(`Armaduras corregidas: ${Object.keys(armor).length} (sin equivalente: ${aMissing}, nombre ambiguo: ${aAmbiguous})`)
