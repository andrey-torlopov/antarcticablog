import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import topojson from 'topojson-server';
import wkx from 'wkx';

const sourceHash = 'f2296b13a516aeb90c6a013637defd30bd2f7b38041def8828d7214ff5c8772c';
const record = '96ffb7ba-69a9-4ec3-aede-07e746f1555a';
const table = 'add_coastline_med_res_polygon_v7_13';
const classes = ['land', 'ice shelf', 'ice tongue', 'rumple'];
const quantization = 10_000_000;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

if (process.argv.length !== 4) throw new Error('Использование: node geo/prepare.mjs исходник.gpkg каталог-результата');
const [, , inputFile, outputDir] = process.argv;
if (sha(await readFile(inputFile)) !== sourceHash) throw new Error('Контрольная сумма GeoPackage отличается от принятой версии');

function readMultiPolygon(blob) {
  const header = Buffer.from(blob);
  if (header.toString('ascii', 0, 2) !== 'GP' || header[2] !== 0) throw new Error('Неизвестная версия GeoPackage');
  const flags = header[3];
  const envelopeType = (flags >> 1) & 7;
  const envelopeDoubles = [0, 4, 6, 6, 8][envelopeType];
  const srs = flags & 1 ? header.readInt32LE(4) : header.readInt32BE(4);
  if (flags & 0b00110000 || envelopeDoubles === undefined || srs !== 3031) throw new Error('Некорректная геометрия GeoPackage');
  const geometry = wkx.Geometry.parse(header.subarray(8 + 8 * envelopeDoubles)).toGeoJSON();
  if (geometry.type !== 'MultiPolygon' || geometry.coordinates.length === 0) throw new Error('Ожидается непустой MultiPolygon');
  return geometry;
}

const db = new DatabaseSync(resolve(inputFile), { readOnly: true });
let features;
try {
  const metadata = db.prepare('SELECT * FROM gpkg_geometry_columns WHERE table_name = ?').get(table);
  if (metadata?.srs_id !== 3031 || metadata.geometry_type_name !== 'MULTIPOLYGON') throw new Error('Неверный слой или CRS');
  features = db.prepare('SELECT fid, surface, geom FROM add_coastline_med_res_polygon_v7_13 ORDER BY fid').all().map((row) => {
    if (!classes.includes(row.surface)) throw new Error('Неразобранный класс поверхности: ' + row.surface);
    return { type: 'Feature', id: row.fid, geometry: readMultiPolygon(row.geom), properties: { surface: row.surface } };
  });
} finally {
  db.close();
}

// Build a single topology so features sharing a boundary reference the same arc.
// Quantize in metres before the arc extraction; keep all source rings and islands.
const topology = topojson.topology({ coast: { type: 'FeatureCollection', features } }, quantization);
const bytes = JSON.stringify(topology) + '\n';
const credit = {
  id: 'scar-add',
  title: 'Medium resolution vector polygons of the Antarctic coastline',
  publisher: 'NERC EDS UK Polar Data Centre',
  holder: 'Scientific Committee on Antarctic Research',
  authors: ['Laura Gerrish', 'Louise Ireland', 'Peter Fretwell', 'Peter Cooper', 'Aliaksandra Skachkova'],
  citation: 'Gerrish, L., Ireland, L., Fretwell, P., Cooper, P., & Skachkova, A. (2026). Medium resolution vector polygons of the Antarctic coastline (Version 7.13) [Data set]. NERC EDS UK Polar Data Centre.',
  attribution: 'Data from the SCAR Antarctic Digital Database, 2026',
  version: '7.13',
  published_on: '2026-11-12', fetched_at: '2026-11-28',
  url: 'https://data.bas.ac.uk/items/' + record + '/',
  doi: '10.5285/' + record, license: 'CC BY 4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/',
  source_file: 'add_coastline_med_res_polygon_v7_13.gpkg',
  source_sha256: sourceHash,
  source_url: 'https://ramadda.data.bas.ac.uk/repository/entry/get/add_coastline_med_res_polygon_v7_13.gpkg?entryid=synth%3A96ffb7ba-69a9-4ec3-aede-07e746f1555a%3AL2FkZF9jb2FzdGxpbmVfbWVkX3Jlc19wb2x5Z29uX3Y3XzEzLmdwa2c%3D',
  crs: 'EPSG:3031', unit: 'm', axis_order: ['easting', 'northing'],
  permissions: { local_copy: true, derivative: true, distribute: true },
  changes: 'Полигоны обработаны в исходной полярной проекции. Координаты округлены по единой сетке, общие дуги сохранены один раз. Дополнительное прореживание вершин не применялось. Сохранены исходные кольца, острова и четыре класса поверхности.',
  recipe: { wkx: '0.5.0', topojson_server: '3.0.1', quantization, source_table: table, geometry_simplification: 'quantization only', grid_step_metres: topology.transform.scale },
  output_file: 'coast.topo.json',
  output_sha256: sha(bytes),
  feature_counts: Object.fromEntries(classes.map((name) => [name, features.filter((feature) => feature.properties.surface === name).length]))
};
await mkdir(outputDir, { recursive: true });
await writeFile(resolve(outputDir, credit.output_file), bytes);
await writeFile(resolve(outputDir, 'coast-credit.json'), JSON.stringify(credit, null, 2) + '\n');
console.log(credit.output_sha256, credit.output_file, Buffer.byteLength(bytes), 'bytes', credit.feature_counts);
