import express from 'express';
import {
  createScheme,
  getAllSchemes,
  getSchemeById,
  deleteScheme,
} from '../controllers/dprControllerTool1.js';

const router = express.Router();

router.post('/create', createScheme);
router.post('/save', createScheme); // alias for the Save button
router.get('/getAllSchemes', getAllSchemes);
router.get('/getSchemeById:id', getSchemeById);
router.delete('/:id', deleteScheme);

export default router;