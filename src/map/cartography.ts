import Feature from 'ol/Feature.js';
import type { FeatureLike } from 'ol/Feature.js';
import { Point, LineString } from 'ol/geom.js';
import VectorSource from 'ol/source/Vector.js';
import Static from 'ol/source/ImageStatic.js';
import VectorLayer from 'ol/layer/Vector.js';
import ImageLayer from 'ol/layer/Image.js';
import { Circle as CircleStyle, Fill, RegularShape, Stroke, Style, Text } from 'ol/style.js';
import { fromWgs84, polarCode, southPole } from './projection.mjs';
import reliefUrl from './relief.png?url';

const color = (value: string) => new Fill({color: value});
const line = (value: string, width: number) => new Stroke({color: value, width});

function polarGrid() {
  const lines: Feature<LineString>[] = [];
  const labels: Feature<Point>[] = [];
  for (let lon = -180; lon < 180; lon += 15) {
    lines.push(new Feature({geometry: new LineString([fromWgs84(lon, -90), fromWgs84(lon, -44)]), major: lon % 30 === 0}));
    if (lon % 30 === 0) {
      const hemisphere = lon === 0 || lon === -180 ? '' : lon < 0 ? ' з. д.' : ' в. д.';
      labels.push(new Feature({geometry: new Point(fromWgs84(lon, -64.5)), name: Math.abs(lon) + '°' + hemisphere, kind: 'grid', longitude: lon}));
    }
  }
  for (let lat = -85; lat <= -50; lat += 5) {
    const ring = [];
    for (let lon = -180; lon <= 180; lon += 2) ring.push(fromWgs84(lon, lat));
    lines.push(new Feature({geometry: new LineString(ring), major: lat % 10 === 0}));
  }
  return {lines, labels};
}

function place(lon: number, lat: number, name: string, kind: string, angle = 0) {
  return new Feature({geometry: new Point(fromWgs84(lon, lat)), name, kind, angle});
}

function shelfHatch() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#e8f2f4';
  ctx.fillRect(0, 0, 8, 8);
  ctx.strokeStyle = '#bad6dd';
  ctx.lineWidth = .65;
  ctx.beginPath();
  ctx.moveTo(-1, 1); ctx.lineTo(1, -1);
  ctx.moveTo(-1, 9); ctx.lineTo(9, -1);
  ctx.moveTo(7, 9); ctx.lineTo(9, 7);
  ctx.stroke();
  return ctx.createPattern(canvas, 'repeat')!;
}

export function makeCartography() {
  const coastSource = new VectorSource({wrapX: false});
  const coastStyles: Record<string, Style> = {
    land: new Style({ fill: color('#f9fbf8'), stroke: line('#6f9ca9', 1.15), zIndex: 2 }),
    rumple: new Style({ fill: color('#e1e9e6'), stroke: line('#91acb3', .6), zIndex: 2 }),
    'ice shelf': new Style({fill: new Fill({color:shelfHatch()}), stroke: line('#91b5c0', .8)}),
    'ice tongue': new Style({fill: color('#e6f4f6'), stroke: line('#83aebb', .8)})
  };
  const land = new VectorLayer({ source: coastSource, style: f => ['land', 'rumple'].includes(f.get('surface')) ? coastStyles[f.get('surface')] : undefined });
  const shelves = new VectorLayer({ source: coastSource, style: f => ['ice shelf','ice tongue'].includes(f.get('surface')) ? coastStyles[f.get('surface')] : undefined });
  const relief = new ImageLayer({ opacity: .64, source: new Static({url: reliefUrl, projection: polarCode, imageExtent: [-2800000,-2800000,2800000,2800000], interpolate: true}) });
  const gridData = polarGrid();
  const gridMajor = new Style({stroke: new Stroke({color: 'rgba(100,150,166,.37)', width: .8, lineDash:[3,4]})});
  const gridMinor = new Style({stroke: new Stroke({color: 'rgba(104,154,170,.24)', width: .65, lineDash:[2,5]})});
  const grid = new VectorLayer({source:new VectorSource({features:gridData.lines, wrapX:false}), style:f=> f.get('major') ? gridMajor : gridMinor});
  const namedPlaces = [
    place(48, -82.3, 'А Н Т А Р К Т И Д А', 'continent', -.12),
    place(-44, -69.4, 'Море Уэдделла', 'sea', -.31),
    place(176, -72.2, 'Море Росса', 'sea', .12),
    place(-107, -69.1, 'Море Амундсена', 'sea', -.13),
    place(112, -63.1, 'Море Моусона', 'sea', -.30),
    place(65, -58, 'Ю Ж Н Ы Й    О К Е А Н', 'ocean', .27),
    place(-110, -81.5, 'Земля Мэри Бэрд', 'region', -.42),
    place(24, -75, 'Земля Королевы Мод', 'region', .16),
    place(-60, -79.6, 'Шельф Ронне', 'shelf', -.3),
    place(-173, -81.3, 'Шельф Росса', 'shelf', .12)
  ];
  const labelStyleCache = new WeakMap<FeatureLike, Style>();
  function labelLayer(features: Feature<Point>[]) {
    return new VectorLayer({
    source:new VectorSource({features,wrapX:false}), declutter: true,
    style(f,resolution) {
      const kind = f.get('kind');
      if (resolution > 15000 && ((kind === 'grid' && [60,90,120].includes(Math.abs(f.get('longitude')))) || ['Море Амундсена','Море Моусона'].includes(f.get('name')))) return;
      if ((kind === 'continent' && resolution < 3000) || (['region', 'shelf'].includes(kind) && resolution > 6000)) return;
      if (!labelStyleCache.has(f)) {
        const gridLabel = kind === 'grid';
        const font = kind === 'continent' ? '500 17px Georgia, serif' : kind === 'ocean' ? 'italic 13px Georgia, serif' : gridLabel ? '9px Inter, sans-serif' : 'italic 13px Georgia, serif';
        const ink = kind === 'continent' ? '#586b70' : gridLabel ? '#537888' : kind === 'region' ? '#697a79' : '#517887';
        labelStyleCache.set(f,new Style({text:new Text({text:f.get('name'),font,rotation:f.get('angle') || 0,fill:color(ink),stroke:line(gridLabel ? 'rgba(229,241,244,.7)' : 'rgba(240,246,246,.65)',2.8),overflow:true})}));
      }
      return labelStyleCache.get(f);
    }
    });
  }
  const labels = labelLayer(namedPlaces);
  const gridNumbers = labelLayer(gridData.labels);

  const stationsSource = new VectorSource<Feature<Point>>({wrapX:false});
  const poleFeature = new Feature({geometry: new Point(fromWgs84(southPole.geometry.coordinates[0], southPole.geometry.coordinates[1])), ...southPole.properties});
  poleFeature.setId(southPole.id);
  const poleSource = new VectorSource({features:[poleFeature],wrapX:false});
  let selected: string | null = null;
  let visible: Set<string> | null = null;
  const styleCache = new Map<string, Style[]>();
  const prominent = new Set(['vostok', 'mcmurdo', 'rothera', 'casey', 'mawson']);
  function symbol(feature: FeatureLike, resolution: number) {
    const id = String(feature.getId());
    const isPole = id === southPole.id;
    if (!isPole && visible && !visible.has(id)) return;
    const chosen = id === selected;
    const label = (isPole || chosen || resolution < 3800 || prominent.has(id)) ? feature.get('name_ru') : '';
    const compact = resolution > 15000;
    const key = [id,chosen,label,compact].join(':');
    const cached = styleCache.get(key);
    if (cached) return cached;
    const seasonal = feature.get('seasonality') === 'seasonal';
    const yearly = feature.get('seasonality') === 'year_round';
    const ink = isPole ? '#354d62' : seasonal ? '#b87032' : yearly ? '#147b85' : '#596c7b';
    const stroke = line('#ffffff',1.7);
    const image = isPole ? new RegularShape({points:4,radius:8,radius2:2,fill:color(ink),stroke:line('#fff',1.1)}) :
        yearly ? new CircleStyle({radius:5, fill:color(ink),stroke}) :
        new RegularShape({points:4,radius:6.3,angle:seasonal ? 0 : Math.PI/4,fill:color(ink),stroke});
    const styles = [
      new Style({image:new CircleStyle({radius:chosen ? 11 : 7,fill:color(chosen ? 'rgba(221,120,59,.22)' : 'rgba(255,255,255,.30)'),stroke:line(chosen ? '#cb702b' : 'rgba(76,114,129,.38)',chosen ? 1.7 : .75)}), zIndex:chosen ? 9 : 1}),
      new Style({image, zIndex:chosen ? 11 : isPole ? 6 : 3})
    ];
    if (label) {
      const westSide = ['mcmurdo','mawson','casey'].includes(id) || (compact ? isPole : id === 'rothera');
      styles.push(new Style({text:new Text({
        text:label,font:(chosen ? 'bold ' : '500 ') + '11px Inter, Arial, sans-serif', textAlign:westSide ? 'right' : 'left',
        offsetX:westSide ? -10 : 10, offsetY:isPole && !compact ? 10 : -5,fill:color(chosen ? '#734811' : '#2e4753'),
        stroke:line('#f9fbf8',3),overflow:true
      }), zIndex:chosen ? 12 : 7}));
    }
    styleCache.set(key,styles);
    return styles;
  }
  const stations = new VectorLayer({source:stationsSource,style:symbol, renderBuffer:40});
  const pole = new VectorLayer({source:poleSource,style:symbol});
  return {
    layers:[shelves, land, relief, grid, gridNumbers, labels, stations, pole],
    coastSource, stationsSource, poleFeature, stations, pole,
    layerGroups:[
      {label:'Станции',layers:[stations]}, {label:'Южный полюс',layers:[pole]},
      {label:'Суша и рельеф',layers:[land,relief]}, {label:'Шельфовые льды',layers:[shelves]},
      {label:'Координатная сетка',layers:[grid,gridNumbers]}, {label:'Названия мест',layers:[labels]}
    ],
    setVisible(ids: string[] | null) {visible=ids === null ? null : new Set(ids); stations.changed();},
    setSelected(id: string | null) {selected=id; stations.changed(); pole.changed();}
  };
}
