#!/bin/sh
# Run inside ghcr.io/osgeo/gdal:alpine-small-3.10.3 at the digest in relief-credit.json.
# Inputs: the original Natural Earth .zip, the BAS GeoPackage; output: a portable PNG.
set -eu
archive=$1
coast=$2
output=$3
echo "ff810f5f2747463fd8ffa612b23e5f5e5d593a345218976872b6749610976ab7  $archive" | sha256sum -c -
echo "f2296b13a516aeb90c6a013637defd30bd2f7b38041def8828d7214ff5c8772c  $coast" | sha256sum -c -
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
gdalwarp -q -r bilinear -t_srs EPSG:3031 -te -2800000 -2800000 2800000 2800000 -ts 1200 1200 "/vsizip/$archive/SR_50M.tif" "$scratch/polar.tif"
gdalwarp -q -dstalpha -cutline "$coast" -cl add_coastline_med_res_polygon_v7_13 -cwhere "surface = 'land'" "$scratch/polar.tif" "$scratch/land.tif"
gdal_translate -q -of PNG -co ZLEVEL=9 --config GDAL_PAM_ENABLED NO "$scratch/land.tif" "$output"
