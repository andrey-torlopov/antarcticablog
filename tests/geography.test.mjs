import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import TopoJSON from 'ol/format/TopoJSON.js';
import { fromWgs84, toWgs84, polarCode, southPole } from '../src/map/projection.mjs';

const near = (observed, expected, tolerance) => assert.ok(
  Math.abs(observed - expected) <= tolerance,
  'Ожидалось ' + expected + ' ± ' + tolerance + ', получено ' + observed
);

test('AT-02 · Проекция и порядок осей WGS84 → EPSG:3031', () => {
  assert.equal(southPole.id, 'geographic-south-pole');
  const pole = fromWgs84(...southPole.geometry.coordinates);
  near(pole[0], 0, 1); near(pole[1], 0, 1);
  near(toWgs84(pole)[1], -90, 1e-6);
  // Independent ellipsoid calculation in §4 of lab/spec_0.md.
  const radius = 2082760.109;
  const meridian0 = fromWgs84(0,-71);
  near(meridian0[0],0,1); near(meridian0[1],radius,1);
  const meridian90 = fromWgs84(90,-71);
  near(meridian90[0],radius,1); near(meridian90[1],0,1);
  for (const [lon,lat] of [[106.8, -(78+28/60)], [139.2728,-89.9975]]) {
    const back = toWgs84(fromWgs84(lon,lat));
    near(back[0],lon,1e-6); near(back[1],lat,1e-6);
  }
});

test('AT-02 · Происхождение и топология береговой линии BAS', async () => {
  const bytes = await readFile(new URL('../geo/coast.topo.json', import.meta.url));
  const credit = JSON.parse(await readFile(new URL('../geo/coast-credit.json', import.meta.url)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), credit.output_sha256);
  assert.equal(credit.crs,polarCode);
  const topo = JSON.parse(bytes);
  const features = new TopoJSON().readFeatures(topo,{dataProjection:polarCode,featureProjection:polarCode});
  const surfaceCounts = {};
  for (const feature of features) {
    const surface = feature.get('surface');
    surfaceCounts[surface] = (surfaceCounts[surface] || 0) + 1;
  }
  assert.deepEqual(surfaceCounts,credit.feature_counts);
  const findSurface = (lon,lat,surface) => features.some(f => f.get('surface')===surface && f.getGeometry().intersectsCoordinate(fromWgs84(lon,lat)));
  assert.ok(findSurface(0,-90,'land'), 'Полюс должен лежать на суше');
  assert.ok(findSurface(-167,-81,'ice shelf'),'Шельф Росса');
  assert.ok(findSurface(-65,-66,'land'),'Антарктический полуостров');
  const usedArcs = topo.objects.coast.geometries.flatMap(g => g.arcs.flat(Infinity).map(a => a < 0 ? ~a : a));
  assert.ok(new Set(usedArcs).size < usedArcs.length,'Общие границы должны ссылаться на одни дуги');
  assert.ok(features.some(f => f.getGeometry().getCoordinates().some(polygon => polygon.length > 1)), 'Сохранены внутренние кольца');
});

test('AT-02 · Производный растр рельефа соответствует зафиксированному источнику', async () => {
  const bytes = await readFile(new URL('../src/map/relief.png', import.meta.url));
  const credit = JSON.parse(await readFile(new URL('../geo/relief-credit.json', import.meta.url)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),credit.output_sha256);
});
