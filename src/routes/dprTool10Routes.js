import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import dprTool10Controller from '../controllers/dprTool10Controller/dprTool10Controller.js';
import dprTool10LayerController from '../controllers/dprTool10Controller/dprTool10LayerController.js';
import dprTool10ReportController from '../controllers/dprTool10Controller/dprTool10ReportController.js';

const router = express.Router();

// Ensure upload directories exist
const tempDir = 'uploads/t10/temp';
const demDir = 'uploads/t10/dem';
fs.mkdirSync(tempDir, { recursive: true });
fs.mkdirSync(demDir, { recursive: true });

// Multer for Thematic Layers (temp storage, deleted after DB insert)
const uploadLayer = multer({
  dest: tempDir,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

// Multer for DEM GeoTIFF files (persistent disk storage)
const demStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, demDir),
  filename: (req, file, cb) => {
    const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    cb(null, safeName);
  }
});
const uploadDem = multer({
  storage: demStorage,
  limits: { fileSize: 200 * 1024 * 1024 } // 200MB
});

// ==========================================
// 1. PROJECTS, VERSIONS & GIS FEATURES
// ==========================================
router.post('/projects', dprTool10Controller.createProject);
router.get('/projects', dprTool10Controller.getAllProjects);
router.get('/projects/:projectId', dprTool10Controller.getProjectById);
router.put('/projects/:projectId', dprTool10Controller.updateProject);
router.delete('/projects/:projectId', dprTool10Controller.deleteProject);

router.get('/versions/:versionId', dprTool10Controller.getVersionDetails);
router.patch('/versions/:versionId/params', dprTool10Controller.updateWorkingParams);
router.post('/projects/:projectId/versions/save', dprTool10Controller.saveAsNewVersion);

router.put('/versions/:versionId/features', dprTool10Controller.syncVersionFeatures);
router.delete('/versions/:versionId/features/:featureUid', dprTool10Controller.deleteSingleFeature);

// ==========================================
// 2. THEMATIC LAYERS & DEM FILES
// ==========================================
router.post('/projects/:projectId/layers', uploadLayer.single('file'), dprTool10LayerController.uploadThematicLayer);
router.get('/projects/:projectId/layers', dprTool10LayerController.getProjectLayers);
router.get('/layers/:layerId', dprTool10LayerController.getLayerDetails);
router.patch('/layers/:layerId/toggle', dprTool10LayerController.toggleLayerActive);
router.delete('/layers/:layerId', dprTool10LayerController.deleteLayer);

router.post('/projects/:projectId/dem', uploadDem.single('file'), dprTool10LayerController.uploadDemFile);
router.get('/projects/:projectId/dem', dprTool10LayerController.getProjectDemFiles);
router.delete('/dem/:demId', dprTool10LayerController.deleteDemFile);


// ==========================================
// 3. SPATIAL COMPUTE & REPORTS
// ==========================================
router.post('/versions/:versionId/compute', dprTool10ReportController.runVersionCompute);
router.get('/versions/:versionId/results', dprTool10ReportController.getVersionComputeResults);
router.get('/versions/:versionId/scc-triggers', dprTool10ReportController.getVersionSccTriggers);

router.get('/reports/schemes', dprTool10ReportController.getSchemeSummaryReport);
router.get('/reports/districts', dprTool10ReportController.getDistrictSummaryReport);
router.get('/reports/pipe-quantities', dprTool10ReportController.getPipeQuantitiesReport);
router.get('/reports/forest', dprTool10ReportController.getForestClearanceReport);
export default router;