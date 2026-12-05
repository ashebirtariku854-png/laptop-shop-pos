const express = require('express');
const mongoose = require('mongoose');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const cors = require('cors');
require('dotenv').config();

const app = express();

// Serve static files (HTML, CSS, etc.)
app.use(express.static(__dirname));

// Middleware
app.use(cors());
app.use(express.json());

// MongoDB Connection
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('MongoDB connected'))
  .catch(err => console.error('MongoDB error:', err));

// Cloudinary Configuration
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Laptop Schema
const laptopSchema = new mongoose.Schema({
  brand: String,
  model: String,
  price: Number,
  quantity: Number,
  image: String,
  warranty: String,
  createdAt: { type: Date, default: Date.now }
});

const Laptop = mongoose.model('Laptop', laptopSchema);

// Multer for file upload
const upload = multer({ storage: multer.memoryStorage() });

// API Routes

// Get all laptops
app.get('/api/laptops', async (req, res) => {
  try {
    const laptops = await Laptop.find();
    res.json(laptops);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add new laptop
app.post('/api/laptops', upload.single('image'), async (req, res) => {
  try {
    let imageUrl = '';

    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'laptop-shop' },
          (error, result) => {
            if (error) reject(error);
            else resolve(result);
          }
        );
        stream.end(req.file.buffer);
      });
      imageUrl = result.secure_url;
    }

    const laptop = new Laptop({
      brand: req.body.brand,
      model: req.body.model,
      price: req.body.price,
      quantity: req.body.quantity,
      image: imageUrl,
      warranty: req.body.warranty
    });

    await laptop.save();
    res.json(laptop);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update laptop
app.put('/api/laptops/:id', async (req, res) => {
  try {
    const laptop = await Laptop.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(laptop);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete laptop
app.delete('/api/laptops/:id', async (req, res) => {
  try {
    await Laptop.findByIdAndDelete(req.params.id);
    res.json({ message: 'Laptop deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
