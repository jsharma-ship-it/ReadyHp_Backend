// src/controllers/authController.js
import { createUser, findUserByEmail } from '../models/userModel.js';

const cleanEmail = (email) => String(email ?? '').trim().toLowerCase();

// POST /register  -> { email, password } DB me save
export const register = async (req, res, next) => {
  try {
    const email = cleanEmail(req.body?.email);
    const password = req.body?.password;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required' });
    }

    if (await findUserByEmail(email)) {
      return res.status(409).json({ success: false, message: 'User already exists' });
    }

    const id = await createUser(email, password);
    return res.status(201).json({
      success: true,
      message: 'User saved successfully',
      user: { id, email },
    });
  } catch (error) {
    console.error('Error in register:', error);
    next(error);
  }
};

// POST /login  -> DB me email + password match (JWT token baad me jodenge)
export const login = async (req, res, next) => {
  try {
    const email = cleanEmail(req.body?.email);
    const password = req.body?.password;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required' });
    }

    const user = await findUserByEmail(email);
    if (!user || user.password !== password) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    return res.json({
      success: true,
      message: 'Login successful',
      user: { id: user.id, email: user.email },
    });
  } catch (error) {
    console.error('Error in login:', error);
    next(error);
  }
};