import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dataDir,loadAccepted,propertyNames,readJSON} from './validate.mjs';

const coastCredit = fileURLToPath(new URL('../geo/coast-credit.json',import.meta.url));
const reliefCredit = fileURLToPath(new URL('../geo/relief-credit.json',import.meta.url));
const fields = (record, allowed) => Object.fromEntries(allowed.map(key=>[key,record[key]]));
export function releaseViews(catalog) {
  const sources=new Map(catalog.sources.map(s=>[s.id,s]));
  const mapped=catalog.stations.filter(s=>s.coordinates);
  const feature=(s,allowed)=>({type:'Feature',id:s.id,properties:fields(s,allowed),geometry:{type:'Point',coordinates:s.coordinates}});
  const open=mapped.filter(s=>sources.get(s.location.source_id).rights.export);
  return {
    'stations.geojson': {type:'FeatureCollection',features:mapped.map(s=>{
      const f=feature(s,propertyNames);
      f.properties.coordinate_label=s.location.original;
      f.properties.accuracy_m=s.location.accuracy_m;
      return f;
    })},
    'stations-open.geojson': {type:'FeatureCollection',features:open.map(s=>feature(s,s.open_fields))},
    'stations-index.json': catalog.stations.map(s=>({id:s.id,...fields(s,propertyNames),has_point:Boolean(s.coordinates),featured:s.featured})),
    'credits.json': {release_id:catalog.release_id,sources:catalog.sources,media:catalog.media,coast:readJSON(coastCredit),relief:readJSON(reliefCredit),presentation:readJSON(join(dataDir,'presentation-credits.json')),open_fields:[...new Set(open.flatMap(s=>s.open_fields))],open_station_count:open.length}
  };
}
export function writeReleaseData(outputDir) {
  const catalog=loadAccepted();
  const views=releaseViews(catalog);
  mkdirSync(outputDir,{recursive:true});
  for(const [name,value] of Object.entries(views)) writeFileSync(join(outputDir,name),JSON.stringify(value)+'\n');
  mkdirSync(join(outputDir,'media'),{recursive:true});
  for(const m of catalog.media.filter(m=>m.file)) copyFileSync(join(dataDir,'media',m.file),join(outputDir,'media',m.file));
}
if(import.meta.url===pathToFileURL(process.argv[1] || '').href) {
  if(!process.argv[2]) throw new Error('Usage: node tools/export.mjs <release-directory>');
  writeReleaseData(process.argv[2]);
}
