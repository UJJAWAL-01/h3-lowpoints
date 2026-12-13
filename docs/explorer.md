# The explorer

The explorer is a web map of every closed depression on land in the lower 48 US states, with a
rain simulator. It runs entirely in your browser: there is no account and no server of our own.
The map data is read from public files (see [Data and files](#data-and-files)), and the place
search runs on your device, so nothing you type is sent anywhere.

It is for exploring and learning. It is **not a flood map, forecast or warning**, and not advice
of any kind. See [Accuracy and limits](limitations.md) and the disclaimer in the app.

## The layout

- **The cover.** Opening the explorer's plain address shows a cover first: what the map is, what
  you can find out, how to use it and what it is not. From there: **Open the map** (or the close
  cross in its corner, or Escape), a guided tour of New York City or Austin, or the one-minute guide. A link to a place, a depression, a storm or
  a tour opens the map directly. "Don't show this cover again on this device" keeps it away on
  that browser (stored in the browser only).
- **The sidebar** (on the left; on a phone, a sheet that slides up from the bottom) has the name, the
  place search and four tabs:
  - **Layers**: what the map shows. Colour by (depth, seen wet, seen flooded, grade), which
    depressions to show (all, hide likely drained, grade A or B only, or More filters), the level, the view (flat,
    columns, wells), the street map (quiet by default, so the depressions stand out; detailed on
    request, with parks, road colours and places), and the flood reports.
  - **Storm**: the rain simulator's settings and its result for the view.
  - **Details**: the selected depression or hexagon. With nothing selected: the national figures
    and the links. A dot on the tab marks a selection.
  - **Table**: the depressions in view, to sort, open and download (see below).

  The line "For exploration only. Not a flood map, forecast or advice." stays at the foot of the
  sidebar (on a phone, just under the tabs, so it shows with the sheet lowered or raised), with
  the disclaimer. At its top, **m** / **ft** switches the units, **Tour** starts a
  guided tour of New York City or Austin, **Guide** opens the guide and **About** has the sources,
  method, evidence and disclaimer.
- **On the map**: zoom, north up (shown when the map is tilted or turned), your location and the whole country, top right;
  the legend for the colours shown now, bottom left; while a storm runs, its timeline and Play
  button along the bottom.
- **The status bar** (computers only), along the bottom: the latitude and longitude under the
  pointer (or of the map's centre), the H3 cell there at the level drawn, the zoom, a scale and the
  credits.

## What the map shows

The map is drawn on [H3](concepts.md) hexagons. The level (H3 resolution) follows the zoom, or you
choose it under Level in the Layers tab: Auto, Country (levels 4 to 6, chosen by the zoom), Region
(8), City (9) or Street (10). Choosing a level of the other scale zooms the map there. A chosen
level holds while you zoom within its scale (country, or city and street) and gives way to Auto
when you zoom to the other.

| Levels | Each hexagon shows |
|---|---|
| 4, 5, 6 (country to region) | The share of the hexagon's area that lies in depressions, and the number of depressions whose lowest point is in it |
| 8, 9 (city) | The share of the hexagon in depressions; a click opens the depression with the most area in it |
| 10 (street) | How deep water stands at the hexagon's deepest point when its depression is full |

Depth and share are drawn in one ramp, light ochre to dark umber (one hue getting darker, so it reads in
greyscale and for colour-blind visitors); blue is kept for water. The pointed-at hexagon gets an ink
outline on a white halo; the selected depression a stronger one.

Depth when full is measured **down from the depression's rim**, the level at which water spills
out: it is never measured from sea level. Elevations come from the USGS 3DEP 30 m bare-earth
model (NAVD 88), whose vertical error is about 0.5 to 1 m; depressions shallower than 0.5 m are
not in the dataset. How depressions are found: [Definition](definition.md).

**Colour by: Depth, Seen wet, Seen flooded, Grade.** Besides depth, the hexagons can be shaded by
what satellites saw and by the confidence grade (dataset 0.4,
[Seen wet and seen flooded](water-history.md), [Confidence grade](confidence.md)):

| Colour by | Zoomed in (levels 8-10): the depression with most area in the hexagon | Zoomed out (levels 4-6) |
|---|---|---|
| Seen wet | Its Landsat water class, 1984-2021: permanent, wet in at least half the years, wet in some years, never seen wet, or too small / too seldom seen to tell | Share of the hexagon's depressions seen wet |
| Seen flooded | Flooded in at least one sampled radar scene (2015-2025), seen by radar but never flooded, or not seen by any sampled scene | Share of the hexagon's depressions seen flooded |
| Grade | A, B, C or D | Share graded A or B |

About 1% of depressions have no evidence (they were not found exactly the same in the run that
collected it) and are drawn pale; zoomed out, so is a hexagon where none of the depressions has
evidence, as the legend says. The 3D views keep the depth colours.

## A depression

Click a hexagon to open its depression in the Details tab, as a place card:

- **The heading**: the dataset id (click it to copy) and the badges below.
- **Six key numbers**: volume, depth below the rim and area, all when full; the storm that fills
  it; the land draining into it (its catchment); the grade. Each in both unit systems.
- **One line on where the water goes** once it is full.
- **Zoom to it, Copy link, Copy as GeoJSON, Do this in Python.**
- **Folding sections**, one click away: **Where the water goes** (the lines on the map and how
  they are worked out), **What satellites saw**, **All attributes** and **Method and limits** (how
  depth is measured, what the badges mean, the sources and what the studies found). Which sections
  are open stays the same from one depression to the next (stored in the browser only).

**All attributes** lists every value the explorer holds for the depression, each with a button that
copies its raw value; **Copy as CSV** and **Copy as JSON** copy them all at once, and **Copy as
GeoJSON** copies the depression's hexagons as one MultiPolygon with every attribute. Copies hold the
raw values in metres, square metres, cubic metres and millimetres, with a `source` field (in
GeoJSON, `attribution`) that credits the dataset: "h3-lowpoints dataset 0.4,
doi:10.5281/zenodo.24382887, CC BY 4.0". Field names are the dataset's columns
([Outputs](outputs.md)) where the value is one:

| Field | Meaning |
|---|---|
| `id` | The dataset id |
| `max_depth_m`, `area_m2`, `volume_m3` | Depth at the lowest point, area and volume, when full |
| `water_level_m`, `ground_m` | The rim, where water spills out, and the lowest ground, both above sea level (NAVD 88); depth = rim minus ground (`ground_m` here is rim minus depth: within 1 cm of the dataset's) |
| `catchment_area_m2`, `curve_number` | The land draining into it, and how much rain runs off it (SCS curve number, 0-100) |
| `fills_in_years` | The smallest NOAA Atlas 14 24-hour storm (1 to 1,000 years) that fills it, counting water from upstream; `inf` when none does, empty when not known (Washington and Oregon, or land cover or soil missing upstream) |
| `rain_to_fill_mm` | Rain that fills it from its own land alone, without water from upstream |
| `spill_to` | The depression its overflow reaches first; 0 when it leaves the mapped land; empty when the path is not drawn that far |
| `drained`, `landlocked` | The drainage flags ([Susceptibility](susceptibility.md)) |
| `water_class`, `wet_years`, `clear_years`, `first_wet_year`, `last_wet_year`, `wettest_month` | What Landsat saw, 1984-2021 ([Seen wet and seen flooded](water-history.md)) |
| `scenes_observed`, `scenes_flooded` | Sampled radar scenes (Copernicus GFM, 2015-2025) that saw it, and that saw it flooded |
| `grade`, `base_grade`, `road_dam`, `breached_depth_m`, `bridge_crossing` | The confidence grade and its flags ([Confidence grade](confidence.md)) |
| `h3_lowpoint` | The H3 level-10 cell of its lowest point |

And values the explorer works out itself:

| Field | Meaning |
|---|---|
| `upstream_count` | Depressions in its area whose overflow comes into it (water from neighbouring areas is noted beside it) |
| `cells` | H3 level-10 hexagons it covers |
| `road_m`, `road_class` | Distance from its lowest point to the nearest major road (US Census TIGER/Line 2024 primary and secondary roads; empty beyond 100 m), and the road class: 0 none within 30 m, 1 on a major road, 2 road cut or underpass |
| `flood_days` | The days radar saw it flooded, joined by `;` |
| `cell_lat`, `cell_lon` | The centre of the H3 level-10 cell of its lowest point (not the lowest point itself) |

What satellites saw is text only: Landsat gives years, not dates, and flood-day photos are mostly
cloud.

Badges:

- **Road cut or underpass**: its lowest point is within 30 m of a major road and it is at least
  2.5 times longer than wide, lying within 25 degrees of the road. **On a major road**: within 30 m
  only. Storm drains usually empty these, but drains are not in the data.
- **Likely drained**: a mapped stream, ditch or canal within 30 m of its lowest point, or a major
  road within 30 m of where it overflows ([Susceptibility](susceptibility.md)).
- **Landlocked**: no sign of drainage in mapped lines (not proof that none exists).
- **Shallow**: less than 1 m deep, within the elevation model's error.
- **Seen flooded**, **Seen wet**: a sampled radar scene showed water on it, or Landsat did in at
  least one clear year.

**Show: All depressions / Hide likely drained / Grade A or B only.** The second hides the likely
drained and the road features; the third shows only depressions graded A or B (those without
evidence are hidden).

**More filters** (under Show) keep only the depressions that meet every filter set:

| Filter | Keeps |
|---|---|
| Depth when full, from and to | `max_depth_m` within the bounds (either end may be left open), in m or ft |
| Volume when full, from and to | `volume_m3` within the bounds, in m³ or gallons |
| Fills in, from and to | `fills_in_years` within the bounds (the 24-hour storm, 1 to 1,000 years; "none": not even the 1,000-year storm fills it). Depressions where it is not known are left out |
| Drainage | Landlocked, or likely drained (the dataset's `drained` flag; the two are exact opposites) |
| Road features | None, or only those on a major road or in a road cut or underpass (`road_class` 1 or 2) |
| Grade | The grades pressed: A, B, C, D, or None (no evidence); none pressed keeps every grade |

The Show buttons are the same filters, ready made: Hide likely drained = landlocked and no road
features; Grade A or B only = grades A and B. Filters apply at city and street scale, to the map,
the storm's counts and the Table tab (the country summaries count every depression). Hidden
depressions still take part in the rain simulator's flow; they are only left out of the map and its
counts. Without the extras file no road feature is left out, and without the evidence file no grade.

## The Table tab

The **Table** tab lists the depressions whose lowest point (the centre of its H3 level-10 cell) is
inside the map, at city and street scale, that the filters keep: their volume, depth and area when
full, the storm that fills them and their grade. Click a heading to sort; click an id to open that
depression (the table stays open, the row marked). It shows the first 500 rows by the sort, and
says how many there are in all.

**Download CSV** and **Download GeoJSON** write every depression in view (not only the first 500),
in the table's order, with the same raw values and field names as All attributes (above) and the
dataset's credit: a `source` column in the CSV, an `attribution` in the GeoJSON. Each row has `id`,
`h3_lowpoint`, `cell_lat`, `cell_lon`, the measures (`max_depth_m`, `area_m2`, `volume_m3`,
`catchment_area_m2`, `curve_number`, `fills_in_years`, `rain_to_fill_mm`, `spill_to`), the flags
(`drained`, `landlocked`), the elevations and roads (`water_level_m`, `ground_m`, `road_m`,
`road_class`) and the evidence (`water_class`, `wet_years`, `clear_years`, `first_wet_year`,
`last_wet_year`, `wettest_month`, `scenes_observed`, `scenes_flooded`, `grade`, `base_grade`,
`road_dam`, `breached_depth_m`, `bridge_crossing`); fields a depression does not have are empty. In
the GeoJSON each depression is a point at the centre of its lowest point's H3 cell. The files are
made in your browser; nothing is sent anywhere.

## 3D views

| View | What it draws |
|---|---|
| Flat | The map from above (the default; best on phones) |
| Columns | Each hexagon rises as a column: at street scale its height is its depth when full times the factor you choose; at city and country scale 1% of the hexagon in depressions is drawn as a fixed height (levels 4, 5, 6, 8, 9: 1,500, 600, 230, 30, 12 m), shares above 25% drawn at 25% |
| Wells | At street scale each depression sinks below the map as a hollow you look into, its hexagons stepping down to their depth when full, times the factor |

The factor (×1 true scale, ×5, ×10) is stated on the map. Columns and Wells each keep their own
factor; both start at ×10. Colour in 3D is depth, from light ochre (shallow) to dark brown (deep), as on the flat map; blue
is kept for water. Away from street scale, Wells takes you to the nearest depression at least 1 m deep and
5,000 m² in area. Drag with the right mouse button or two fingers to tilt and turn; the compass
sets north up and flat again.

## The rain simulator

Open it with the Storm tab (or "Run a storm here" in the Details tab). It opens with this place's
10-year 24-hour storm and runs it at once. The settings are in the tab, with the result for the
view under them; the timeline and Play run along the bottom of the map.

### Choosing a storm

| Choice | Options |
|---|---|
| How rare | The N-year storm, N = 1, 2, 5, 10, 25, 50, 100, 200, 500 or 1,000: each depression gets NOAA Atlas 14's depth at its own location |
| How much | A depth of rain (mm or inches, up to 1,000 mm, the limit of the water-from-neighbours curves), the same everywhere |
| Duration | 1, 2, 3, 6, 12, 24 or 48 hours |
| Ground before the storm | Dry, average or wet: the NRCS curve numbers for dry, average and wet conditions (ARC I, II, III) |

Quick picks give this place's 2-, 10- and 100-year 24-hour storms. For a storm by amount the bar
says how rare it is at the centre of the view, by the same rule as the library on the same Atlas
14 tables ("more common than the 1-year storm" and "rarer than the 1,000-year storm" at the ends).
NOAA Atlas 14 does not cover Washington and Oregon: there, storms by rarity are not known and the
app says so; storms by amount still run.

### How it computes

The simulator uses the same equations as the h3-lowpoints library, in your browser:

1. **Runoff.** Each depression's catchment sheds the SCS curve-number runoff of the rain fallen so
   far (land cover Annual NLCD 2024, soils USDA gNATSGO).
2. **Fill and spill.** Each depression keeps what fits and passes the rest along its overflow link
   to the next one, in order from upstream to downstream. Water arriving from neighbouring areas is
   included (precomputed for each depression for rain of 0 to 1,000 mm).
3. **Depth and area.** The water level and the area under water at any volume come from the
   depression's measured levels (its volume and area 0.1, 0.25, 0.5, 1, 2 and 5 m below full).

Each storm is computed in **16 exact steps** (one sixteenth of its rain each). In the app's checks
these agree with the library to within 1e-6 for every step, storm kind, ground and test area
([Verification](verification.md) describes the library's own checks).

Definitions in the result:

| Term | Meaning |
|---|---|
| Full | Holds its volume when full |
| Overflowing | Receives more water than it holds, so water passes on |
| Holds some water | Holds any water at all |
| Ground under water, water held | Summed over the depressions whose lowest point is in the view |
| Of those full, likely drained | How many of the full ones are likely drained or road features (drains may keep them dry) |
| Dry and wet ground | The same storm on dry and on wet ground, at its end (counts only) |
| Fill earliest | The earliest step, then the largest (a tiny hollow filling first says little) |

"In this view" is the ground on screen; tilted, it is the ground in view up to three times the
size of the flat view, not out to the horizon.

### Time

What a depression holds depends only on the rain fallen so far, so the state at any hour of the
storm is the state at the rain fallen by then. The hours follow **NOAA Atlas 14's temporal
distributions**: the median (50%) curve of all storms of the NOAA region at that place, for the
published duration nearest in log time (6, 12, 24 or 96 hours; a 1- to 3-hour storm uses the
6-hour curve and a 48-hour storm the 24-hour one, stretched to its length), as the library does.
Where NOAA has no region (Washington, Oregon, some coasts and borders), the timeline is rain
fallen, not time.

For a selected depression the gauge gives:

- the exact share of the storm's rain at which it is full (found by bisection on the same
  simulation, to 1/16 of the storm divided by 65,536), as a depth of rain and as a time in a
  typical storm;
- the range of that time over NOAA's four groups of storms (by the quarter of the storm with the
  most rain), without saying which group gives which end;
- the water surface above sea level (lowest ground plus the depth of water).

Times are the **earliest it can fill**: rain counts as reaching a depression as it falls, with no
travel time over the ground (as in the library), and nothing drains or soaks away.

The region is looked up per H3 resolution-5 cell. For 1.6% of 20,000 sampled depressions, near
region borders, this gives a different region from the lowest point itself; then the time to half
the rain of a 24-hour storm differs by 0.8 h (median), 5.8 h at worst.

### Playing a storm

Play runs from no rain to the whole storm in about 6.4 seconds; the slider moves through the hours
(or the rain). Between two exact steps the map blends the water smoothly; **every number shown is
an exact step** (the last one reached). Falling rain over the map is decoration only, heavier for
more rain per hour; it is not shown when your device asks for reduced motion, and then play jumps
to the end.

Water on the map: Flat, blue over each hexagon (street scale: water depth; city scale: share of the
hexagon under water), ochre beneath showing how deep each fills when full, hatched where not known;
Columns, water rising inside see-through columns; Wells, water rising inside the wells. Thin blue
lines appear from each depression in view that overflows, at the step its overflow starts (up to
2,000, the largest first). Hovering a street-level hexagon gives the water depth there now.

### What it leaves out

- Storm drains, sewers, culverts and pumps: in cities they carry much of the water away.
- Travel time over the ground; seepage; evaporation; snow and frozen ground; rivers in flood; tides.
- Features smaller than the 30 m elevation model can see.
- How the rain is spread in space beyond NOAA Atlas 14's own map (storms by amount are uniform).

## Feedback

**Send feedback**, at the foot of the Details tab when nothing is selected, opens a new issue on the library's GitHub page (it needs a
GitHub account).

## Tours

**Take a tour** (the Tour button at the top of the sidebar, the cover, or the link `#tour=nyc` /
`#tour=austin`) runs the explorer by itself through New York City or Austin, in 12 chapters:
the country, finding a place, the levels, basemaps and units, one depression and where its water
goes, roads and drains, a storm played hour by hour, a storm by amount on dry ground, Wells in 3D,
the city's flood reports with what the studies found there, evidence and limits, and "Do this in
Python". It presses the explorer's own buttons; every number in a caption is read from the panels
as the tour runs. Pause, Back, Next, the chapter dots and Exit (or Escape) control it; touching the
map pauses it; with reduced motion it cuts instead of flying. A tour takes about 3 minutes: each
caption stays up for its length at 240 words a minute, and camera moves run during that time.

The places follow rules fixed before any caption was written (`app/tools/tour_places.py`): inside
the city limits, a landlocked depression at least 1 m deep, not on a major road, that fills in the
2-year 24-hour storm and overflows into at least 2 more, with the most of that city's storm-day flood
reports within 300 m (ties: the largest); for roads, the nearest road cut or underpass. No rule had
to be relaxed. `app/tools/tour_test.mjs` runs both tours end to end and checks every chapter, every
caption and every control.

## Flood reports

The **Flood reports (311)** switch (Layers tab, under Map) shows the 311 flood reports of one real storm
in each of two cities, over the map: New York City on 29 September 2023 (913 reports) and Austin on
30 October 2015 (203). They are the requests in the street-flooding categories the studies used,
on that day, inside the city limits, with repeats at one place on one day counted once and
coordinates rounded to 5 decimals. They show where people reported flooding, not where water stood.
Sources, as their terms ask: NYC Open Data, 311 Service Requests from 2020 to Present (`erm2-nwe9`),
downloaded 28 October 2026 (New York City's Open Data Law puts no restrictions on use and asks that
the source, version and changes be stated); City of Austin, Texas - data.austintexas.gov, Austin 311
Public Data (`xwdj-i9he`, public domain). Other cities are not shown. An independent recount of both
files from the downloads gives the same points.

## Do this in Python

A depression's panel, and the storm result for a view less than about 20 km across, have a button
**Do this in Python**: the h3-lowpoints code (library 0.5.1) that recomputes what the panel shows
from public data, for a box 0.05° (about 5 km) wider than the depression or the view on each side.
It downloads USGS 3DEP elevation, ESA WorldCover, Annual NLCD 2024, USDA gNATSGO soils and NOAA
Atlas 14 for the box, builds the water mask, finds the depressions with their catchments, works out
their curve numbers and the rain that fills them, and, for a storm, runs it with
`storms.storm_response` and counts the depressions whose lowest point's H3 cell lies in the view.
It runs on your computer, not in the explorer.

`app/tools/python_check.py` runs these exact snippets and compares them with the map (dataset 0.3),
in Houston, New York City and North Dakota:

| What | Result (2 November 2026) |
|---|---|
| 12 depressions: depth, area, volume, catchment, curve number, own-land rain, storm that fills it | equal, within 1 part in 10 million |
| 3 storms by amount: depressions in view, full, overflowing; water held | counts equal; water within 1 part in a million |
| 3 storms by rarity: the same | counts equal; water held within 0.04% to 0.12%: the map takes each depression's storm depth at its lowest point, the library averages it over the catchment |

Elsewhere a box run can differ slightly next to open water (dataset 0.3 was built before the
library's water-mask fix of 0.5.1) or when the land draining into a depression reaches beyond the
box ([Accuracy and limits](limitations.md)).

## Evidence

Every panel's Method and limits section has its source and one line on what the studies found for what it shows: a
depression (flood reports against the 2-year storm and against landlocked or drained), an area
(the 30 m data against 1 m lidar) or a storm (predicted standing water against reports in ten
storms). About has the full table, negative results included. The text comes from
[Evidence](evidence.md); `tests/test_docs.py` fails if any number in it is not on that page.

## Links

Everything you see is in the link (after `#`), so Copy link shares it exactly:

| Part | Meaning |
|---|---|
| `map=zoom/lat/lon[/bearing/pitch]` | The view |
| `d=region.id` | The selected depression (H3 resolution-4 region and dataset id) |
| `v=columns` or `v=wells`, `x=1` or `x=5` | The 3D view and its factor (×10 when absent) |
| `show=undrained` or `show=ab` | Hide likely drained; grade A or B only |
| `show=d1-_v100-_y2-100_land_noroad_gAB` | Filters, parts joined by `_`: depth from-to in m (`d1-`: at least 1 m), volume in m³ (`v`), fills in years (`y`, `inf` for none), `land` or `drain`, `noroad` or `road`, grades (`g` and the letters, `N` for none) |
| `colour=wet`, `colour=flooded` or `colour=grade` | What the hexagons are shaded by (depth when absent) |
| `s=r.10.24` or `s=a.130.6` | A storm: by rarity (years, hours) or by amount (mm, hours) |
| `g=dry` or `g=wet`, `t=0` to `t=16` | Ground before the storm (average when absent); the step (the end when absent) |

A link part that cannot be read is ignored with a short note.

**Diagnostics.** Opening the explorer with `?debug=1` shows a small panel with the frame rate,
the time the map and the simulator take per frame, long pauses, the screen and the graphics chip,
so that slowness on a device can be reported with numbers. It stays on the device; Copy puts the
numbers on the clipboard.

## Data and files

| File | What | From |
|---|---|---|
| `packs.bin`, `index.json` | 4,576 packs (format 2), one per H3 resolution-4 region: depressions, their resolution-10 cells, spill links across packs, water from neighbouring areas | The national dataset v0.3 |
| `rarity.bin`, `rarity_index.json` | NOAA Atlas 14 depths for 1 to 48 hours and 1 to 1,000 years per resolution-7 cell | NOAA Atlas 14 |
| `extras.bin`, `extras_index.json` | Rim and lowest ground (NAVD 88), distance to the nearest major road and road class, per depression | Dataset v0.3, Census TIGER/Line 2024 |
| `evidence.bin`, `evidence_index.json` | Per depression: Landsat water class and years, radar scenes that saw and flooded it with the flood days, grade, road-dam and bridge flags, depth after the road fix | Dataset v0.4 (JRC Global Surface Water, Copernicus GFM, OpenStreetMap) |
| `data/overview_*.bin`, `data/places.json` | Country summaries at levels 4-6; the place search | Dataset v0.3; Census 2024 Gazetteer |
| `data/overview_evidence_*.bin` | Per level-4-6 hexagon: depressions with evidence, seen wet, seen and flooded by radar, grades A-D, road dams | Dataset v0.4 |
| `data/temporal.json` | NOAA Atlas 14 temporal distributions: 29 regions, the region at each resolution-5 cell, median curves for 6, 12, 24, 96 h | NOAA Atlas 14 |

The first four are hosted on Hugging Face (`h3-lowpoints/explorer-data`, pinned to one commit) with
Zenodo as the fallback ([doi.org/10.5281/zenodo.24383110](https://doi.org/10.5281/zenodo.24383110));
the app reads one pack at a time with HTTP range requests. The others ship with the app. The tools
that build and check every file are in `app/tools/` in the repository.

## How it is checked

Every check below runs in a real browser (headless Chrome) against the same data:

| Check | Tool |
|---|---|
| Simulator = library on test areas (every storm kind, ground, all 16 steps) | `app/tools/check_engine_browser.mjs`, `check_storm.py` |
| Result panel = engine, engine = library for whole views, rarity readout = library rule | `app/tools/storm_test.mjs` with `storm_cases.py` |
| Timing curves = library, region lookup, exact fill share = library, fill times | `storm_test.mjs` with `timing_cases.py` |
| Elevations and road classes = dataset; the filter hides exactly the drained and road features | `app/tools/extras_test.mjs` with `extras_cases.py` |
| Evidence = dataset 0.4 for every depression (`evidence.py check`) and in the browser for 70 of every kind; grade A or B only leaves no other depression; overview counts = national totals; colour switch, link and legend | `app/tools/evidence.py`, `evidence_test.mjs` with `evidence_cases.py` |
| 3D heights = depth × factor; views keep the selection and storm | `app/tools/view3d_test.mjs` |
| Levels while zooming; overview columns only at overview levels | `app/tools/zoom_test.mjs` |
| The level buttons: Auto follows the zoom, every hexagon drawn is of the level shown, a pinned level holds and gives way as described; the legends: every label is its break (feet converted as shown), and every hexagon on screen, in every colouring, is drawn in the legend's colour for its value | `app/tools/legend_test.mjs` |
| Abuse while a storm plays (spam, map moves, views, phone, soak) | `app/tools/storm_stress.mjs` |
| Evidence text = the evidence page (every number) | `tests/test_docs.py` |
| "Do this in Python" snippets = the map | `app/tools/python_check.py` |
| Tours: every chapter, caption and control, phone, reduced motion | `app/tools/tour_test.mjs` |
| The app in general: errors, links, keyboard, accessibility (axe), the cover; the depressions still draw when the street map's host fails or never answers | `app/tools/ui_test.mjs`, `stress_test.mjs` |
| Nothing in the sidebar is wider than its box or cut, at four window widths | `app/tools/panel_fit.mjs` |
| The shorter text hides nothing: every caveat of the earlier panels can still be read (a fixed list); a place card has at most 40 words above its folding sections; the "not a flood map" line is on screen in every tab, computer and phone | `app/tools/caveat_audit.mjs` |
| Filters keep exactly the depressions an independent Python reference keeps (3 cities, 18 filters); filter keys read back to themselves; the downloads have one row per depression in view (= the storm's count) and every value equals the place card's; the table is built in under 200 ms; the Table tab and filters pass axe | `app/tools/gis_test.mjs` with `filter_ref.py` |
| The map still starts when the data host fails late, under a busy CPU (36 loads) | `app/tools/basemap_race.mjs` |
| A storm played in Flat, Columns and Wells: errors, frame times, screenshots | `app/tools/storm_smoke.mjs` |
| The public site as a visitor gets it, desktop and phone (release check) | `app/tools/live_check.mjs` |
| Many visits at once against the real data hosts (release check) | `app/tools/load_test.mjs` |

Speed and smoothness measured in headless Chrome use software graphics and are not real-device
numbers; use `?debug=1` on a real device.
