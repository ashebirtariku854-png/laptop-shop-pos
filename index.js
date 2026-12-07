const express = require('express');
const mongoose = require('mongoose');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const cors = require('cors');
const crypto = require('crypto');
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

// ==================== SCHEMAS ====================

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
  paymentStatus: { type: String, default: 'pending' },
  paymentRef: String,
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

// 🆕 NEW: Payment Schema
const paymentSchema = new mongoose.Schema({
  saleId: mongoose.Schema.Types.ObjectId,
  amount: Number,
  method: { type: String, enum: ['cash', 'telebirr', 'chapa', 'bank'] },
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  reference: String,
  phone: String,
  createdAt: { type: Date, default: Date.now }
});
const Payment = mongoose.model('Payment', paymentSchema);

// 🆕 NEW: Notification Schema
const notificationSchema = new mongoose.Schema({
  type: { type: String, enum: ['sale', 'low_stock', 'warranty_expiry', 'info', 'payment'], required: true },
  title: { type: String, required: true },
  message: { type: String, required: true },
  icon: { type: String, default: '🔔' },
  read: { type: Boolean, default: false },
  relatedId: mongoose.Schema.Types.ObjectId,
  createdAt: { type: Date, default: Date.now }
});
const Notification = mongoose.model('Notification', notificationSchema);

// 🆕 NEW: Helper function to create notification
async function createNotification(type, title, message, icon, relatedId = null) {
  try {
    const notification = new Notification({
      type,
      title,
      message,
      icon,
      relatedId
    });
    await notification.save();
    console.log(`🔔 Notification created: ${title}`);
    return notification;
  } catch (err) {
    console.error('❌ Notification error:', err.message);
  }
}

// 🆕 NEW: Check low stock and create notifications
async function checkLowStock(laptop) {
  if (laptop.quantity < 5 && laptop.quantity >= 0) {
    await createNotification(
      'low_stock',
      '⚠️ Low Stock Alert',
      `${laptop.brand} ${laptop.model} - Only ${laptop.quantity} left! Reorder suggested.`,
      '⚠️',
      laptop._id
    );
  }
}

// 🆕 NEW: Check warranty expiry (runs every hour)
async function checkWarrantyExpiry() {
  try {
    const now = new Date();
    const thirtyDaysFromNow = new Date();
    thirtyDaysFromNow.setDate(now.getDate() + 30);
    
    const expiringWarranties = await Warranty.find({
      expiresAt: { $lte: thirtyDaysFromNow, $gte: now },
      _id: { $nin: await Notification.find({ type: 'warranty_expiry' }).distinct('relatedId') }
    });
    
    for (const w of expiringWarranties) {
      await createNotification(
        'warranty_expiry',
        '⏰ Warranty Expiring Soon',
        `${w.customerName} - ${w.laptopModel} warranty expires on ${new Date(w.expiresAt).toLocaleDateString()}`,
        '⏰',
        w._id
      );
    }
  } catch (err) {
    console.error('❌ Warranty check error:', err.message);
  }
}

// Run warranty check every hour
setInterval(checkWarrantyExpiry, 3600000);
// Also run once on startup
setTimeout(checkWarrantyExpiry, 5000);

const upload = multer({ storage: multer.memoryStorage() });

// ==================== LAPTOPS ====================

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
    
    // 🆕 NEW: Check low stock on creation
    await checkLowStock(laptop);
    
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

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
    
    // 🆕 NEW: Check low stock after update
    await checkLowStock(laptop);
    
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/laptops/:id', async (req, res) => {
  try {
    await Laptop.findByIdAndDelete(req.params.id);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== CUSTOMERS ====================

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

// ==================== SALES ====================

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
      quantity: Number(quantity), unitPrice: laptop.price, total: laptop.price * Number(quantity), payment,
      paymentStatus: payment === 'cash' ? 'completed' : 'pending'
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
    
    // 🆕 NEW: Auto-create sale notification
    await createNotification(
      'sale',
      '🧾 New Sale Completed',
      `${customer.name} bought ${quantity}x ${laptop.brand} ${laptop.model} for ${sale.total.toLocaleString()} ETB (Invoice: ${invoiceNo})`,
      '🧾',
      sale._id
    );
    
    // 🆕 NEW: Auto-check low stock after sale
    await checkLowStock(laptop);
    
    res.json({ sale, invoice: invoiceNo, warranty: warranty.serial });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== WARRANTIES ====================

app.get('/api/warranties', async (req, res) => {
  try { res.json(await Warranty.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== PAYMENTS ====================

// 🆕 NEW: Initialize payment
app.post('/api/payments/initiate', async (req, res) => {
  try {
    const { saleId, amount, method, phone } = req.body;
    const sale = await Sale.findById(saleId);
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    
    const reference = 'PAY-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
    
    const payment = new Payment({
      saleId, amount, method, reference, phone,
      status: method === 'cash' ? 'completed' : 'pending'
    });
    await payment.save();
    
    if (method !== 'cash') {
      setTimeout(async () => {
        try {
          payment.status = 'completed';
          await payment.save();
          sale.paymentStatus = 'completed';
          sale.paymentRef = reference;
          await sale.save();
          await createNotification('payment', '💳 Payment Confirmed',
            `Payment of ${amount.toLocaleString()} ETB via ${method} confirmed for ${sale.invoiceNo}`, '✅', sale._id);
        } catch (e) { console.error(e); }
      }, 3000);
    } else {
      sale.paymentStatus = 'completed';
      sale.paymentRef = reference;
      await sale.save();
    }
    
    res.json({ payment, reference, message: method === 'cash' ? 'Payment completed' : 'Payment processing...' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 🆕 NEW: Check payment status
app.get('/api/payments/:reference', async (req, res) => {
  try {
    const payment = await Payment.findOne({ reference: req.params.reference });
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    res.json(payment);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 🆕 NEW: Get all payments
app.get('/api/payments', async (req, res) => {
  try { res.json(await Payment.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== NOTIFICATIONS ====================

app.get('/api/notifications', async (req, res) => {
  try {
    const notifications = await Notification.find().sort({ createdAt: -1 }).limit(50);
    res.json(notifications);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/notifications/unread-count', async (req, res) => {
  try {
    const count = await Notification.countDocuments({ read: false });
    res.json({ count });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/notifications/:id/read', async (req, res) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { read: true },
      { new: true }
    );
    res.json(notification);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/notifications/mark-all-read', async (req, res) => {
  try {
    await Notification.updateMany({ read: false }, { read: true });
    res.json({ message: 'All marked as read' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/notifications/read', async (req, res) => {
  try {
    await Notification.deleteMany({ read: true });
    res.json({ message: 'Read notifications deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== HOME ROUTE ====================

app.get('/', (req, res) => { res.redirect('/login.html'); });

// ==================== START SERVER ====================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => { console.log(`🚀 Server running on port ${PORT}`); });
