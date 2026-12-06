# Подготовка картографии

Обычная сборка атласа читает принятую геометрию из `geo/coast.topo.json` и отмывку рельефа из `src/map/relief.png`. Оба файла входят в репозиторий. Карта загружает их с того же адреса, что и страницы атласа.

## Берег и шельфы

[Паспорт BAS](https://data.bas.ac.uk/items/96ffb7ba-69a9-4ec3-aede-07e746f1555a/) содержит GeoPackage SCAR ADD версии 7.13. Его SHA-256, ссылка на исходный файл, исходная проекция, основание использования, размер сетки и контрольная сумма производного файла записаны в `geo/coast-credit.json`. Переработка допустима по CC BY 4.0.

Для воспроизведения из корня с `compose.yaml`:

```sh
docker compose run --rm tools node --input-type=module -e 'import {readFile,mkdir,writeFile} from "node:fs/promises"; const {source_url,source_file}=JSON.parse(await readFile("geo/coast-credit.json")); const r=await fetch(source_url); if(!r.ok)throw Error(String(r.status)); await mkdir("work/geo",{recursive:true}); await writeFile("work/geo/"+source_file,new Uint8Array(await r.arrayBuffer()));'
docker compose run --rm tools node geo/prepare.mjs work/geo/add_coastline_med_res_polygon_v7_13.gpkg work/geo/candidate
docker compose run --rm tools node --test tests/geography.test.mjs
```

Скрипт отклоняет чужой SHA-256 и проверяет таблицу и CRS. Узлы одного TopoJSON построены сразу для всех классов. Координаты остаются в метрах EPSG:3031, кольца общих границ ссылаются на одни и те же дуги. Интервал округления меньше метра. Численный тест проверяет полюс, стандартную параллель, обратное преобразование пилотов, островные кольца и типы поверхностей. До принятия редактор сопоставляет хеш кандидата с действующим файлом и проверяет визуальные изменения на карте.

## Отмывка рельефа

[Источник Natural Earth](https://www.naturalearthdata.com/downloads/50m-raster-data/50m-shaded-relief/) распространяет глобальный растр в общественном достоянии. Производная карта использует маску суши SCAR ADD. Паспорт и параметры хранятся в `geo/relief-credit.json`. Разрешение обзорной отмывки приблизительно 4,7 км/пиксель. Хранить оба исходных файла в редакционном рабочем каталоге.

```sh
docker compose run --rm tools node --input-type=module -e 'import {readFile,mkdir,writeFile} from "node:fs/promises"; const {source_url}=JSON.parse(await readFile("geo/relief-credit.json")); const r=await fetch(source_url); if(!r.ok)throw Error(String(r.status)); await mkdir("work/geo",{recursive:true}); await writeFile("work/geo/relief.zip",new Uint8Array(await r.arrayBuffer()));'
docker run --rm --network none -v "$PWD/work/geo:/work" -v "$PWD/geo/relief.sh:/recipe.sh:ro" ghcr.io/osgeo/gdal:alpine-small-3.10.3@sha256:edc541ba5926dbf7d4447a103aa5a22c9eaf11e635d9b6c705b87f9e31a7227a sh /recipe.sh /work/relief.zip /work/add_coastline_med_res_polygon_v7_13.gpkg /work/candidate/relief.png
```

Принятый растр проверяется по SHA-256 в том же тесте географии. Выдача новых картографических файлов требует нового идентификатора выпуска.
