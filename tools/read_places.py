"""Read Natural Earth's single Point shapefile, matching DBF attributes by record number."""
import json
import struct
import sys
from zipfile import ZipFile


def read_places(path):
    stem = 'ne_10m_populated_places'
    with ZipFile(path) as archive:
        dbf = archive.read(stem + '.dbf')
        shp = archive.read(stem + '.shp')
        if not archive.read(stem + '.prj').startswith(b'GEOGCS["GCS_WGS_1984"'):
            raise ValueError('Unexpected geographic coordinate system')
    count, header, width = struct.unpack_from('<IHH', dbf, 4)
    if count == 0 or len(dbf) < header + count * width or len(shp) != struct.unpack_from('>I', shp, 24)[0] * 2:
        raise ValueError('Incomplete shapefile or attribute table')
    fields = {}
    offset = 1
    for start in range(32, header - 1, 32):
        name = dbf[start:start + 11].split(b'\x00')[0].decode('ascii')
        length = dbf[start + 16]
        fields[name] = slice(offset, offset + length)
        offset += length
    if offset != width:
        raise ValueError('Invalid attribute width')
    result = []
    cursor = 100
    for i in range(count):
        record, words = struct.unpack_from('>II', shp, cursor)
        kind, lon, lat = struct.unpack_from('<Idd', shp, cursor + 8)
        if record != i + 1 or kind != 1 or words != 10 or not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ValueError(f'Invalid point record {record}')
        cursor += 8 + words * 2
        row = dbf[header + i * width:header + (i + 1) * width]
        if row[:1] != b' ':
            raise ValueError('Deleted or unreadable DBF record')
        if lat > -60 or row[fields['FEATURECLA']].strip() != b'Scientific station':
            continue
        result.append({'external_id':row[fields['NE_ID']].decode().strip(), 'name':row[fields['NAME']].decode('utf-8').strip(), 'coordinates':[lon, lat]})
    if cursor != len(shp) or not result or len({v['external_id'] for v in result}) != len(result):
        raise ValueError('Incomplete, empty or duplicate records')
    return sorted(result, key=lambda r: r['external_id'])


if __name__ == '__main__':
    print(json.dumps(read_places(sys.argv[1]), ensure_ascii=False, indent=2))
