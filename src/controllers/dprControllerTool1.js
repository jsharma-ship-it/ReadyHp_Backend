import {
  saveDprTool1Scheme,
  getDprTool1Schemes,
  getDprTool1SchemeById,
  deleteDprTool1Scheme,
} from '../models/dprTool1Model.js';

// 1. Create / save scheme
export const createScheme = async (req, res, next) => {
  try {
    const schemePayload = req.body;

    if (!schemePayload || Object.keys(schemePayload).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Payload missing! Please provide valid DPR Tool-1 form inputs.',
      });
    }

    if (!schemePayload.scheme_population?.scheme_name) {
      return res.status(400).json({
        success: false,
        message: 'scheme_name is required.',
      });
    }

    const saveResult = await saveDprTool1Scheme(schemePayload);

    return res.status(201).json({
      success: true,
      message: 'DPR Tool-1 Scheme created and saved successfully!',
      schemeId: saveResult.insertId,
    });
  } catch (error) {
    console.error('Error creating DPR scheme:', error);
    next(error);
  }
};

// 2. Get all schemes
export const getAllSchemes = async (req, res, next) => {
  try {
    const schemes = await getDprTool1Schemes();
    res.json({ success: true, count: schemes.length, data: schemes });
  } catch (error) {
    next(error);
  }
};

// 3. Get scheme by id
export const getSchemeById = async (req, res, next) => {
  try {
    const scheme = await getDprTool1SchemeById(req.params.id);

    if (!scheme) {
      return res.status(404).json({ success: false, message: 'Scheme not found.' });
    }

    res.json({ success: true, data: scheme });
  } catch (error) {
    next(error);
  }
};

// 4. Delete scheme
export const deleteScheme = async (req, res, next) => {
  try {
    const deleted = await deleteDprTool1Scheme(req.params.id);

    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Scheme not found.' });
    }

    res.json({ success: true, message: 'Scheme deleted successfully.' });
  } catch (error) {
    next(error);
  }
};