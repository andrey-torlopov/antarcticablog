import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {dataDir, digest, readJSON, reviewStatus, validateCatalog} from './validate.mjs';

const rawReader=fileURLToPath(new URL('read_places.py',import.meta.url));
const save=(file,value)=>writeFileSync(file,JSON.stringify(value,null,2)+'\n');
function copyRevision(src,dest) {
  mkdirSync(dest,{recursive:true});
  for(const entry of readdirSync(src,{withFileTypes:true})) {
    const from=join(src,entry.name), to=join(dest,entry.name);
    if(entry.isDirectory()) copyRevision(from,to);
    else if(entry.isFile()) copyFileSync(from,to);
    else throw new Error('Unexpected entry in revision: '+entry.name);
  }
}
function compare(oldRows,newRows,key,fields) {
  const before=new Map(oldRows.map(row=>[key(row),row]));
  const after=new Map(newRows.map(row=>[key(row),row]));
  const rows=[];
  for(const id of [...new Set([...before.keys(),...after.keys()])].sort()) {
    if(!after.has(id)){rows.push({id,change:'missing'});continue;}
    if(!before.has(id)){rows.push({id,change:'added'});continue;}
    const changed=fields.filter(f=>JSON.stringify(before.get(id)[f])!==JSON.stringify(after.get(id)[f]));
    if(changed.length) rows.push({id,change:'modified',fields:changed,previous:before.get(id),candidate:after.get(id)});
  }
  return rows;
}
export function editorialDiff(before,after) {
  const result={};
  for(const name of ['stations','sources','operators','media','datasets','seasons','facilities','claims','candidates','conflicts','additions']){
    const fields=[...new Set([...before[name],...after[name]].flatMap(Object.keys))].filter(k=>k!=='id');
    result[name]=compare(before[name],after[name],v=>v.id || v.station_id+':'+(v.field || ''),fields);
  }
  return result;
}
function readInput(archive) {
  return JSON.parse(execFileSync('python3',[rawReader,archive],{encoding:'utf8',maxBuffer:16*1024*1024}));
}
export function validateRaw(c,lock,dir) {
  const source=lock.files.find(f=>f.source_id==='natural-earth');
  const imported=readInput(join(dir,source.path));
  assert.equal(imported.length,source.selected_count,'Unexpected number of input records');
  const candidates=c.candidates.filter(row=>row.source_id==='natural-earth');
  assert.deepEqual(compare(imported,candidates,r=>r.external_id,['name','coordinates']),[],'Candidate register diverges from shapefile');
}
async function download(url,limit) {
  assert(url.startsWith('https://'),'HTTPS source required');
  const response=await fetch(url,{signal:AbortSignal.timeout(45000),headers:{'User-Agent':'AntarcticStationsAtlas/1.0 (editorial source check)'}});
  if(!response.ok) throw new Error(response.status+' '+url);
  const pieces=[]; let size=0;
  for await(const chunk of response.body) {
    size+=chunk.length;
    if(size>limit) throw new Error('Source exceeds size limit: '+url);
    pieces.push(chunk);
  }
  if(!size) throw new Error('Empty response: '+url);
  return Buffer.concat(pieces);
}
function basRows(bytes) {
  const doc=JSON.parse(bytes);
  assert(doc.type==='FeatureCollection' && doc.features?.length && !doc.exceededTransferLimit,'Incomplete BAS FeatureCollection');
  const seen=new Set();
  return doc.features.flatMap(feature=>{
    const {name,siteid,type,seasonality,source,updated_at}=feature.properties;
    const [lon,lat]=feature.geometry.coordinates;
    assert(feature.geometry.type==='Point' && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon)<=180 && Math.abs(lat)<=90,'Invalid BAS point');
    if(lat>-60 || type!=='Research Station') return [];
    assert(name && siteid && !seen.has(siteid),'Missing or repeated BAS identifier');seen.add(siteid);
    return [{id:siteid,name,type,seasonality,source,updated_at,coordinates:[lon,lat]}];
  });
}
export async function prepare(opts={}) {
  const dir=opts.dataRoot || dataDir;
  const live=realpathSync(join(dir,'current'));
  const current=readJSON(join(live,'catalog.json'));
  const previous=readJSON(join(live,'data-lock.json'));
  validateCatalog(current,previous,live); validateRaw(current,previous,live);
  const lock=structuredClone(previous);
  const c=opts.propose ? readJSON(opts.propose) : structuredClone(current);
  assert(c.release_id===current.release_id,'Proposals must be based on the selected release');
  const output=resolve(opts.work || 'work');mkdirSync(output,{recursive:true});
  const temp=mkdtempSync(join(output,'.import-'));
  try {
    copyRevision(live,join(temp,'revision'));
    const folder=join(temp,'revision');
    const places=lock.files.find(f=>f.source_id==='natural-earth');
    const archive=opts.archive ? readFileSync(opts.archive) : opts.offline ? readFileSync(join(live,places.path)) : await download(opts.url || places.url,32*1024*1024);
    const checksum=digest(archive);
    if(checksum!==places.sha256) assert(opts.sha256===checksum && opts.count && opts.version && opts.url,'Unexpected archive. Verify and supply --sha256 --count --version --url.');
    if(opts.sha256) assert.equal(checksum,opts.sha256,'Incorrect source checksum');
    const oldPoints=readInput(join(live,places.path));
    writeFileSync(join(folder,places.path),archive);
    const points=readInput(join(folder,places.path));
    assert.equal(points.length,Number(opts.count || places.selected_count),'Input count differs from independent expected count');
    const rawDiff=compare(oldPoints,points,p=>p.external_id,['name','coordinates']);
    Object.assign(places,{sha256:checksum,selected_count:points.length,version:opts.version || places.version,url:opts.url || places.url});
    const prior=new Map(c.candidates.filter(x=>x.source_id==='natural-earth').map(x=>[x.external_id,x]));
    const retained=c.candidates.filter(x=>x.source_id!=='natural-earth');
    const candidateIds=new Set(points.map(x=>x.external_id));
    const removed=c.candidates.filter(x=>x.source_id==='natural-earth' && !candidateIds.has(x.external_id));
    for(const row of removed.filter(r=>r.decision==='confirmed')) {
      if(!c.additions.some(a=>a.station_id===row.station_id)) c.additions.push({station_id:row.station_id,source_ids:c.stations.find(s=>s.id===row.station_id).source_ids,reason:'Исчезновение строки источника. Сохранена карточка предыдущего выпуска. Требуется редакционное решение.'});
    }
    c.candidates=[...retained,...points.map(p=>({...prior.get(p.external_id) || {id:'ne-'+p.external_id,source_id:'natural-earth',decision:'needs_source',station_id:null,reason:'Новая запись ожидает проверки у оператора.'},...p}))];
    const bas=lock.files.find(f=>f.source_id==='bas-data');
    const oldBas=readFileSync(join(live,bas.path));
    const newBas=opts.bas ? readFileSync(opts.bas) : opts.offline ? oldBas : await download(bas.url,8*1024*1024);
    const oldFeatures=basRows(oldBas), newFeatures=basRows(newBas);
    if(newFeatures.length<oldFeatures.length && !opts['bas-count']) throw new Error('BAS source shrank. Supply independently checked --bas-count.');
    if(opts['bas-count']) assert.equal(newFeatures.length,Number(opts['bas-count']),'BAS count differs from reviewed count');
    const basDiff=compare(oldFeatures,newFeatures,x=>x.id,['coordinates','updated_at','name','seasonality','type','source']);
    writeFileSync(join(folder,bas.path),newBas);bas.sha256=digest(newBas);
    save(join(folder,'catalog.json'),c);save(join(folder,'data-lock.json'),lock);
    const latestDate=new Date().toISOString().slice(0,10);
    const report={
      base_release:current.release_id,base_catalog_sha256:digest(readFileSync(join(live,'catalog.json'))),
      fetched_at:new Date().toISOString(),origin:opts.offline?'local':'upstream',input_count:points.length,
      natural_earth:rawDiff,bas:basDiff,editorial:editorialDiff(current,c),
      source_changes:compare(previous.files,lock.files,x=>x.source_id,['version','url','sha256','selected_count']),
      review_queue:c.stations.filter(s=>reviewStatus(s.review_due_on,latestDate)!=='current').map(s=>({id:s.id,due:s.review_due_on,state:reviewStatus(s.review_due_on,latestDate)}))
    };
    validateCatalog(c,lock,folder); validateRaw(c,lock,folder);
    save(join(temp,'report.json'),report);
    const baseKey=digest(Buffer.from(JSON.stringify([report.base_catalog_sha256,c,lock]))).slice(0,20);
    const target=join(output,'candidate-'+baseKey);
    try {renameSync(temp,target);} catch(e) {
      if(!['EEXIST','ENOTEMPTY'].includes(e.code)) throw e;
      // Rechecking identical input preserves any editor changes already made in that candidate.
    }
    return {path:target,report};
  } finally {rmSync(temp,{force:true,recursive:true});}
}
export function accept(folder,{dataRoot=dataDir,release,reviewer,reason}) {
  assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(release || '') && reviewer?.trim() && reason?.trim(),'Supply --release, --reviewer and --reason');
  const guard=join(dataRoot,'.accepting');
  mkdirSync(guard); // Exclusive across processes and containers sharing the checkout.
  let staged;
  try {
    const report=readJSON(join(folder,'report.json'));
    const live=realpathSync(join(dataRoot,'current'));
    const before=readJSON(join(live,'catalog.json'));
    assert(report.base_release===before.release_id && report.base_catalog_sha256===digest(readFileSync(join(live,'catalog.json'))),'Base release changed; rebase candidate first');
    assert(release!==before.release_id,'Release ID must be new');
    const revisions=join(dataRoot,'revisions');
    const dest=join(revisions,release);assert(!existsSync(dest),'Release already exists');
    staged=mkdtempSync(join(revisions,'.staging-'));
    copyRevision(join(folder,'revision'),staged);
    const c=readJSON(join(staged,'catalog.json'));
    assert(c.release_id===before.release_id,'Invalid candidate baseline');
    assert(before.stations.every(s=>c.stations.some(current=>current.id===s.id && current.slug===s.slug)),'Source disappearance must preserve station identity');
    assert(before.seasons.every(s=>c.seasons.some(current=>current.id===s.id)),'Source disappearance must preserve history');
    const lock=readJSON(join(staged,'data-lock.json'));
    const changes=editorialDiff(before,c);
    assert(Object.values(changes).some(rows=>rows.length) || JSON.stringify(readJSON(join(live,'data-lock.json')))!==JSON.stringify(lock),'No changes to accept');
    c.release_id=release;c.published_at=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    validateCatalog(c,lock,staged);validateRaw(c,lock,staged);
    save(join(staged,'catalog.json'),c);
    save(join(staged,'decision.json'),{previous_release:before.release_id,accepted_at:c.published_at,reviewer,reason,editorial:changes,natural_earth:report.natural_earth,bas:report.bas});
    renameSync(staged,dest);
    const pointer=join(guard,'current');
    symlinkSync(relative(dataRoot,dest),pointer);
    renameSync(pointer,join(dataRoot,'current'));
    return release;
  } finally {
    if(staged) rmSync(staged,{recursive:true,force:true});
    rmSync(guard,{recursive:true,force:true});
  }
}
if(import.meta.url===pathToFileURL(process.argv[1] || '').href) {
  const {values}=parseArgs({options:Object.fromEntries([
    ...['archive','sha256','count','version','url','bas','bas-count','work','propose','accept','release','reviewer','reason'].map(k=>[k,{type:'string'}]),
    ['offline',{type:'boolean'}]
  ])});
  if(values.accept) console.log('Принят выпуск',accept(resolve(values.accept),values));
  else {
    const {path,report}=await prepare(values);
    console.log('Базовый выпуск',report.base_release,'· входных точек',report.input_count,'· изменений Natural Earth',report.natural_earth.length,'· изменений BAS',report.bas.length);
    console.log('Кандидат и отчёт:',path);
    console.log('Требуют внимания:',report.review_queue.map(v=>v.id).join(', ') || 'нет');
  }
}
