import fs from 'fs';
import { fromArrayBuffer } from 'geotiff';
import db from '../../config/db.js';

// Haversine distance in meters between two [lon, lat] points
function haversineMeters(lon1, lat1, lon2, lat2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Ray-casting Point-in-Polygon check
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInGeometry(lon, lat, geom) {
  if (!geom || !geom.type) return false;
  if (geom.type === 'Polygon') {
    if (!pointInRing(lon, lat, geom.coordinates[0])) return false;
    for (let h = 1; h < geom.coordinates.length; h++) {
      if (pointInRing(lon, lat, geom.coordinates[h])) return false;
    }
    return true;
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.some((poly) => {
      if (!pointInRing(lon, lat, poly[0])) return false;
      for (let h = 1; h < poly.length; h++) {
        if (pointInRing(lon, lat, poly[h])) return false;
      }
      return true;
    });
  }
  return false;
}

// Load DEM GeoTIFF sampler if available for project
async function createDemSampler(projectId) {
  const [dems] = await db.query(
    `SELECT * FROM t10_dem_files WHERE project_id = ? ORDER BY uploaded_at DESC LIMIT 1`,
    [projectId]
  );
  if (!dems.length || !fs.existsSync(dems[0].file_path)) return null;

  try {
    const fileBuf = fs.readFileSync(dems[0].file_path);
    const arrayBuf = fileBuf.buffer.slice(fileBuf.byteOffset, fileBuf.byteOffset + fileBuf.byteLength);
    const tiff = await fromArrayBuffer(arrayBuf);
    const image = await tiff.getImage();
    const rasterData = (await image.readRasters())[0];
    const width = image.getWidth();
    const height = image.getHeight();
    const [originX, originY] = image.getOrigin();
    const [resX, resY] = image.getResolution(); // resY is typically negative

    return (lon, lat) => {
      const col = Math.floor((lon - originX) / resX);
      const row = Math.floor((lat - originY) / resY);
      if (col >= 0 && col < width && row >= 0 && row < height) {
        const val = rasterData[row * width + col];
        if (Number.isFinite(val) && val > -500 && val < 9000) return Number(val);
      }
      return null;
    };
  } catch (err) {
    console.warn('DEM read fallback:', err.message);
    return null;
  }
}

const dprTool10ComputeService = {
  // =========================================================
  // 1. RUN SPATIAL & HYDRAULIC COMPUTE ON A VERSION
  // =========================================================
  computeVersion: async (versionId) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      // 1. Fetch Version & Params
      const [verRows] = await conn.query(`SELECT * FROM t10_versions WHERE id = ?`, [versionId]);
      if (!verRows.length) throw new Error('Version not found.');
      const version = verRows[0];

      const params =
        typeof version.params === 'string' ? JSON.parse(version.params) : version.params || {};
      const stepM = Number(params.step_m || 25);
      const rowWidthM = Number(params.row_width_m || 3.0);
      const zmidM = Number(params.zmid_m || 1200);
      const zhiM = Number(params.zhi_m || 1800);
      const bptHeadM = Number(params.bpt_head_m || 60);
      const snowM = Number(params.snow_m || 1.5);
      const trenchWM = Number(params.trench_w_m || 0.8);
      const trenchDM = Number(params.trench_d_m || 1.2);

      // 2. Fetch Features
      const [features] = await conn.query(
        `SELECT * FROM t10_features WHERE version_id = ? ORDER BY sort_order ASC, id ASC`,
        [versionId]
      );
      const pipelines = features.filter((f) => f.geom_type === 'LineString');
      const assets = features.filter((f) => f.geom_type === 'Point');

      // 3. Fetch Active Thematic Layers & Layer Features
      const [layers] = await conn.query(
        `SELECT * FROM t10_layers WHERE project_id = ? AND active = 1`,
        [version.project_id]
      );
      const layerFeaturesByKind = {};
      for (const layer of layers) {
        const [lfRows] = await conn.query(
          `SELECT id, properties, geometry, bbox_min_lon, bbox_min_lat, bbox_max_lon, bbox_max_lat 
           FROM t10_layer_features WHERE layer_id = ?`,
          [layer.id]
        );
        if (!layerFeaturesByKind[layer.kind]) layerFeaturesByKind[layer.kind] = [];
        for (const lf of lfRows) {
          layerFeaturesByKind[layer.kind].push({
            ...lf,
            layer_name: layer.name,
            properties: typeof lf.properties === 'string' ? JSON.parse(lf.properties) : lf.properties || {},
            geometry: typeof lf.geometry === 'string' ? JSON.parse(lf.geometry) : lf.geometry
          });
        }
      }

      // 4. Load DEM Sampler
      const sampleDem = await createDemSampler(version.project_id);

      // Clear old compute results for this version
      await conn.query(`DELETE FROM t10_results WHERE version_id = ?`, [versionId]);

      // Aggregators
      let totalPlanM = 0;
      let total3dM = 0;
      let totalForestHa = 0;
      let totalFcaHa = 0;
      let totalLandslideM = 0;
      let globalMaxRl = -Infinity;
      let globalMaxHeadM = 0;
      let totalAirValves = 0;
      let totalScourValves = 0;
      let totalBpts = 0;

      const allEnvOverlaps = [];
      const allCrossings = [];
      const khasraMap = new Map();
      const trenchMatrixMap = new Map(); // key: `${strata}|${slopeClass}`
      const pipeQuantitiesMap = new Map(); // key: `${asset_type}|${dia_mm}|${material}|${headZone}`

      // Helper to query layer polygon at [lon, lat]
      const findLayerMatch = (kind, lon, lat) => {
        const list = layerFeaturesByKind[kind] || [];
        for (const item of list) {
          if (
            item.bbox_min_lon !== null &&
            (lon < item.bbox_min_lon ||
              lon > item.bbox_max_lon ||
              lat < item.bbox_min_lat ||
              lat > item.bbox_max_lat)
          ) {
            continue;
          }
          if (pointInGeometry(lon, lat, item.geometry)) return item;
        }
        return null;
      };

      // 5. Process Each Pipeline
      for (const pipe of pipelines) {
        const rawCoords =
          typeof pipe.coordinates === 'string' ? JSON.parse(pipe.coordinates) : pipe.coordinates;
        if (!Array.isArray(rawCoords) || rawCoords.length < 2) continue;

        const profilePoints = [];
        const valvesAndBpts = [];
        let cumPlanM = 0;
        let cum3dM = 0;
        let prevRl = null;
        let startRl = null;
        let endRl = null;
        let minRl = Infinity;
        let maxRl = -Infinity;
        let maxStaticHead = 0;
        let airValves = 0;
        let scourValves = 0;
        let bptCount = 0;
        let refHglRl = null;

        // Discretize line into step_m intervals
        for (let s = 0; s < rawCoords.length - 1; s++) {
          const p1 = rawCoords[s];
          const p2 = rawCoords[s + 1];
          const segDist = haversineMeters(p1[0], p1[1], p2[0], p2[1]);
          const steps = Math.max(1, Math.ceil(segDist / stepM));

          for (let k = 0; k <= steps; k++) {
            if (s > 0 && k === 0) continue; // avoid duplicate vertex
            const t = k / steps;
            const lon = p1[0] + (p2[0] - p1[0]) * t;
            const lat = p1[1] + (p2[1] - p1[1]) * t;

            // Elevation priority: coord Z -> DEM -> interpolated -> default 1200
            let rl = null;
            if (p1[2] !== undefined && p2[2] !== undefined) {
              rl = Number(p1[2]) + (Number(p2[2]) - Number(p1[2])) * t;
            } else if (sampleDem) {
              rl = sampleDem(lon, lat);
            }
            if (rl === null) rl = pipe.rl_override !== null ? Number(pipe.rl_override) : 1200.0;
            rl = Number(rl.toFixed(2));

            let stepPlan = 0;
            let step3d = 0;
            let slopeDeg = 0;

            if (profilePoints.length > 0) {
              const prevPt = profilePoints[profilePoints.length - 1];
              stepPlan = haversineMeters(prevPt.lon, prevPt.lat, lon, lat);
              const dz = rl - prevPt.rl;
              step3d = Math.sqrt(stepPlan ** 2 + dz ** 2);
              slopeDeg = stepPlan > 0 ? (Math.atan(Math.abs(dz) / stepPlan) * 180) / Math.PI : 0;
            }

            cumPlanM += stepPlan;
            cum3dM += step3d;

            if (startRl === null) startRl = rl;
            endRl = rl;
            if (rl < minRl) minRl = rl;
            if (rl > maxRl) maxRl = rl;
            if (rl > globalMaxRl) globalMaxRl = rl;
            if (refHglRl === null) refHglRl = rl;

            // Static head & BPT check for Gravity Mains
            let staticHead = Math.max(0, refHglRl - rl);
            if (pipe.asset_type === 'GRAVITY_MAIN' && staticHead >= bptHeadM) {
              bptCount++;
              totalBpts++;
              valvesAndBpts.push({ type: 'BPT', rd_m: Number(cumPlanM.toFixed(1)), rl, lon, lat });
              refHglRl = rl; // Head reset after BPT
              staticHead = 0;
            }
            if (staticHead > maxStaticHead) maxStaticHead = staticHead;
            if (staticHead > globalMaxHeadM) globalMaxHeadM = staticHead;

            const headZone = staticHead > 80 ? 'HIGH' : staticHead > 40 ? 'MODERATE' : 'LOW';
            const slopeClass = slopeDeg > 35 ? 'ESCARPMENT' : slopeDeg > 15 ? 'STEEP' : 'GENTLE';
            const elevZone = rl >= zhiM ? 'HIGH_ALT' : rl >= zmidM ? 'MID_ALT' : 'LOW_ALT';

            profilePoints.push({
              rd_m: Number(cumPlanM.toFixed(1)),
              rd_3d_m: Number(cum3dM.toFixed(1)),
              lon: Number(lon.toFixed(6)),
              lat: Number(lat.toFixed(6)),
              rl,
              static_head_m: Number(staticHead.toFixed(1)),
              head_zone: headZone,
              slope_deg: Number(slopeDeg.toFixed(1)),
              slope_class: slopeClass,
              elev_zone: elevZone
            });

            // Pipe Quantity aggregation by head_zone
            if (step3d > 0) {
              const pKey = `${pipe.asset_type}|${pipe.dia_mm || 0}|${pipe.material || 'DI'}|${headZone}`;
              pipeQuantitiesMap.set(pKey, (pipeQuantitiesMap.get(pKey) || 0) + step3d);
            }

            // Spatial Overlaps on segment
            if (step3d > 0) {
              // Forest
              const forestHit = findLayerMatch('FOREST', lon, lat);
              if (forestHit) {
                const areaHa = (stepPlan * rowWidthM) / 10000;
                const cat = forestHit.properties.category || 'RF';
                totalForestHa += areaHa;
                if (['RF', 'PF', 'ESZ'].includes(cat.toUpperCase())) totalFcaHa += areaHa;
                allEnvOverlaps.push({
                  feature_id: pipe.id,
                  line_name: pipe.name,
                  layer_kind: 'FOREST',
                  class_or_name: forestHit.properties.forest_name || forestHit.properties.name || forestHit.layer_name,
                  category: cat,
                  rd_from_m: Number((cumPlanM - stepPlan).toFixed(1)),
                  rd_to_m: Number(cumPlanM.toFixed(1)),
                  length_2d_m: Number(stepPlan.toFixed(1)),
                  length_3d_m: Number(step3d.toFixed(1)),
                  area_ha: Number(areaHa.toFixed(4))
                });
              }

              // Landslide
              const slideHit = findLayerMatch('LANDSLIDE', lon, lat);
              if (slideHit) {
                totalLandslideM += step3d;
                allEnvOverlaps.push({
                  feature_id: pipe.id,
                  line_name: pipe.name,
                  layer_kind: 'LANDSLIDE',
                  class_or_name: slideHit.properties.hazard || slideHit.properties.name || 'Active Slide Zone',
                  category: slideHit.properties.severity || 'HIGH',
                  rd_from_m: Number((cumPlanM - stepPlan).toFixed(1)),
                  rd_to_m: Number(cumPlanM.toFixed(1)),
                  length_2d_m: Number(stepPlan.toFixed(1)),
                  length_3d_m: Number(step3d.toFixed(1)),
                  area_ha: Number(((stepPlan * rowWidthM) / 10000).toFixed(4))
                });
              }

              // Soil Strata -> Trench Matrix
              const soilHit = findLayerMatch('SOIL', lon, lat);
              const strata = soilHit ? (soilHit.properties.strata || soilHit.properties.name || 'Ordinary Soil') : 'Ordinary Soil';
              const tKey = `${strata}|${slopeClass}`;
              const prevT = trenchMatrixMap.get(tKey) || { strata, slope_class: slopeClass, qty_m: 0, volume_m3: 0 };
              prevT.qty_m += step3d;
              prevT.volume_m3 += step3d * trenchWM * trenchDM;
              trenchMatrixMap.set(tKey, prevT);

              // Cadastral / Khasra
              const khasraHit = findLayerMatch('CADASTRAL', lon, lat);
              if (khasraHit) {
                const kNo = String(khasraHit.properties.khasra_no || khasraHit.properties.name || `K-${khasraHit.id}`);
                if (!khasraMap.has(kNo)) {
                  khasraMap.set(kNo, {
                    feature_id: pipe.id,
                    khasra_no: kNo,
                    village: khasraHit.properties.village || null,
                    owner_name: khasraHit.properties.owner_name || null,
                    land_type: khasraHit.properties.land_type || 'Agricultural',
                    is_private: khasraHit.properties.is_private ? 1 : 0
                  });
                }
              }

              // Hydro / Stream Crossings
              const hydroHit = findLayerMatch('HYDRO', lon, lat);
              if (hydroHit) {
                const hfl = Number(hydroHit.properties.hfl_rl || rl - 1.5);
                allCrossings.push({
                  feature_id: pipe.id,
                  line_name: pipe.name,
                  stream_name: hydroHit.properties.name || 'Local Nallah',
                  rd_m: Number(cumPlanM.toFixed(1)),
                  pipe_rl: rl,
                  hfl_rl: hfl,
                  clearance_m: Number((rl - hfl).toFixed(2)),
                  safe: rl > hfl
                });
              }
            }
          }
        }

        // Detect Local Peaks (Air Valves) & Valleys (Scour Valves)
        for (let i = 1; i < profilePoints.length - 1; i++) {
          const pPrev = profilePoints[i - 1].rl;
          const pCurr = profilePoints[i].rl;
          const pNext = profilePoints[i + 1].rl;
          if (pCurr > pPrev && pCurr > pNext) {
            airValves++;
            totalAirValves++;
            valvesAndBpts.push({ type: 'AIR_VALVE', rd_m: profilePoints[i].rd_m, rl: pCurr });
          } else if (pCurr < pPrev && pCurr < pNext) {
            scourValves++;
            totalScourValves++;
            valvesAndBpts.push({ type: 'SCOUR_VALVE', rd_m: profilePoints[i].rd_m, rl: pCurr });
          }
        }

        const extraPct = cumPlanM > 0 ? ((cum3dM - cumPlanM) / cumPlanM) * 100 : 0;
        totalPlanM += cumPlanM;
        total3dM += cum3dM;

        const linePayload = {
          feature_id: pipe.id,
          feature_uid: pipe.feature_uid,
          line_name: pipe.name || pipe.asset_type,
          asset_type: pipe.asset_type,
          stage: pipe.stage,
          direction_no: pipe.direction_no,
          dia_mm: pipe.dia_mm,
          material: pipe.material,
          plan_length_m: Number(cumPlanM.toFixed(1)),
          length_3d_m: Number(cum3dM.toFixed(1)),
          extra_pct: Number(extraPct.toFixed(2)),
          start_rl: startRl,
          end_rl: endRl,
          min_rl: minRl === Infinity ? null : minRl,
          max_rl: maxRl === -Infinity ? null : maxRl,
          max_static_head_m: Number(maxStaticHead.toFixed(1)),
          air_valves: airValves,
          scour_valves: scourValves,
          bpt_count: bptCount,
          valves_and_bpts: valvesAndBpts,
          profile_points: profilePoints
        };

        await conn.query(
          `INSERT INTO t10_results (version_id, result_type, feature_id, data) VALUES (?, 'LINE', ?, ?)`,
          [versionId, pipe.id, JSON.stringify(linePayload)]
        );
      }

      // 6. Build SCC Triggers for Toolkit 9
      const khasraList = Array.from(khasraMap.values());
      const privateKhasraCount = khasraList.filter((k) => k.is_private === 1).length;
      const sccTriggers = [];

      if (globalMaxRl >= zhiM) {
        sccTriggers.push({
          code: 'SNOW',
          title: 'High-Altitude / Snow-Bound Zone Trenching & Frost Protection',
          clause_text: `Alignment reaches RL ${globalMaxRl.toFixed(1)}m (>= ${zhiM}m). Minimum soil cover of ${snowM}m and frost-resistant insulation required.`,
          basis: { max_rl: globalMaxRl, threshold_m: zhiM, required_cover_m: snowM }
        });
      }
      if (totalForestHa > 0) {
        sccTriggers.push({
          code: 'FOREST',
          title: 'Forest Conservation Act (FCA 1980) Diversion & Tree Felling Compliance',
          clause_text: `Pipeline traverses ${totalForestHa.toFixed(3)} ha of forest land. Prior MoEF&CC / State Forest clearance mandatory before trenching.`,
          basis: { forest_ha: Number(totalForestHa.toFixed(3)), fca_area_ha: Number(totalFcaHa.toFixed(3)) }
        });
      }
      if (totalLandslideM > 0) {
        sccTriggers.push({
          code: 'LANDSLIDE',
          title: 'Geotechnical Slope Stabilization & Flexible Jointing in Slide Zone',
          clause_text: `${totalLandslideM.toFixed(1)}m of alignment falls inside mapped landslide hazard zones. Gabion retaining walls and restrained joints required.`,
          basis: { landslide_length_m: Number(totalLandslideM.toFixed(1)) }
        });
      }
      if (privateKhasraCount > 0) {
        sccTriggers.push({
          code: 'PRIVATE_LAND',
          title: 'Private Land RoW / NOC & Crop Compensation Clause',
          clause_text: `${privateKhasraCount} private cadastral khasra parcels crossed. Signed land-owner NOC / RoW acquisition required prior to execution.`,
          basis: { total_khasra: khasraList.length, private_khasra: privateKhasraCount }
        });
      }
      if (allCrossings.length > 0) {
        sccTriggers.push({
          code: 'CROSSINGS',
          title: 'Nallah / Khad Crossing Encasement & HFL Protection',
          clause_text: `${allCrossings.length} stream/nallah crossings identified. Concrete encasement or pipe bridge above High Flood Level (HFL) required.`,
          basis: { crossings_count: allCrossings.length }
        });
      }
      if (globalMaxHeadM > 80) {
        sccTriggers.push({
          code: 'HIGH_HEAD',
          title: 'High Static Pressure Class Pipe & Thrust Block Design',
          clause_text: `Maximum static head reaches ${globalMaxHeadM.toFixed(1)}m (> 80m). Higher PN/K9 pressure class pipes and RCC thrust blocks mandatory.`,
          basis: { max_static_head_m: Number(globalMaxHeadM.toFixed(1)) }
        });
      }

      // 7. Build Quantities (PIPE, TRENCH, ITEM)
      const quantities = [];
      for (const [key, qty3d] of pipeQuantitiesMap.entries()) {
        const [asset_type, dia_mm, material, head_zone] = key.split('|');
        quantities.push({
          row_type: 'PIPE',
          asset_type,
          dia_mm: Number(dia_mm) || null,
          material,
          head_zone,
          qty: Number(qty3d.toFixed(2)),
          unit: 'm'
        });
      }
      for (const t of trenchMatrixMap.values()) {
        quantities.push({
          row_type: 'TRENCH',
          strata: t.strata,
          slope_class: t.slope_class,
          qty: Number(t.qty_m.toFixed(2)),
          volume_m3: Number(t.volume_m3.toFixed(1)),
          unit: 'm'
        });
      }
      if (totalAirValves > 0) quantities.push({ row_type: 'ITEM', item: 'Air Release Valve Assembly', unit: 'Nos', qty: totalAirValves });
      if (totalScourValves > 0) quantities.push({ row_type: 'ITEM', item: 'Scour Valve Assembly', unit: 'Nos', qty: totalScourValves });
      if (totalBpts > 0) quantities.push({ row_type: 'ITEM', item: 'Break Pressure Tank (BPT)', unit: 'Nos', qty: totalBpts });

      const summary = {
        pipelines_count: pipelines.length,
        assets_count: assets.length,
        total_length_plan_m: Number(totalPlanM.toFixed(1)),
        total_length_3d_m: Number(total3dM.toFixed(1)),
        forest_ha: Number(totalForestHa.toFixed(3)),
        fca_area_ha: Number(totalFcaHa.toFixed(3)),
        landslide_length_m: Number(totalLandslideM.toFixed(1)),
        khasra_count: khasraList.length,
        crossings_count: allCrossings.length,
        max_rl: globalMaxRl === -Infinity ? null : Number(globalMaxRl.toFixed(1)),
        max_static_head_m: Number(globalMaxHeadM.toFixed(1)),
        air_valves: totalAirValves,
        scour_valves: totalScourValves,
        bpt_count: totalBpts
      };

      // 8. Save Aggregated Result Rows into t10_results
      await conn.query(
        `INSERT INTO t10_results (version_id, result_type, data) VALUES 
         (?, 'ENV', ?), (?, 'CROSSINGS', ?), (?, 'KHASRA', ?), 
         (?, 'TRENCH', ?), (?, 'SCC', ?), (?, 'QUANTITIES', ?), (?, 'SUMMARY', ?)`,
        [
          versionId, JSON.stringify(allEnvOverlaps),
          versionId, JSON.stringify(allCrossings),
          versionId, JSON.stringify(khasraList),
          versionId, JSON.stringify(Array.from(trenchMatrixMap.values())),
          versionId, JSON.stringify(sccTriggers),
          versionId, JSON.stringify(quantities),
          versionId, JSON.stringify(summary)
        ]
      );

      // 9. Update t10_versions Summary Columns
      await conn.query(
        `UPDATE t10_versions 
         SET total_length_plan_m = ?, total_length_3d_m = ?, forest_ha = ?, fca_area_ha = ?,
             landslide_length_m = ?, khasra_count = ?, crossings_count = ?, max_rl = ?, computed_at = NOW()
         WHERE id = ?`,
        [
          summary.total_length_plan_m,
          summary.total_length_3d_m,
          summary.forest_ha,
          summary.fca_area_ha,
          summary.landslide_length_m,
          summary.khasra_count,
          summary.crossings_count,
          summary.max_rl,
          versionId
        ]
      );

      await conn.commit();
      return { version_id: Number(versionId), summary, scc_triggers: sccTriggers };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },

  // =========================================================
  // 2. FLATTEN COMPUTE RESULTS INTO 5 REPORTING TABLES
  //    (Called automatically when saving a version snapshot)
  // =========================================================
  flattenResultsToReportingTables: async (conn, workingVersionId, savedVersionId) => {
    const [results] = await conn.query(
      `SELECT result_type, feature_id, data FROM t10_results WHERE version_id = ?`,
      [workingVersionId]
    );
    if (!results.length) return;

    // Copy t10_results to savedVersionId as well
    const [savedFeatures] = await conn.query(
      `SELECT id, feature_uid FROM t10_features WHERE version_id = ?`,
      [savedVersionId]
    );
    const uidToSavedFeatureId = new Map(savedFeatures.map((f) => [f.feature_uid, f.id]));

    const lineResultIdByUid = new Map();

    // 1. Flatten LINE -> t10_line_results
    const lineRows = results.filter((r) => r.result_type === 'LINE');
    for (const row of lineRows) {
      const d = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      const savedFeatId = uidToSavedFeatureId.get(d.feature_uid);
      if (!savedFeatId) continue;

      const [ins] = await conn.query(
        `INSERT INTO t10_line_results 
         (version_id, feature_id, line_name, asset_type, stage, direction_no, dia_mm, material,
          plan_length_m, length_3d_m, extra_pct, start_rl, end_rl, min_rl, max_rl,
          max_static_head_m, air_valves, scour_valves, bpt_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          savedVersionId, savedFeatId, d.line_name, d.asset_type, d.stage, d.direction_no,
          d.dia_mm, d.material, d.plan_length_m, d.length_3d_m, d.extra_pct,
          d.start_rl, d.end_rl, d.min_rl, d.max_rl, d.max_static_head_m,
          d.air_valves, d.scour_valves, d.bpt_count
        ]
      );
      lineResultIdByUid.set(d.feature_uid, ins.insertId);
    }

    const defaultLineResultId = Array.from(lineResultIdByUid.values())[0] || null;

    // 2. Flatten ENV -> t10_env_overlaps
    const envRow = results.find((r) => r.result_type === 'ENV');
    if (envRow && defaultLineResultId) {
      const envList = typeof envRow.data === 'string' ? JSON.parse(envRow.data) : envRow.data;
      if (envList.length > 0) {
        const vals = envList.map((e) => [
          savedVersionId,
          defaultLineResultId,
          e.layer_kind,
          e.class_or_name,
          e.category,
          e.rd_from_m,
          e.rd_to_m,
          e.length_2d_m,
          e.length_3d_m,
          e.area_ha
        ]);
        await conn.query(
          `INSERT INTO t10_env_overlaps 
           (version_id, line_result_id, layer_kind, class_or_name, category, rd_from_m, rd_to_m, length_2d_m, length_3d_m, area_ha)
           VALUES ?`,
          [vals]
        );
      }
    }

    // 3. Flatten KHASRA -> t10_khasra
    const khasraRow = results.find((r) => r.result_type === 'KHASRA');
    if (khasraRow) {
      const kList = typeof khasraRow.data === 'string' ? JSON.parse(khasraRow.data) : khasraRow.data;
      if (kList.length > 0) {
        const vals = kList.map((k) => [
          savedVersionId,
          defaultLineResultId,
          k.khasra_no,
          k.village,
          k.owner_name,
          k.land_type,
          k.is_private ? 1 : 0
        ]);
        await conn.query(
          `INSERT INTO t10_khasra (version_id, line_result_id, khasra_no, village, owner_name, land_type, is_private) VALUES ?`,
          [vals]
        );
      }
    }

    // 4. Flatten SCC -> t10_scc_triggers
    const sccRow = results.find((r) => r.result_type === 'SCC');
    if (sccRow) {
      const sList = typeof sccRow.data === 'string' ? JSON.parse(sccRow.data) : sccRow.data;
      if (sList.length > 0) {
        const vals = sList.map((s) => [
          savedVersionId,
          s.code,
          s.title,
          s.clause_text,
          JSON.stringify(s.basis)
        ]);
        await conn.query(
          `INSERT INTO t10_scc_triggers (version_id, code, title, clause_text, basis) VALUES ?`,
          [vals]
        );
      }
    }

    // 5. Flatten QUANTITIES -> t10_quantities
    const qtyRow = results.find((r) => r.result_type === 'QUANTITIES');
    if (qtyRow) {
      const qList = typeof qtyRow.data === 'string' ? JSON.parse(qtyRow.data) : qtyRow.data;
      if (qList.length > 0) {
        const vals = qList.map((q) => [
          savedVersionId,
          q.row_type,
          q.asset_type || null,
          q.dia_mm || null,
          q.material || null,
          q.head_zone || null,
          q.strata || null,
          q.slope_class || null,
          q.item || null,
          q.unit || null,
          q.qty || null,
          q.volume_m3 || null
        ]);
        await conn.query(
          `INSERT INTO t10_quantities 
           (version_id, row_type, asset_type, dia_mm, material, head_zone, strata, slope_class, item, unit, qty, volume_m3)
           VALUES ?`,
          [vals]
        );
      }
    }
  }
};

export default dprTool10ComputeService;