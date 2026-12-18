// src/models/userModel.js
import db from '../config/db.js';

// Naya user save karo (abhi password plain text me, simple version)
export const createUser = async (email, password) => {
  const [result] = await db.execute(
    'INSERT INTO users (email, password) VALUES (?, ?)',
    [email, password]
  );
  return result.insertId;
};

// Email se user dhundo (nahi mila to null)
export const findUserByEmail = async (email) => {
  const [rows] = await db.execute(
    'SELECT id, email, password FROM users WHERE email = ? LIMIT 1',
    [email]
  );
  return rows[0] || null;
};