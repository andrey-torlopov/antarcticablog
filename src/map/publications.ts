import Feature from 'ol/Feature.js';
import { LineString, Point } from 'ol/geom.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import { Circle as CircleStyle, Fill, Icon, Stroke, Style } from 'ol/style.js';
import { fromWgs84 } from './projection.mjs';

export type EventPhoto = {url: string; caption: string};
type MapRecord = {
  id: string;
  title: string;
  text: string;
  stationId: string | null;
  coordinates: [number, number][];
  color: string | null;
  photoUrl: string | null;
};

export type Publication = MapRecord & (
  {kind: 'route' | 'photo' | 'note'} |
  {kind: 'event'; photos: EventPhoto[]; routeIds: string[]}
);

export const publicationLabels = {route: 'Маршрут', photo: 'Фотография', note: 'Заметка', event: 'Событие'};
export type PublicationFeature = Feature<Point | LineString>;

const paths = {
  event: '<path d="M7.5 19V5.5c4-3 5.5 3 10 0v7c-4.5 3-6-3-10 0"/>',
  photo: '<path d="M5 8h4l1-2h4l1 2h4v10H5z"/><circle cx="12" cy="12.5" r="2.7"/>',
  note: '<path d="M7 5h10v14H7zM10 9h4m-4 3h4m-4 3h2"/>'
};
function pin(kind: keyof typeof paths, color: string) {
  const shape = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<circle cx="12" cy="12" r="11" fill="' + color + '" stroke="white" stroke-width="1.5"/>' +
    '<g fill="none" stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + paths[kind] + '</g></svg>';
  return new Style({zIndex:5,image: new Icon({src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(shape)})});
}
const symbols = {event: pin('event', '#743968'), photo: pin('photo', '#344a80'), note: pin('note', '#98461f')};
const highlight = new Style({zIndex:4,image: new CircleStyle({radius:15, fill:new Fill({color:'#fff'}), stroke:new Stroke({width:2, color:'#274452'})})});

export function makePublicationLayer() {
  const source = new VectorSource<PublicationFeature>({wrapX:false});
  let selected: string | null = null;
  const routeStyles = new Map<string, Style[]>();
  const layer = new VectorLayer({source, style(feature) {
    const publication: Publication = feature.get('publication');
    const chosen = publication.id === selected;
    if (publication.kind !== 'route') return chosen ? [highlight, symbols[publication.kind]] : symbols[publication.kind];
    const ink = publication.color || '#79426a';
    const key = ink + (chosen ? ':selected' : '');
    if (!routeStyles.has(key)) {
      routeStyles.set(key, [
        new Style({zIndex:chosen ? 2 : 0, stroke: new Stroke({color:'rgba(255,255,255,.92)', width:chosen ? 7 : 5, lineDash:[7,7], lineCap:'butt'})}),
        new Style({zIndex:chosen ? 3 : 1, stroke: new Stroke({color:ink, width:chosen ? 4.5 : 3, lineDash:[7,7], lineCap:'butt'})})
      ]);
    }
    return routeStyles.get(key);
  }});
  function replace(entries: Publication[]) {
    const features = entries.map(publication => {
      const points = publication.coordinates.map(([lon,lat]) => fromWgs84(lon,lat));
      const geometry = publication.kind === 'route' ? new LineString(points) : new Point(points[0]);
      const feature = new Feature({geometry, publication});
      feature.setId('publication:' + publication.id);
      return feature;
    });
    source.clear(true);
    source.addFeatures(features);
  }
  return {
    layer, replace,
    related(item: Publication): Publication[] {
      if (item.kind === 'event') {
        return item.routeIds.flatMap(id => {
          const route: Publication | undefined = this.get(id)?.get('publication');
          return route?.kind === 'route' ? [route] : [];
        });
      }
      if (item.kind !== 'route') return [];
      return source.getFeatures().map(f => f.get('publication') as Publication)
        .filter(p => p.kind === 'event' && p.routeIds.includes(item.id));
    },
    get(id:string) { return source.getFeatureById('publication:' + id) as PublicationFeature | null; },
    select(id:string | null) { if (selected !== id) { selected = id; layer.changed(); } }
  };
}
