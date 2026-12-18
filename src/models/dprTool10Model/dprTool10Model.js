import db from '../../config/db.js';

import dprTool10ComputeService from '../../services/dprTool10ComputeService/dprTool10ComputeService.js';

const DEFAULT_PARAMS = {
  step_m: 25,
  row_width_m: 3.0,
  prom_m: 15,
  zmid_m: 1200,
  zhi_m: 1800,
  bpt_head_m: 60,
  snow_m: 1.5,
  trench_w_m: 0.8,
  trench_d_m: 1.2
};

const dprTool10Model = {
  // ==========================================
  // 1. PROJECTS CRUD (t10_projects)
  // ==========================================
  createProject: async (data, userId) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const [projResult] = await conn.query(
        `INSERT INTO t10_projects 
         (scheme_code, name, scheme_id, district, division, block_name, village, status, notes, created_by) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.scheme_code,
          data.name,
          data.scheme_id || null,
          data.district || null,
          data.division || null,
          data.block_name || null,
          data.village || null,
          data.status || 'DRAFT',
          data.notes || null,
          userId || null
        ]
      );

      const projectId = projResult.insertId;

      // Har naye project ke saath default WORKING version create karein
      const [verResult] = await conn.query(
        `INSERT INTO t10_versions 
         (project_id, version_label, status, is_latest_saved, params, note, created_by) 
         VALUES (?, 'WORKING', 'WORKING', 0, ?, 'Initial working draft', ?)`,
        [projectId, JSON.stringify(data.params || DEFAULT_PARAMS), userId || null]
      );

      await conn.commit();
      return { project_id: projectId, working_version_id: verResult.insertId };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },

  getAllProjects: async (filters) => {
    let sql = `
      SELECT p.*, 
        (SELECT id FROM t10_versions v WHERE v.project_id = p.id AND v.status = 'WORKING' LIMIT 1) AS working_version_id,
        (SELECT version_label FROM t10_versions v WHERE v.project_id = p.id AND v.is_latest_saved = 1 LIMIT 1) AS latest_saved_version
      FROM t10_projects p
      WHERE 1=1
    `;
    const params = [];

    if (filters.district) {
      sql += ` AND p.district = ?`;
      params.push(filters.district);
    }
    if (filters.division) {
      sql += ` AND p.division = ?`;
      params.push(filters.division);
    }
    if (filters.status) {
      sql += ` AND p.status = ?`;
      params.push(filters.status);
    }
    if (filters.scheme_id) {
      sql += ` AND p.scheme_id = ?`;
      params.push(filters.scheme_id);
    }

    sql += ` ORDER BY p.updated_at DESC`;
    const [rows] = await db.query(sql, params);
    return rows;
  },

  getProjectById: async (projectId) => {
    const [projects] = await db.query(`SELECT * FROM t10_projects WHERE id = ?`, [projectId]);
    if (!projects.length) return null;

    const [versions] = await db.query(
      `SELECT id, version_label, status, parent_version_id, is_latest_saved, params, note, 
              total_length_plan_m, total_length_3d_m, forest_ha, fca_area_ha, landslide_length_m, 
              khasra_count, crossings_count, max_rl, computed_at, saved_at, created_by, created_at 
       FROM t10_versions 
       WHERE project_id = ? 
       ORDER BY FIELD(status, 'WORKING', 'SAVED'), created_at DESC`,
      [projectId]
    );

    return { ...projects[0], versions };
  },

  updateProject: async (projectId, data) => {
    const [result] = await db.query(
      `UPDATE t10_projects 
       SET name = COALESCE(?, name),
           scheme_id = COALESCE(?, scheme_id),
           district = COALESCE(?, district),
           division = COALESCE(?, division),
           block_name = COALESCE(?, block_name),
           village = COALESCE(?, village),
           status = COALESCE(?, status),
           notes = COALESCE(?, notes)
       WHERE id = ?`,
      [
        data.name || null,
        data.scheme_id || null,
        data.district || null,
        data.division || null,
        data.block_name || null,
        data.village || null,
        data.status || null,
        data.notes || null,
        projectId
      ]
    );
    return result.affectedRows > 0;
  },

  deleteProject: async (projectId) => {
    const [result] = await db.query(`DELETE FROM t10_projects WHERE id = ?`, [projectId]);
    return result.affectedRows > 0;
  },

  // ==========================================
  // 2. VERSIONS & SNAPSHOTS (t10_versions)
  // ==========================================
  getVersionDetails: async (versionId) => {
    const [versions] = await db.query(`SELECT * FROM t10_versions WHERE id = ?`, [versionId]);
    if (!versions.length) return null;

    const [features] = await db.query(
      `SELECT * FROM t10_features WHERE version_id = ? ORDER BY sort_order ASC, id ASC`,
      [versionId]
    );

    return { ...versions[0], features };
  },

  updateWorkingParams: async (versionId, paramsObj, note) => {
    const [result] = await db.query(
      `UPDATE t10_versions 
       SET params = COALESCE(?, params),
           note = COALESCE(?, note)
       WHERE id = ? AND status = 'WORKING'`,
      [paramsObj ? JSON.stringify(paramsObj) : null, note || null, versionId]
    );
    return result.affectedRows > 0;
  },

  saveAsNewVersion: async (projectId, workingVersionId, versionLabel, parentVersionId, note, deltaLog, userId) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      // 1. Active WORKING version fetch karein
      const [workingRows] = await conn.query(
        `SELECT * FROM t10_versions WHERE id = ? AND project_id = ? AND status = 'WORKING'`,
        [workingVersionId, projectId]
      );
      if (!workingRows.length) {
        throw new Error('Active WORKING version not found for this project.');
      }
      const working = workingRows[0];

      // 2. Purane SAVED versions ka is_latest_saved = 0 karein
      await conn.query(
        `UPDATE t10_versions SET is_latest_saved = 0 WHERE project_id = ? AND status = 'SAVED'`,
        [projectId]
      );

      // 3. Naya SAVED version insert karein
      const [newVer] = await conn.query(
        `INSERT INTO t10_versions 
         (project_id, version_label, status, parent_version_id, is_latest_saved, params, delta_log, note,
          total_length_plan_m, total_length_3d_m, forest_ha, fca_area_ha, landslide_length_m,
          khasra_count, crossings_count, max_rl, computed_at, saved_at, created_by) 
         VALUES (?, ?, 'SAVED', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          projectId,
          versionLabel,
          parentVersionId || null,
          typeof working.params === 'string' ? working.params : JSON.stringify(working.params),
          deltaLog ? JSON.stringify(deltaLog) : null,
          note || null,
          working.total_length_plan_m,
          working.total_length_3d_m,
          working.forest_ha,
          working.fca_area_ha,
          working.landslide_length_m,
          working.khasra_count,
          working.crossings_count,
          working.max_rl,
          working.computed_at,
          userId || null
        ]
      );
      const savedVersionId = newVer.insertId;

      // 4. Working version ke saare GIS features ko naye Saved version mein clone karein
      await conn.query(
        `INSERT INTO t10_features 
         (version_id, feature_uid, name, asset_type, geom_type, z_source, rl_override, 
          stage, direction_no, dia_mm, material, dma_name, attributes, coordinates, sort_order)
         SELECT ?, feature_uid, name, asset_type, geom_type, z_source, rl_override, 
                stage, direction_no, dia_mm, material, dma_name, attributes, coordinates, sort_order
         FROM t10_features WHERE version_id = ?`,
        [savedVersionId, workingVersionId]
      );

      // 5. Compute results ko 5 reporting tables mein flatten karein
      await dprTool10ComputeService.flattenResultsToReportingTables(conn, workingVersionId, savedVersionId);

      await conn.commit();
      return { saved_version_id: savedVersionId, version_label: versionLabel };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },

  // ==========================================
  // 3. GIS FEATURES CRUD (t10_features)
  // ==========================================
  syncVersionFeatures: async (versionId, featuresList) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();

      const [ver] = await conn.query(`SELECT status FROM t10_versions WHERE id = ?`, [versionId]);
      if (!ver.length) throw new Error('Version not found.');
      if (ver[0].status !== 'WORKING') {
        throw new Error('Cannot modify features of a SAVED version. Edit the WORKING draft instead.');
      }

      await conn.query(`DELETE FROM t10_features WHERE version_id = ?`, [versionId]);

      if (featuresList && featuresList.length > 0) {
        const values = featuresList.map((f, index) => [
          versionId,
          f.feature_uid || null,
          f.name || null,
          f.asset_type,
          f.geom_type,
          f.z_source || 'ORDINARY',
          f.rl_override !== undefined ? f.rl_override : null,
          f.stage || null,
          f.direction_no || null,
          f.dia_mm || null,
          f.material || null,
          f.dma_name || null,
          f.attributes ? JSON.stringify(f.attributes) : null,
          JSON.stringify(f.coordinates),
          f.sort_order !== undefined ? f.sort_order : index
        ]);

        await conn.query(
          `INSERT INTO t10_features 
           (version_id, feature_uid, name, asset_type, geom_type, z_source, rl_override, 
            stage, direction_no, dia_mm, material, dma_name, attributes, coordinates, sort_order) 
           VALUES ?`,
          [values]
        );
      }

      await conn.commit();
      return { synced_count: featuresList ? featuresList.length : 0 };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },

  deleteSingleFeature: async (versionId, featureUid) => {
    const [result] = await db.query(
      `DELETE f FROM t10_features f
       JOIN t10_versions v ON f.version_id = v.id
       WHERE f.version_id = ? AND f.feature_uid = ? AND v.status = 'WORKING'`,
      [versionId, featureUid]
    );
    return result.affectedRows > 0;
  }
};

export default dprTool10Model;