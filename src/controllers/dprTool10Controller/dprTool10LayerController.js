import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import { DOMParser } from '@xmldom/xmldom';
import * as toGeoJSON from '@tmcw/togeojson';
import dprTool10LayerModel from '../../models/dprTool10Model/dprTool10LayerModel.js';

const VALID_LAYER_KINDS = ['FOREST', 'LULC', 'SOIL', 'LANDSLIDE', 'HYDRO', 'CADASTRAL', 'BOUNDARY'];

function parseUploadedSpatialFile(filePath, originalName) {
  const ext = path.extname(originalName).toLowerCase();
  const rawBuffer = fs.readFileSync(filePath);

  if (ext === '.geojson' || ext === '.json') {
    const parsed = JSON.parse(rawBuffer.toString('utf8'));
    if (parsed.type === 'FeatureCollection') return parsed.features || [];
    if (parsed.type === 'Feature') return [parsed];
    throw new Error('Invalid GeoJSON format. Expected FeatureCollection or Feature.');
  }

  if (ext === '.kml') {
    const kmlDom = new DOMParser().parseFromString(rawBuffer.toString('utf8'), 'text/xml');
    const converted = toGeoJSON.kml(kmlDom);
    return converted.features || [];
  }

  if (ext === '.kmz') {
    const zip = new AdmZip(rawBuffer);
    const kmlEntry = zip.getEntries().find((e) => e.entryName.toLowerCase().endsWith('.kml'));
    if (!kmlEntry) throw new Error('No .kml file found inside the uploaded .kmz archive.');
    const kmlText = kmlEntry.getData().toString('utf8');
    const kmlDom = new DOMParser().parseFromString(kmlText, 'text/xml');
    const converted = toGeoJSON.kml(kmlDom);
    return converted.features || [];
  }

  throw new Error('Unsupported spatial file format. Upload .geojson, .json, .kml, or .kmz');
}

const dprTool10LayerController = {
  // POST /dpr/dpr-tool10/projects/:projectId/layers
  uploadThematicLayer: async (req, res) => {
    let tempFilePath = req.file ? req.file.path : null;
    try {
      const { projectId } = req.params;
      const kind = (req.body.kind || '').toUpperCase();
      const name = req.body.name || (req.file ? req.file.originalname : null);

      if (!VALID_LAYER_KINDS.includes(kind)) {
        return res.status(400).json({
          status: false,
          message: `Invalid layer kind. Must be one of: ${VALID_LAYER_KINDS.join(', ')}`
        });
      }
      if (!name) {
        return res.status(400).json({ status: false, message: 'Layer name is required.' });
      }

      let features = [];
      let sourceLabel = req.body.source || (req.file ? req.file.originalname : 'API_JSON');

      if (req.file) {
        features = parseUploadedSpatialFile(req.file.path, req.file.originalname);
      } else if (req.body.geojson) {
        const gj = typeof req.body.geojson === 'string' ? JSON.parse(req.body.geojson) : req.body.geojson;
        features = gj.type === 'FeatureCollection' ? (gj.features || []) : (gj.features || []);
      } else {
        return res.status(400).json({
          status: false,
          message: 'Please upload a spatial file (.geojson/.kml/.kmz) or provide geojson in body.'
        });
      }

      const userId = req.user ? req.user.id : (req.body.created_by || null);
      const result = await dprTool10LayerModel.createLayerWithFeatures(
        projectId,
        { kind, name, source: sourceLabel },
        features,
        userId
      );

      return res.status(201).json({
        status: true,
        message: `Layer '${name}' (${kind}) uploaded and indexed successfully.`,
        data: result
      });
    } catch (error) {
      return res.status(400).json({ status: false, message: error.message });
    } finally {
      // Temp file ko parse karne ke baad delete karein (data DB mein save ho chuka hai)
      if (tempFilePath && fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    }
  },

  // GET /dpr/dpr-tool10/projects/:projectId/layers
  getProjectLayers: async (req, res) => {
    try {
      const layers = await dprTool10LayerModel.getProjectLayers(req.params.projectId);
      return res.status(200).json({ status: true, count: layers.length, data: layers });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/layers/:layerId
  getLayerDetails: async (req, res) => {
    try {
      const layer = await dprTool10LayerModel.getLayerWithFeatures(req.params.layerId);
      if (!layer) {
        return res.status(404).json({ status: false, message: 'Layer not found.' });
      }
      return res.status(200).json({ status: true, data: layer });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // PATCH /dpr/dpr-tool10/layers/:layerId/toggle
  toggleLayerActive: async (req, res) => {
    try {
      const { active } = req.body;
      if (active === undefined) {
        return res.status(400).json({ status: false, message: 'active (true/false or 1/0) is required.' });
      }
      const updated = await dprTool10LayerModel.toggleLayerActive(req.params.layerId, active);
      if (!updated) {
        return res.status(404).json({ status: false, message: 'Layer not found.' });
      }
      return res.status(200).json({ status: true, message: 'Layer visibility updated.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // DELETE /dpr/dpr-tool10/layers/:layerId
  deleteLayer: async (req, res) => {
    try {
      const deleted = await dprTool10LayerModel.deleteLayer(req.params.layerId);
      if (!deleted) {
        return res.status(404).json({ status: false, message: 'Layer not found.' });
      }
      return res.status(200).json({ status: true, message: 'Layer deleted successfully.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // ==========================================
  // DEM UPLOAD & MANAGEMENT
  // ==========================================
  // POST /dpr/dpr-tool10/projects/:projectId/dem
  uploadDemFile: async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ status: false, message: 'DEM GeoTIFF (.tif/.tiff) file is required.' });
      }

      const { projectId } = req.params;
      const userId = req.user ? req.user.id : (req.body.created_by || null);

      const demData = {
        file_name: req.file.originalname,
        file_path: req.file.path.replace(/\\/g, '/'),
        crs: req.body.crs || 'EPSG:4326',
        resolution_m: req.body.resolution_m ? parseFloat(req.body.resolution_m) : null,
        bbox: req.body.bbox ? (typeof req.body.bbox === 'string' ? JSON.parse(req.body.bbox) : req.body.bbox) : null
      };

      const saved = await dprTool10LayerModel.saveDemMetadata(projectId, demData, userId);

      return res.status(201).json({
        status: true,
        message: 'DEM file uploaded and registered successfully.',
        data: saved
      });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // GET /dpr/dpr-tool10/projects/:projectId/dem
  getProjectDemFiles: async (req, res) => {
    try {
      const files = await dprTool10LayerModel.getProjectDemFiles(req.params.projectId);
      return res.status(200).json({ status: true, count: files.length, data: files });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  },

  // DELETE /dpr/dpr-tool10/dem/:demId
  deleteDemFile: async (req, res) => {
    try {
      const filePath = await dprTool10LayerModel.deleteDemFile(req.params.demId);
      if (!filePath) {
        return res.status(404).json({ status: false, message: 'DEM record not found.' });
      }
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return res.status(200).json({ status: true, message: 'DEM file and metadata deleted.' });
    } catch (error) {
      return res.status(500).json({ status: false, message: error.message });
    }
  }
};

export default dprTool10LayerController;