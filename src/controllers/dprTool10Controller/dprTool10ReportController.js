import db from '../../config/db.js';
import dprTool10ComputeService from '../../services/dprTool10ComputeService/dprTool10ComputeService.js';

const dprTool10ReportController = {
  // POST /dpr/dpr-tool10/versions/:versionId/compute
  runVersionCompute: async (req, res) => {
    try {
      const result = await dprTool10ComputeService.computeVersion(req.params.versionId);
      return res.status(200).json({
        status: true,
        message: 'Spatial & hydraulic compute completed successfully.',
        data: result
      });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/versions/:versionId/results
  getVersionComputeResults: async (req, res) => {
    try {
      const { type } = req.query; // Optional: LINE, ENV, CROSSINGS, KHASRA, TRENCH, SCC, QUANTITIES, SUMMARY
      let sql = `SELECT id, result_type, feature_id, data, created_at FROM t10_results WHERE version_id = ?`;
      const params = [req.params.versionId];

      if (type) {
        sql += ` AND result_type = ?`;
        params.push(type.toUpperCase());
      }

      const [rows] = await db.query(sql, params);
      const formatted = rows.map((r) => ({
        ...r,
        data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data
      }));

      return res.status(200).json({ status: true, count: formatted.length, data: formatted });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/reports/schemes (View 1: v_t10_scheme_summary)
  getSchemeSummaryReport: async (req, res) => {
    try {
      let sql = `SELECT * FROM v_t10_scheme_summary WHERE 1=1`;
      const params = [];
      if (req.query.district) { sql += ` AND district = ?`; params.push(req.query.district); }
      if (req.query.division) { sql += ` AND division = ?`; params.push(req.query.division); }
      const [rows] = await db.query(sql, params);
      return res.status(200).json({ status: true, count: rows.length, data: rows });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/reports/districts (View 2: v_t10_district_summary)
  getDistrictSummaryReport: async (req, res) => {
    try {
      const [rows] = await db.query(`SELECT * FROM v_t10_district_summary`);
      return res.status(200).json({ status: true, count: rows.length, data: rows });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/reports/pipe-quantities (View 3: v_t10_pipe_quantities)
  getPipeQuantitiesReport: async (req, res) => {
    try {
      let sql = `SELECT * FROM v_t10_pipe_quantities WHERE 1=1`;
      const params = [];
      if (req.query.project_id) { sql += ` AND project_id = ?`; params.push(req.query.project_id); }
      if (req.query.district) { sql += ` AND district = ?`; params.push(req.query.district); }
      const [rows] = await db.query(sql, params);
      return res.status(200).json({ status: true, count: rows.length, data: rows });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/reports/forest (View 4: v_t10_forest_report)
  getForestClearanceReport: async (req, res) => {
    try {
      let sql = `SELECT * FROM v_t10_forest_report WHERE 1=1`;
      const params = [];
      if (req.query.project_id) { sql += ` AND project_id = ?`; params.push(req.query.project_id); }
      if (req.query.district) { sql += ` AND district = ?`; params.push(req.query.district); }
      const [rows] = await db.query(sql, params);
      return res.status(200).json({ status: true, count: rows.length, data: rows });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/versions/:versionId/scc-triggers (For Toolkit 9 integration)
  getVersionSccTriggers: async (req, res) => {
    try {
      const [rows] = await db.query(
        `SELECT * FROM t10_scc_triggers WHERE version_id = ? ORDER BY id ASC`,
        [req.params.versionId]
      );
      return res.status(200).json({ status: true, count: rows.length, data: rows });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  }
};

export default dprTool10ReportController;
