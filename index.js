const express = require('express');
const mongoose = require('mongoose');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const cors = require('cors');
require('dotenv').config();

const app = express();

app.use(express.static(__dirname));
app.use(cors());
app.use(express.json());

mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('✅ MongoDB connected'))
  .catch(err => console.error('❌ MongoDB error:', err));

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const laptopSchema = new mongoose.Schema({
  brand: String,
  model: String,
  price: Number,
  costPrice: { type: Number, default: 0 },
  quantity: Number,
  image: String,
  warranty: String,
  createdAt: { type: Date, default: Date.now }
});
const Laptop = mongoose.model('Laptop', laptopSchema);

const customerSchema = new mongoose.Schema({
  name: String,
  phone: String,
  email: String,
  createdAt: { type: Date, default: Date.now }
});
const Customer = mongoose.model('Customer', customerSchema);

const saleSchema = new mongoose.Schema({
  invoiceNo: String,
  customerId: mongoose.Schema.Types.ObjectId,
  customerName: String,
  laptopId: mongoose.Schema.Types.ObjectId,
  laptopBrand: String,
  laptopModel: String,
  quantity: Number,
  unitPrice: Number,
  total: Number,
  payment: String,
  date: { type: Date, default: Date.now }
});
const Sale = mongoose.model('Sale', saleSchema);

const warrantySchema = new mongoose.Schema({
  customerId: mongoose.Schema.Types.ObjectId,
  customerName: String,
  laptopId: mongoose.Schema.Types.ObjectId,
  laptopModel: String,
  serial: String,
  years: Number,
  startsAt: Date,
  expiresAt: Date,
  createdAt: { type: Date, default: Date.now }
});
const Warranty = mongoose.model('Warranty', warrantySchema);

const upload = multer({ storage: multer.memoryStorage() });

// LAPTOPS
app.get('/api/laptops', async (req, res) => {
  try { res.json(await Laptop.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/laptops', upload.single('image'), async (req, res) => {
  try {
    let imageUrl = '';
    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'laptop-shop' },
          (error, result) => error ? reject(error) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      imageUrl = result.secure_url;
    }
    const laptop = new Laptop({
      brand: req.body.brand,
      model: req.body.model,
      price: Number(req.body.price),
      costPrice: Number(req.body.costPrice) || 0,
      quantity: Number(req.body.quantity),
      image: imageUrl,
      warranty: req.body.warranty
    });
    await laptop.save();
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ✅ FIXED PUT endpoint
app.put('/api/laptops/:id', upload.single('image'), async (req, res) => {
  try {
    const updateData = {
      brand: req.body.brand,
      model: req.body.model,
      price: Number(req.body.price),
      costPrice: Number(req.body.costPrice) || 0,
      quantity: Number(req.body.quantity),
      warranty: req.body.warranty
    };
    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'laptop-shop' },
          (error, result) => error ? reject(error) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      updateData.image = result.secure_url;
    }
    const laptop = await Laptop.findByIdAndUpdate(req.params.id, updateData, { new: true });
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/laptops/:id', async (req, res) => {
  try {
    await Laptop.findByIdAndDelete(req.params.id);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// CUSTOMERS
app.get('/api/customers', async (req, res) => {
  try { res.json(await Customer.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/customers', async (req, res) => {
  try {
    const customer = new Customer(req.body);
    await customer.save();
    res.json(customer);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// SALES
app.get('/api/sales', async (req, res) => {
  try { res.json(await Sale.find().sort({ date: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/sales', async (req, res) => {
  try {
    const { laptopId, customerId, quantity, payment } = req.body;
    const laptop = await Laptop.findById(laptopId);
    const customer = await Customer.findById(customerId);
    if (!laptop || !customer) return res.status(404).json({ error: 'Not found' });
    if (laptop.quantity < quantity) return res.status(400).json({ error: 'Not enough stock' });
    const count = await Sale.countDocuments();
    const invoiceNo = 'INV-' + String(count + 1).padStart(4, '0');
    const sale = new Sale({
      invoiceNo, customerId: customer._id, customerName: customer.name,
      laptopId: laptop._id, laptopBrand: laptop.brand, laptopModel: laptop.model,
      quantity: Number(quantity), unitPrice: laptop.price, total: laptop.price * Number(quantity), payment
    });
    await sale.save();
    laptop.quantity -= Number(quantity);
    await laptop.save();
    const warrantyYears = parseInt(laptop.warranty) || 1;
    const startsAt = new Date();
    const expiresAt = new Date();
    expiresAt.setFullYear(expiresAt.getFullYear() + warrantyYears);
    const warranty = new Warranty({
      customerId: customer._id, customerName: customer.name,
      laptopId: laptop._id, laptopModel: laptop.model,
      serial: 'SN-' + Date.now(), years: warrantyYears, startsAt, expiresAt
    });
    await warranty.save();
    res.json({ sale, invoice: invoiceNo, warranty: warranty.serial });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// WARRANTIES
app.get('/api/warranties', async (req, res) => {
  try { res.json(await Warranty.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/', (req, res) => { res.redirect('/login.html'); });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => { console.log(`🚀 Server running on port ${PORT}`); });
