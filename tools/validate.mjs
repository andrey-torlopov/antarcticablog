import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import Ajv from 'ajv';

export const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
export const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const schema = readJSON(join(dataDir, 'catalog.schema.json'));
const matchesSchema = new Ajv({allErrors: true}).compile(schema);
export const propertyNames = ['slug','name_ru','name_original','aliases','country_codes','operator_ids','status','seasonality','point_role','source_ids','reviewed_at','review_due_on','url'];
const requiredStations = ['vostok','amundsen-scott','mcmurdo','palmer','rothera','signy','casey','davis','mawson'];

export function anniversary(date) {
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year + 1, month, 0)).getUTCDate();
  return new Date(Date.UTC(year + 1, month - 1, Math.min(day, lastDay))).toISOString().slice(0,10);
}
export function reviewStatus(due, today) {
  if (!due) return 'unconfirmed';
  return today > due ? 'overdue' : 'current';
}
function index(rows, field, context) {
  const map = new Map();
  for (const row of rows) {
    assert(!map.has(row[field]), context+' duplicate '+row[field]);
    map.set(row[field], row);
  }
  return map;
}
function validateDates(value, key='') {
  if (Array.isArray(value)) return value.forEach(v => validateDates(v, key));
  if (value && typeof value === 'object') return Object.entries(value).forEach(([k,v]) => validateDates(v,k));
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) return;
  assert(Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value.slice(0,10), 'Invalid calendar date '+key+' '+value);
}
export function validateCatalog(catalog, lock, directory=dataDir) {
  assert(matchesSchema(catalog), JSON.stringify(matchesSchema.errors));
  validateDates(catalog);
  const tables = {};
  for (const key of ['stations','operators','sources','media','datasets','seasons','facilities','candidates','claims']) {
    tables[key] = index(catalog[key], 'id', key);
  }
  const stations = tables.stations;
  const sources = tables.sources;
  function ref(table, id, context) { assert(table.has(id), context+' missing '+id); }
  function refs(row, allowEmpty=false) {
    assert(row.source_ids.length || allowEmpty, (row.id || row.station_id)+' without evidence');
    for (const id of row.source_ids) ref(sources, id, row.id || row.station_id);
  }
  const ext = new Set();
  for (const s of stations.values()) {
    assert.equal(s.id, s.slug, s.id);
    assert.equal(s.url, '/stations/'+s.slug+'/', s.id);
    assert(s.country_codes.length && s.operator_ids.length, s.id+' operator/program');
    for (const op of s.operator_ids) ref(tables.operators, op, s.id);
    refs(s);
    for (const pair of s.external_keys) {
      ref(sources,pair.source_id,s.id);
      const key=pair.source_id+':'+pair.external_id;
      assert(!ext.has(key), 'Duplicate external key '+key);
      ext.add(key);
    }
    if (s.coordinates) {
      ref(sources,s.location.source_id,s.id);
      assert(sources.get(s.location.source_id).rights.fact, s.id+' lacks coordinate display permission');
      assert(s.location.original && s.point_role==='catalogue_point', s.id+' point without provenance');
      assert(s.source_ids.includes(s.location.source_id), s.id+' missing location source');
    } else assert.equal(s.point_role,null,s.id+' geometry');
    for (const name of s.open_fields) assert(propertyNames.includes(name), 'Unsupported field '+name);
    const dates=Object.values(s.reviews);
    const earliest=dates.every(Boolean) ? dates.sort()[0] : null;
    assert.equal(s.reviewed_at,earliest,s.id+' reviewed_at');
    assert.equal(s.review_due_on,anniversary(earliest),s.id+' review_due_on');
    for (const [field,value] of Object.entries({status:s.status,operators:s.operator_ids,seasonality:s.seasonality,point_role:s.point_role,description:s.description})) {
      const accepted=catalog.claims.filter(c=>c.station_id===s.id && c.field===field && !c.valid_to);
      assert.equal(accepted.length,1,s.id+' accepted '+field);
      assert.deepEqual(accepted[0].value,value,s.id+' claim '+field);
      if (field in s.reviews) assert.equal(accepted[0].reviewed_at,s.reviews[field],s.id+' field review '+field);
    }
  }
  for (const id of requiredStations) assert(stations.get(id)?.coordinates,id+' control station needs a point');
  for (const c of catalog.claims) {
    ref(stations,c.station_id,c.id);
    refs(c,c.value===null || c.value==='unknown');
    if (c.value!==null && c.value!=='unknown') assert(c.source_ids.some(id=>sources.get(id).rights.fact),c.id+' fact permission');
  }
  const confirmed = new Set();
  const keys = new Set();
  for (const c of catalog.candidates) {
    assert(Array.isArray(c.coordinates),c.id+' candidate geometry');
    ref(sources,c.source_id,c.id);
    const key=c.source_id+':'+c.external_id;
    assert(!keys.has(key),'Duplicate candidate '+key); keys.add(key);
    if (['confirmed','duplicate'].includes(c.decision)) {
      ref(stations,c.station_id,c.id);
      if (c.decision==='confirmed') {
        assert(!confirmed.has(c.station_id), c.id+' use duplicate decision');
        confirmed.add(c.station_id);
        assert(stations.get(c.station_id).external_keys.some(x=>x.source_id===c.source_id && x.external_id===c.external_id),c.id+' identity mismatch');
      }
    } else assert.equal(c.station_id,null,c.id);
  }
  for (const a of catalog.additions) {
    ref(stations,a.station_id,'addition'); refs(a);
    assert(!confirmed.has(a.station_id),a.station_id+' duplicate addition'); confirmed.add(a.station_id);
  }
  assert.equal(confirmed.size, stations.size,'Stations not accounted for by import or operator');
  for (const c of catalog.conflicts) {ref(stations,c.station_id,c.field);refs(c);ref(sources,c.alternative_source_id,c.field);}
  const anchors = new Set();
  for (const s of catalog.seasons) {
    ref(stations,s.station_id,s.id); refs(s);
    const k=s.station_id+'#'+s.anchor;
    assert(!anchors.has(k),k); anchors.add(k);
    assert(s.years.length && new Set(s.years).size===s.years.length,s.id+' years');
    for (const a of s.activities) {refs(a); if (a.date) assert(s.years.includes(Number(a.date.slice(0,4))),a.id+' date outside season');}
    for (const p of s.participants) refs(p);
    if(s.participants.length) assert(!['Сведений нет','Известна численность'].includes(s.completeness),s.id+' participation');
  }
  for (const d of [...catalog.facilities,...catalog.datasets]) {ref(stations,d.station_id,d.id);refs(d);}
  const locked=index(lock.files,'path','lock');
  for (const f of lock.files) {
    ref(sources,f.source_id,f.path);
    assert(/^(imports|media)\/[a-zA-Z0-9._-]+$/.test(f.path) && !f.path.includes('..'),f.path);
    assert.equal(digest(readFileSync(join(directory,f.path))),f.sha256,'SHA-256 '+f.path);
  }
  const places=lock.files.find(f=>f.source_id==='natural-earth');
  assert.equal(catalog.candidates.filter(c=>c.source_id==='natural-earth').length,places?.selected_count,'Raw candidate count');
  const allowedFiles=new Set();
  for (const m of catalog.media) {
    ref(stations,m.station_id,m.id);
    const src=sources.get(m.source_id);
    assert(src?.rights.link,m.id+' source');
    if (m.file===null) continue;
    assert(src.rights.local_copy,m.id+' local copy forbidden');
    assert(/^[a-z0-9][a-z0-9._-]+\.(jpg|jpeg|webp|png)$/.test(m.file) && basename(m.file)===m.file,'Unsafe media filename '+m.file);
    assert.equal(src.license,m.license,m.id+' license');
    assert.equal(src.license_url,m.license_url,m.id+' license URL');
    const f=locked.get('media/'+m.file);
    assert(f?.source_id===m.source_id,m.id+' media lock');
    if (f.transformed) assert(src.rights.derivative,m.id+' derivative forbidden');
    allowedFiles.add(m.file);
  }
  for (const name of readdirSync(join(directory,'media'))) assert(allowedFiles.has(name),'Unapproved file '+name);
  return catalog;
}
export function loadAccepted() {
  return validateCatalog(readJSON(join(dataDir,'catalog.json')),readJSON(join(dataDir,'data-lock.json')));
}
if (import.meta.url===pathToFileURL(process.argv[1] || '').href) {
  const c=loadAccepted();
  const today=new Date().toISOString().slice(0,10);
  console.log(c.release_id+': '+c.stations.length+' stations, '+c.candidates.length+' reviewed candidates, '+c.media.length+' licensed files.');
  for (const s of c.stations) {
    const state=reviewStatus(s.review_due_on,today);
    if(state!=='current') console.log(s.id+' '+state+' '+(s.review_due_on || 'unknown'));
  }
}
