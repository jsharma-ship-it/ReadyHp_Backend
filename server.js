import express from 'express';
import 'dotenv/config';
import cors from 'cors';
import dprRoutes from './src/routes/dprTool1Routes.js';
import authRoutes from './src/routes/authRoutes.js'; 
import dprTool10Routes from './src/routes/dprTool10Routes.js';


const app = express();
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0'; // Har IP par run hone ke liye

// Middlewares
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '50mb' })); // <-- GIS features/GeoJSON payload ke liye limit badhayi

// Root Route
app.get('/', (req, res) => {
  res.send('JSV DPR Tool-1 Express ES Module Backend Running Successfully!');
});

// Route Mounting (Sabhi /dpr routes dprRoutes.js se aayenge)
app.use('/dpr', authRoutes);
app.use('/dpr', dprRoutes);
app.use('/dpr/dpr-tool10', dprTool10Routes);

// Start Server
app.listen(PORT, HOST, () => {
  console.log(`🚀 Express Server running on http://${HOST}:${PORT}`);
  console.log(`📡 Localhost: http://localhost:${PORT}`);
  console.log(`🌐 Network IP: http://<YOUR_SERVER_IP>:${PORT}`);
});