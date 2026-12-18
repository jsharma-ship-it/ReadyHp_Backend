import dprTool10Model from '../../models/dprTool10Model/dprTool10Model.js';

const dprTool10Controller = {
  // POST /dpr/dpr-tool10/projects
  createProject: async (req, res) => {
    try {
      const { scheme_code, name } = req.body;
      if (!scheme_code || !name) {
        return res.status(400).json({
          status: false,
          message: 'scheme_code and name are required.'
        });
      }

      const userId = req.user ? req.user.id : (req.body.created_by || null);
      const data = await dprTool10Model.createProject(req.body, userId);

      return res.status(201).json({
        status: true,
        message: 'Toolkit 10 project and initial WORKING draft created successfully.',
        data
      });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ status: false, message: 'scheme_code already exists.' });
      }
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/projects
  getAllProjects: async (req, res) => {
    try {
      const projects = await dprTool10Model.getAllProjects(req.query);
      return res.status(200).json({ status: true, count: projects.length, data: projects });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/projects/:projectId
  getProjectById: async (req, res) => {
    try {
      const project = await dprTool10Model.getProjectById(req.params.projectId);
      if (!project) {
        return res.status(404).json({ status: false, message: 'Project not found.' });
      }
      return res.status(200).json({ status: true, data: project });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // PUT /dpr/dpr-tool10/projects/:projectId
  updateProject: async (req, res) => {
    try {
      const updated = await dprTool10Model.updateProject(req.params.projectId, req.body);
      if (!updated) {
        return res.status(404).json({ status: false, message: 'Project not found or no changes made.' });
      }
      return res.status(200).json({ status: true, message: 'Project updated successfully.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // DELETE /dpr/dpr-tool10/projects/:projectId
  deleteProject: async (req, res) => {
    try {
      const deleted = await dprTool10Model.deleteProject(req.params.projectId);
      if (!deleted) {
        return res.status(404).json({ status: false, message: 'Project not found.' });
      }
      return res.status(200).json({ status: true, message: 'Project deleted successfully.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/versions/:versionId
  getVersionDetails: async (req, res) => {
    try {
      const version = await dprTool10Model.getVersionDetails(req.params.versionId);
      if (!version) {
        return res.status(404).json({ status: false, message: 'Version not found.' });
      }
      return res.status(200).json({ status: true, data: version });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // PATCH /dpr/dpr-tool10/versions/:versionId/params
  updateWorkingParams: async (req, res) => {
    try {
      const { params, note } = req.body;
      const updated = await dprTool10Model.updateWorkingParams(
        req.params.versionId,
        params,
        note
      );
      if (!updated) {
        return res.status(400).json({
          status: false,
          message: 'Version not found or cannot edit a SAVED version.'
        });
      }
      return res.status(200).json({ status: true, message: 'Working parameters updated.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // POST /dpr/dpr-tool10/projects/:projectId/versions/save
  saveAsNewVersion: async (req, res) => {
    try {
      const { working_version_id, version_label, parent_version_id, note, delta_log } = req.body;
      if (!working_version_id || !version_label) {
        return res.status(400).json({
          status: false,
          message: 'working_version_id and version_label (e.g., v1.0) are required.'
        });
      }

      const userId = req.user ? req.user.id : (req.body.created_by || null);
      const result = await dprTool10Model.saveAsNewVersion(
        req.params.projectId,
        working_version_id,
        version_label,
        parent_version_id,
        note,
        delta_log,
        userId
      );

      return res.status(201).json({
        status: true,
        message: `Snapshot ${version_label} saved successfully.`,
        data: result
      });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ status: false, message: 'version_label already exists for this project.' });
      }
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // PUT /dpr/dpr-tool10/versions/:versionId/features
  syncVersionFeatures: async (req, res) => {
    try {
      const { features } = req.body;
      if (!Array.isArray(features)) {
        return res.status(400).json({ status: false, message: 'features must be an array.' });
      }

      const result = await dprTool10Model.syncVersionFeatures(req.params.versionId, features);
      return res.status(200).json({
        status: true,
        message: 'GIS features synced to WORKING draft.',
        data: result
      });
    } catch (error) {
      return res.status(400).json({ status: false, message: error.message });
    }
  },

  // DELETE /dpr/dpr-tool10/versions/:versionId/features/:featureUid
  deleteSingleFeature: async (req, res) => {
    try {
      const deleted = await dprTool10Model.deleteSingleFeature(
        req.params.versionId,
        req.params.featureUid
      );
      if (!deleted) {
        return res.status(400).json({
          status: false,
          message: 'Feature not found or version is locked (SAVED).'
        });
      }
      return res.status(200).json({ status: true, message: 'Feature deleted.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  }
};

export default dprTool10Controller;