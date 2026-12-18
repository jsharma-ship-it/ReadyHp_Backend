import db from '../../config/db.js';

// Helper: Kisi bhi GeoJSON geometry (Polygon, MultiPolygon, LineString, Point) ka BBox nikalne ke liye
function computeGeometryBBox(geometry) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;

  function traverseCoords(coords) {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const [lon, lat] = coords;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    } else {
      for (const child of coords) {
        traverseCoords(child);
      }
    }
  }

  if (geometry && geometry.coordinates) {
    traverseCoords(geometry.coordinates);
  }

  if (minLon === Infinity) {
    return { minLon: null, minLat: null, maxLon: null, maxLat: null };
  }
  return { minLon, minLat, maxLon, maxLat };
}

const dprTool10LayerModel = {
  // ==========================================
  // 1. THEMATIC LAYERS (t10_layers + t10_layer_features)
  // ==========================================
  createLayerWithFeatures: async (projectId, layerMeta, geojsonFeatures, userId) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const [layerRes] = await conn.query(
        `INSERT INTO t10_layers (project_id, kind, name, source, active, created_by) 
         VALUES (?, ?, ?, ?, 1, ?)`,
        [
          projectId,
          layerMeta.kind, // 'FOREST','LULC','SOIL','LANDSLIDE','HYDRO','CADASTRAL','BOUNDARY'
          layerMeta.name,
          layerMeta.source || null,
          userId || null
        ]
      );

      const layerId = layerRes.insertId;

      if (geojsonFeatures && geojsonFeatures.length > 0) {
        const validFeatures = geojsonFeatures.filter((f) => f && f.geometry);
        const batchSize = 500;

        for (let i = 0; i < validFeatures.length; i += batchSize) {
          const chunk = validFeatures.slice(i, i + batchSize);
          const values = chunk.map((f) => {
            const bbox = computeGeometryBBox(f.geometry);
            return [
              layerId,
              f.properties ? JSON.stringify(f.properties) : null,
              JSON.stringify(f.geometry),
              bbox.minLon,
              bbox.minLat,
              bbox.maxLon,
              bbox.maxLat
            ];
          });

          await conn.query(
            `INSERT INTO t10_layer_features 
             (layer_id, properties, geometry, bbox_min_lon, bbox_min_lat, bbox_max_lon, bbox_max_lat) 
             VALUES ?`,
            [values]
          );
        }
      }

      await conn.commit();
      return {
        layer_id: layerId,
        kind: layerMeta.kind,
        name: layerMeta.name,
        features_inserted: geojsonFeatures ? geojsonFeatures.length : 0
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },

  getProjectLayers: async (projectId) => {
    const [layers] = await db.query(
      `SELECT l.*, 
        (SELECT COUNT(*) FROM t10_layer_features lf WHERE lf.layer_id = l.id) AS feature_count
       FROM t10_layers l 
       WHERE l.project_id = ? 
       ORDER BY l.created_at DESC`,
      [projectId]
    );
    return layers;
  },

  getLayerWithFeatures: async (layerId) => {
    const [layers] = await db.query(`SELECT * FROM t10_layers WHERE id = ?`, [layerId]);
    if (!layers.length) return null;

    const [features] = await db.query(
      `SELECT id, properties, geometry, bbox_min_lon, bbox_min_lat, bbox_max_lon, bbox_max_lat 
       FROM t10_layer_features WHERE layer_id = ?`,
      [layerId]
    );

    return {
      ...layers[0],
      geojson: {
        type: 'FeatureCollection',
        features: features.map((f) => ({
          type: 'Feature',
          id: f.id,
          properties: typeof f.properties === 'string' ? JSON.parse(f.properties) : (f.properties || {}),
          geometry: typeof f.geometry === 'string' ? JSON.parse(f.geometry) : f.geometry
        }))
      }
    };
  },

  toggleLayerActive: async (layerId, active) => {
    const [result] = await db.query(
      `UPDATE t10_layers SET active = ? WHERE id = ?`,
      [active ? 1 : 0, layerId]
    );
    return result.affectedRows > 0;
  },

  deleteLayer: async (layerId) => {
    const [result] = await db.query(`DELETE FROM t10_layers WHERE id = ?`, [layerId]);
    return result.affectedRows > 0;
  },

  // ==========================================
  // 2. DEM RASTER METADATA (t10_dem_files)
  // ==========================================
  saveDemMetadata: async (projectId, demData, userId) => {
    const [result] = await db.query(
      `INSERT INTO t10_dem_files 
       (project_id, file_name, file_path, crs, resolution_m, bbox, uploaded_by) 
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        projectId,
        demData.file_name,
        demData.file_path,
        demData.crs || 'EPSG:4326',
        demData.resolution_m || null,
        demData.bbox ? JSON.stringify(demData.bbox) : null,
        userId || null
      ]
    );
    return { dem_id: result.insertId, ...demData };
  },

  getProjectDemFiles: async (projectId) => {
    const [rows] = await db.query(
      `SELECT * FROM t10_dem_files WHERE project_id = ? ORDER BY uploaded_at DESC`,
      [projectId]
    );
    return rows;
  },

  deleteDemFile: async (demId) => {
    const [rows] = await db.query(`SELECT file_path FROM t10_dem_files WHERE id = ?`, [demId]);
    if (!rows.length) return null;

    await db.query(`DELETE FROM t10_dem_files WHERE id = ?`, [demId]);
    return rows[0].file_path;
  }
};

export default dprTool10LayerModel;