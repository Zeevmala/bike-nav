"""Tel Aviv bike-data audit: raw OSM (Geofabrik extract) vs the municipal bike-path layer.

Usage: python tlv_bike_audit.py <tel-aviv.osm.pbf> <out_dir>
Outputs: osm_bike.geojson, municipal.geojson, missing_in_osm.geojson,
         missing_in_muni.geojson, summary.json, summary.md
All lengths in EPSG:2039 (ITM). Matching = length of A within TOL metres of B.
"""
import json, sys, os, requests, osmium, shapely, pandas as pd, geopandas as gpd
import pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as pafs
from shapely import wkb

PBF, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
TOLS = [5, 12, 20]
BBOX = (34.739, 32.025, 34.853, 32.148)
OVERTURE = "overturemaps-us-west-2/release/2026-11-18.0/theme=divisions/type=division_area/"
ARC = "https://gisn.tel-aviv.gov.il/arcgis/rest/services"
LANE_VALUES = {"lane", "track", "share_busway", "opposite_lane", "opposite_track"}
log = {}

# ---- city boundary (Overture divisions, OSM-derived) ----
s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2")
xmin, ymin, xmax, ymax = BBOX
f = ((pc.field(("bbox", "xmin")) < xmax) & (pc.field(("bbox", "xmax")) > xmin)
     & (pc.field(("bbox", "ymin")) < ymax) & (pc.field(("bbox", "ymax")) > ymin)
     & (pc.field("subtype") == "locality"))
div = ds.dataset(OVERTURE, filesystem=s3, format="parquet").to_table(filter=f).to_pandas()
div = div[div.names.map(lambda n: n["primary"]) == "תל־אביב–יפו"]
city = gpd.GeoSeries(div.geometry.map(wkb.loads), crs=4326).to_crs(2039).union_all()

# ---- OSM bike features ----
class H(osmium.SimpleHandler):
    def __init__(s):
        super().__init__(); s.rows = []; s.wkb = osmium.geom.WKBFactory()
    def way(s, w):
        t = {k.k: k.v for k in w.tags}
        hw = t.get("highway")
        if not hw: return
        cat = None
        if hw == "cycleway": cat = "cycleway"
        elif hw in ("path", "footway", "pedestrian", "bridleway") and t.get("bicycle") == "designated":
            cat = "shared_path_designated"
        else:
            side = {t.get(k) for k in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right")}
            if side & LANE_VALUES:
                cat = "on_road_" + ("track" if side & {"track", "opposite_track"} else "lane")
            elif side & {"shared_lane"}:
                cat = "on_road_shared_lane"
        if not cat: return
        try: g = wkb.loads(s.wkb.create_linestring(w), hex=True)
        except Exception: return
        s.rows.append(dict(osm_id=w.id, cat=cat, highway=hw, surface=t.get("surface"),
                           oneway_bicycle=t.get("oneway:bicycle") or t.get("oneway"),
                           name=t.get("name:he") or t.get("name"), geometry=g))
h = H(); h.apply_file(PBF, locations=True)
osm = gpd.GeoDataFrame(h.rows, crs=4326).to_crs(2039)
osm = osm[osm.intersects(city)].copy(); osm["geometry"] = osm.geometry.intersection(city)
osm["km"] = osm.length / 1000
osm.to_crs(4326).to_file(f"{OUT}/osm_bike.geojson")
log["osm_km_by_cat"] = osm.groupby("cat").km.sum().round(1).to_dict()
log["osm_surface_missing_pct"] = round(100 * osm[osm.surface.isna() & ~osm.cat.str.startswith("on_road")].km.sum()
                                       / osm[~osm.cat.str.startswith("on_road")].km.sum(), 1)

# ---- municipal layer: discover on the city's ArcGIS server ----
def get(url, **p):
    p.setdefault("f", "json"); r = requests.get(url, params=p, timeout=120); r.raise_for_status(); return r.json()
cands = []
root = get(ARC)
services = list(root.get("services", []))
for fo in root.get("folders", []):
    try: services += get(f"{ARC}/{fo}").get("services", [])
    except Exception as e: print("folder fail", fo, e)
for sv in services:
    if sv["type"] not in ("MapServer", "FeatureServer"): continue
    url = f"{ARC}/{sv['name']}/{sv['type']}"
    try: info = get(url)
    except Exception: continue
    for l in info.get("layers", []):
        if "אופניים" in l["name"] or "bike" in l["name"].lower() or "bicycle" in l["name"].lower():
            cands.append((url, l["id"], l["name"]))
log["municipal_candidate_layers"] = cands
print("candidates:", cands)
# prefer a line layer named like "שבילי אופניים"
def geomtype(url, lid):
    try: return get(f"{url}/{lid}").get("geometryType")
    except Exception: return None
lines = [c for c in cands if geomtype(c[0], c[1]) == "esriGeometryPolyline"]
pick = next((c for c in lines if "שביל" in c[2]), lines[0] if lines else None)
log["municipal_layer"] = pick
if not pick: raise SystemExit("no municipal bike line layer found: " + json.dumps(cands, ensure_ascii=False))
url, lid, _ = pick
lyr = get(f"{url}/{lid}")
log["municipal_layer_meta"] = {k: lyr.get(k) for k in ("name", "description", "copyrightText", "maxRecordCount")}
log["municipal_fields"] = [x["name"] for x in lyr.get("fields", [])]
feats, off = [], 0
while True:
    r = get(f"{url}/{lid}/query", where="1=1", outFields="*", outSR=2039, returnGeometry="true",
            resultOffset=off, resultRecordCount=1000)
    fs = r.get("features", []);
    for ft in fs:
        paths = (ft.get("geometry") or {}).get("paths")
        if paths: feats.append({**ft["attributes"], "geometry": shapely.MultiLineString(paths)})
    if len(fs) < 1000 or not r.get("exceededTransferLimit", len(fs) == 1000): break
    off += len(fs)
muni = gpd.GeoDataFrame(feats, crs=2039)   # requested outSR=2039 explicitly; no CRS guessing
muni = muni[muni.intersects(city)].copy(); muni["geometry"] = muni.geometry.intersection(city)
muni["km"] = muni.length / 1000
muni.to_crs(4326).to_file(f"{OUT}/municipal.geojson")
log["muni_km"] = round(muni.km.sum(), 1); log["muni_features"] = len(muni)
# attribute breakdown on any type-like field
for fld in [c for c in log["municipal_fields"] if c in muni.columns]:
    if fld != "Shape" and 1 < muni[fld].nunique() <= 25:
        log.setdefault("muni_km_by_field", {})[fld] = muni.groupby(fld).km.sum().round(1).to_dict()

# ---- matching ----
def cov(a, b, tol):
    buf = b.buffer(tol).union_all()
    inside = a.geometry.intersection(buf).length.sum() / 1000
    return inside, a.length.sum() / 1000, buf
sep = osm[~osm.cat.str.startswith("on_road")]
res = {}
for tol in TOLS:
    for name, sub in (("osm_all", osm), ("osm_separated_only", sep)):
        i, t, _ = cov(muni, sub, tol)
        res[f"muni_covered_by_{name}_pct@{tol}m"] = round(100 * i / t, 1)
    i, t, _ = cov(osm, muni, tol)
    res[f"osm_covered_by_muni_pct@{tol}m"] = round(100 * i / t, 1)
    by = {}
    for c, sub in osm.groupby("cat"):
        ii, tt, _ = cov(sub, muni, tol); by[c] = round(100 * ii / tt, 1)
    res[f"osm_cat_in_muni_pct@{tol}m"] = by
log["match"] = res
T = 12
_, _, bo = cov(muni, osm, T); _, _, bm = cov(osm, muni, T)
mo = muni.copy(); mo["geometry"] = muni.geometry.difference(bo); mo = mo[mo.length > 25]
mo["km"] = mo.length / 1000; mo.to_crs(4326).to_file(f"{OUT}/missing_in_osm.geojson")
mm = osm.copy(); mm["geometry"] = osm.geometry.difference(bm); mm = mm[mm.length > 25]
mm["km"] = mm.length / 1000; mm.to_crs(4326).to_file(f"{OUT}/missing_in_muni.geojson")
log["missing_in_osm_km@12m"] = round(mo.km.sum(), 1); log["missing_in_osm_pieces"] = len(mo)
for fld in ("bitzua", "miflas", "direction", "BIKE_FACILITY_CATEGORY"):
    if fld in muni.columns:
        per = {}
        for v, sub in muni.groupby(fld, dropna=False):
            ii, tt, _ = cov(sub, osm, T); per[str(v)] = dict(km=round(tt, 1), osm_pct=round(100 * ii / tt, 1))
        log.setdefault("muni_cov_by_field@12m", {})[fld] = per
        if fld in mo.columns: log.setdefault("missing_in_osm_by_field", {})[fld] = mo.groupby(fld, dropna=False).km.sum().round(1).to_dict()
log["missing_in_muni_km@12m"] = round(mm.km.sum(), 1)
log["missing_in_muni_by_cat"] = mm.groupby("cat").km.sum().round(1).to_dict()
# largest gaps, for the fix list
top = mo.sort_values("km", ascending=False).head(15).to_crs(4326)
log["largest_gaps_in_osm"] = [dict(km=round(r.km, 2), lon=round(r.geometry.centroid.x, 5),
                                   lat=round(r.geometry.centroid.y, 5)) for r in top.itertuples()]
json.dump(log, open(f"{OUT}/summary.json", "w"), ensure_ascii=False, indent=1, default=str)
print(json.dumps(log, ensure_ascii=False, indent=1, default=str))
