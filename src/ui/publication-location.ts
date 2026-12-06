import Map from 'ol/Map.js';
import View from 'ol/View.js';
import Feature from 'ol/Feature.js';
import {Point, LineString} from 'ol/geom.js';
import VectorSource from 'ol/source/Vector.js';
import VectorLayer from 'ol/layer/Vector.js';
import TopoJSON from 'ol/format/TopoJSON.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import {Style, Stroke, Fill, Circle as CircleStyle} from 'ol/style.js';
import {Zoom} from 'ol/control.js';
import {makeCartography} from '../map/cartography';
import {fromWgs84, toWgs84, polarProjection, polarCode} from '../map/projection.mjs';
import 'ol/ol.css';

export type Position = [number, number];

export function mountLocationPicker(target: HTMLElement, base: string, pick: (point: Position) => void, report: (text: string) => void) {
  const atlas = makeCartography();
  const draft = new VectorSource<Feature<Point | LineString>>({wrapX: false});
  const style = new Style({
    image: new CircleStyle({radius: 5, fill: new Fill({color: '#a54e12'}), stroke: new Stroke({color: 'white', width: 2})}),
    stroke: new Stroke({color: '#a54e12', width: 3, lineDash: [8,5]})
  });
  const view = new View({
    projection: polarProjection, center: [0,0], resolution: 5400000 / Math.min(target.clientWidth || 320, target.clientHeight || 300),
    minResolution: 100, maxResolution: 85000, enableRotation: false
  });
  const map = new Map({target, view, layers: [...atlas.layers, new VectorLayer({source: draft, style})],
    controls: [new Zoom({zoomInTipLabel: 'Приблизить', zoomOutTipLabel: 'Отдалить'})]});
  map.on('singleclick', event => {
    const [lon,lat] = toWgs84(event.coordinate);
    if (!Number.isFinite(lat) || lat > -60 || lat < -90) {report('Выберите точку между 60° и 90° южной широты.'); return;}
    report('');
    pick([Number((((lon + 540) % 360) - 180).toFixed(6)), Number(lat.toFixed(6))]);
  });
  async function load(name: string) {
    const response = await fetch(base + '/' + name);
    if (!response.ok) throw new Error('Не удалось получить основу карты.');
    return response.json();
  }
  Promise.all([load('coast.topo.json'),load('stations.geojson')]).then(([coast,stations]) => {
    atlas.coastSource.addFeatures(new TopoJSON().readFeatures(coast,{dataProjection: polarCode,featureProjection: polarCode}));
    atlas.stationsSource.addFeatures(new GeoJSON().readFeatures(stations,{featureProjection: polarCode}) as Feature<Point>[]);
    target.dataset.ready = 'true';
  }).catch(() => report('Не удалось загрузить основу карты. Координаты можно ввести в поле слева.'));
  return {
    show(points: Position[]) {
      draft.clear();
      const xy = points.map(([lon,lat]) => fromWgs84(lon,lat));
      if (xy.length > 1) draft.addFeature(new Feature(new LineString(xy)));
      draft.addFeatures(xy.map(p => new Feature(new Point(p))));
    }
  };
}
