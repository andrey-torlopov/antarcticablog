import proj4 from 'proj4';
import { get, transform } from 'ol/proj.js';
import { register } from 'ol/proj/proj4.js';

export const polarCode = 'EPSG:3031';
export const polarDefinition = '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
proj4.defs(polarCode, polarDefinition);
register(proj4);
const registered = get(polarCode);
if (!registered) throw new Error('Не удалось зарегистрировать проекцию EPSG:3031');
export const polarProjection = registered;
polarProjection.setExtent([-8e6, -8e6, 8e6, 8e6]);
polarProjection.setWorldExtent([-180, -90, 180, -60]);

export const southPole = {
  type: 'Feature',
  id: 'geographic-south-pole',
  geometry: { type: 'Point', coordinates: [0, -90] },
  properties: { name_ru: 'Южный полюс', point_role: 'geographic_pole' }
};

export const fromWgs84 = (lon, lat) => transform([lon, lat], 'EPSG:4326', polarCode);
export const toWgs84 = (coordinate) => transform(coordinate, polarCode, 'EPSG:4326');
