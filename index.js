const express = require('express');
const mongoose = require('mongoose');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const cors = require('cors');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { Resend } = require('resend');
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

// 🔐 JWT Secret
const JWT_SECRET = process.env.JWT_SECRET || 'laptop-shop-secret-key-2026';
const JWT_EXPIRES = '7d';

// 📧 NEW: Resend client (initialized later with API key from DB)
let resend = null;

// ==================== SCHEMAS ====================

const laptopSchema = new mongoose.Schema({
  brand: String, model: String, price: Number,
  costPrice: { type: Number, default: 0 },
  quantity: Number, image: String, warranty: String,
  createdAt: { type: Date, default: Date.now }
});
const Laptop = mongoose.model('Laptop', laptopSchema);

const customerSchema = new mongoose.Schema({
  name: String, phone: String, email: String,
  createdAt: { type: Date, default: Date.now }
});
const Customer = mongoose.model('Customer', customerSchema);

const saleSchema = new mongoose.Schema({
  invoiceNo: String, customerId: mongoose.Schema.Types.ObjectId,
  customerName: String, laptopId: mongoose.Schema.Types.ObjectId,
  laptopBrand: String, laptopModel: String, quantity: Number,
  unitPrice: Number, total: Number, payment: String,
  paymentStatus: { type: String, default: 'pending' },
  paymentRef: String, date: { type: Date, default: Date.now }
});
const Sale = mongoose.model('Sale', saleSchema);

const warrantySchema = new mongoose.Schema({
  customerId: mongoose.Schema.Types.ObjectId, customerName: String,
  laptopId: mongoose.Schema.Types.ObjectId, laptopModel: String,
  serial: String, years: Number, startsAt: Date, expiresAt: Date,
  createdAt: { type: Date, default: Date.now }
});
const Warranty = mongoose.model('Warranty', warrantySchema);

const paymentSchema = new mongoose.Schema({
  saleId: mongoose.Schema.Types.ObjectId, amount: Number,
  method: { type: String, enum: ['cash', 'telebirr', 'chapa', 'bank'] },
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  reference: String, phone: String,
  createdAt: { type: Date, default: Date.now }
});
const Payment = mongoose.model('Payment', paymentSchema);

const notificationSchema = new mongoose.Schema({
  type: { type: String, enum: ['sale', 'low_stock', 'warranty_expiry', 'info', 'payment', 'expense'], required: true },
  title: String, message: String, icon: { type: String, default: '🔔' },
  read: { type: Boolean, default: false },
  relatedId: mongoose.Schema.Types.ObjectId,
  createdAt: { type: Date, default: Date.now }
});
const Notification = mongoose.model('Notification', notificationSchema);

// 🔐 User Schema
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  fullName: String,
  role: { type: String, enum: ['admin', 'manager', 'cashier'], default: 'cashier' },
  active: { type: Boolean, default: true },
  lastLogin: Date,
  createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

// 🔐 Activity Log Schema
const activityLogSchema = new mongoose.Schema({
  userId: mongoose.Schema.Types.ObjectId,
  username: String,
  action: String,
  details: String,
  ip: String,
  createdAt: { type: Date, default: Date.now }
});
const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);

// 📧 NEW: Email Settings Schema (Resend-based)
const emailSettingsSchema = new mongoose.Schema({
  resendApiKey: String,
  fromEmail: { type: String, default: 'onboarding@resend.dev' },
  fromName: { type: String, default: 'Laptop Shop POS' },
  enabled: { type: Boolean, default: false },
  sendInvoice: { type: Boolean, default: true },
  sendWarrantyAlert: { type: Boolean, default: true },
  sendDailyReport: { type: Boolean, default: true },
  sendWelcomeEmail: { type: Boolean, default: true },
  adminEmail: String,
  updatedAt: { type: Date, default: Date.now }
});
const EmailSettings = mongoose.model('EmailSettings', emailSettingsSchema);

// 📧 NEW: Email Log Schema
const emailLogSchema = new mongoose.Schema({
  to: String,
  subject: String,
  type: { type: String, enum: ['invoice', 'warranty_alert', 'daily_report', 'welcome', 'test'] },
  status: { type: String, enum: ['sent', 'failed', 'pending'], default: 'pending' },
  error: String,
  sentAt: { type: Date, default: Date.now }
});
const EmailLog = mongoose.model('EmailLog', emailLogSchema);

// 💰 NEW: Expense Schema
const expenseSchema = new mongoose.Schema({
  date: { type: Date, default: Date.now },
  category: { 
    type: String, 
    enum: ['rent', 'utilities', 'salaries', 'transport', 'supplies', 'maintenance', 'marketing', 'other'],
    required: true 
  },
  amount: { type: Number, required: true },
  description: String,
  receipt: String,
  createdBy: mongoose.Schema.Types.ObjectId,
  createdAt: { type: Date, default: Date.now }
});
const Expense = mongoose.model('Expense', expenseSchema);

// ==================== HELPERS ====================

async function createNotification(type, title, message, icon, relatedId = null) {
  try {
    await new Notification({ type, title, message, icon, relatedId }).save();
    console.log(`🔔 Notification created: ${title}`);
  } catch (err) { console.error('❌ Notification error:', err.message); }
}

async function checkLowStock(laptop) {
  if (laptop.quantity < 5 && laptop.quantity >= 0) {
    await createNotification('low_stock', '⚠️ Low Stock Alert',
      `${laptop.brand} ${laptop.model} - Only ${laptop.quantity} left! Reorder suggested.`, '⚠️', laptop._id);
  }
}

async function checkWarrantyExpiry() {
  try {
    const now = new Date();
    const thirtyDaysFromNow = new Date();
    thirtyDaysFromNow.setDate(now.getDate() + 30);
    const expiring = await Warranty.find({
      expiresAt: { $lte: thirtyDaysFromNow, $gte: now },
      _id: { $nin: await Notification.find({ type: 'warranty_expiry' }).distinct('relatedId') }
    });
    for (const w of expiring) {
      await createNotification('warranty_expiry', '⏰ Warranty Expiring Soon',
        `${w.customerName} - ${w.laptopModel} warranty expires on ${new Date(w.expiresAt).toLocaleDateString()}`, '⏰', w._id);
      
      await sendWarrantyExpiryEmail(w);
    }
  } catch (err) { console.error('❌ Warranty check error:', err.message); }
}

setInterval(checkWarrantyExpiry, 3600000);
setTimeout(checkWarrantyExpiry, 5000);

// 🔐 Log Activity Helper
async function logActivity(userId, username, action, details = '', ip = '') {
  try {
    await new ActivityLog({ userId, username, action, details, ip }).save();
  } catch (err) { console.error('❌ Activity log error:', err.message); }
}

// 🔐 Auth Middleware
function authenticate(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1] || req.cookies?.token;
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// 🔐 Role Middleware
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
    }
    next();
  };
}

// 📧 NEW: Initialize Resend client
function initResend(apiKey) {
  if (apiKey && apiKey.startsWith('re_')) {
    resend = new Resend(apiKey);
    console.log('📧 Resend client initialized');
    return true;
  }
  resend = null;
  return false;
}

// 🔐 Auto-create initial admin
async function createInitialAdmin() {
  try {
    const adminExists = await User.findOne({ role: 'admin' });
    if (!adminExists) {
      const hashedPassword = await bcrypt.hash('admin123', 10);
      await new User({
        username: 'admin',
        password: hashedPassword,
        fullName: 'System Administrator',
        role: 'admin'
      }).save();
      console.log('🔐 Initial admin user created (username: admin, password: admin123)');
    }
    
    const emailSettingsExist = await EmailSettings.findOne();
    if (!emailSettingsExist) {
      await new EmailSettings({}).save();
      console.log('📧 Default email settings created');
    } else if (emailSettingsExist.resendApiKey) {
      initResend(emailSettingsExist.resendApiKey);
    }
  } catch (err) { console.error('❌ Admin creation error:', err.message); }
}
createInitialAdmin();

const upload = multer({ storage: multer.memoryStorage() });

// ==================== 📧 EMAIL FUNCTIONS (Resend) ====================

async function logEmail(to, subject, type, status, error = '') {
  try {
    await new EmailLog({ to, subject, type, status, error }).save();
  } catch (err) { console.error('❌ Email log error:', err.message); }
}

async function sendInvoiceEmail(sale, customer) {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings || !settings.enabled || !settings.sendInvoice || !resend) return;
    if (!customer.email) return;
    
    const { data, error } = await resend.emails.send({
      from: `${settings.fromName} <${settings.fromEmail}>`,
      to: [customer.email],
      subject: `🧾 Invoice ${sale.invoiceNo} - Laptop Shop POS`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea, #764ba2); color: white; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
            <h1>💻 Laptop Shop POS</h1>
            <h2>Invoice: ${sale.invoiceNo}</h2>
          </div>
          <div style="padding: 20px; background: #f9f9f9;">
            <p>Dear <strong>${customer.name}</strong>,</p>
            <p>Thank you for your purchase! Here are your invoice details:</p>
            <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
              <tr style="background: #667eea; color: white;">
                <th style="padding: 10px; text-align: left;">Item</th>
                <th style="padding: 10px;">Qty</th>
                <th style="padding: 10px;">Price</th>
                <th style="padding: 10px;">Total</th>
              </tr>
              <tr>
                <td style="padding: 10px; border-bottom: 1px solid #ddd;">${sale.laptopBrand} ${sale.laptopModel}</td>
                <td style="padding: 10px; border-bottom: 1px solid #ddd; text-align: center;">${sale.quantity}</td>
                <td style="padding: 10px; border-bottom: 1px solid #ddd;">${sale.unitPrice.toLocaleString()} ETB</td>
                <td style="padding: 10px; border-bottom: 1px solid #ddd;">${sale.total.toLocaleString()} ETB</td>
              </tr>
            </table>
            <div style="background: white; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p><strong>Payment Method:</strong> ${sale.payment}</p>
              <p><strong>Payment Status:</strong> ${sale.paymentStatus}</p>
              <p><strong>Date:</strong> ${new Date(sale.date).toLocaleDateString()}</p>
            </div>
            <div style="background: #27ae60; color: white; padding: 15px; border-radius: 8px; text-align: center; font-size: 1.2em;">
              <strong>Total: ${sale.total.toLocaleString()} ETB</strong>
            </div>
            <p style="margin-top: 20px; color: #666;">Your warranty has been automatically activated. 🛡️</p>
            <p style="color: #999; font-size: 0.9em;">Thank you for shopping with Laptop Shop POS!</p>
          </div>
        </div>
      `
    });
    
    if (error) {
      await logEmail(customer.email, `Invoice ${sale.invoiceNo}`, 'invoice', 'failed', error.message);
      console.error('❌ Invoice email error:', error);
    } else {
      await logEmail(customer.email, `Invoice ${sale.invoiceNo}`, 'invoice', 'sent');
      console.log(`📧 Invoice email sent to ${customer.email}: ${data.id}`);
    }
  } catch (err) {
    await logEmail(customer?.email || '', 'Invoice', 'invoice', 'failed', err.message);
    console.error('❌ Invoice email error:', err.message);
  }
}

async function sendWarrantyExpiryEmail(warranty) {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings || !settings.enabled || !settings.sendWarrantyAlert || !settings.adminEmail || !resend) return;
    
    const { data, error } = await resend.emails.send({
      from: `${settings.fromName} <${settings.fromEmail}>`,
      to: [settings.adminEmail],
      subject: `⏰ Warranty Expiring Soon - ${warranty.laptopModel}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: #f39c12; color: white; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
            <h1>⏰ Warranty Expiry Alert</h1>
          </div>
          <div style="padding: 20px; background: #f9f9f9;">
            <p>The following warranty is expiring soon:</p>
            <div style="background: white; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p><strong>Customer:</strong> ${warranty.customerName}</p>
              <p><strong>Laptop:</strong> ${warranty.laptopModel}</p>
              <p><strong>Serial:</strong> ${warranty.serial}</p>
              <p><strong>Expires:</strong> ${new Date(warranty.expiresAt).toLocaleDateString()}</p>
            </div>
            <p style="color: #666;">Please contact the customer for warranty renewal.</p>
          </div>
        </div>
      `
    });
    
    if (error) {
      await logEmail(settings.adminEmail, `Warranty ${warranty.laptopModel}`, 'warranty_alert', 'failed', error.message);
    } else {
      await logEmail(settings.adminEmail, `Warranty ${warranty.laptopModel}`, 'warranty_alert', 'sent');
      console.log(`📧 Warranty alert sent to admin: ${data.id}`);
    }
  } catch (err) { console.error('❌ Warranty email error:', err.message); }
}

async function sendDailyReport() {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings || !settings.enabled || !settings.sendDailyReport || !settings.adminEmail || !resend) return;
    
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const today = new Date();
    
    const dailySales = await Sale.find({ date: { $gte: yesterday, $lt: today } });
    if (dailySales.length === 0) return;
    
    const totalRevenue = dailySales.reduce((s, x) => s + x.total, 0);
    const totalExpenses = await Expense.find({ date: { $gte: yesterday, $lt: today } }).then(exps => exps.reduce((s, x) => s + x.amount, 0));
    
    const { data, error } = await resend.emails.send({
      from: `${settings.fromName} <${settings.fromEmail}>`,
      to: [settings.adminEmail],
      subject: `📊 Daily Report - ${yesterday.toLocaleDateString()}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #667eea, #764ba2); color: white; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
            <h1>📊 Daily Report</h1>
            <p>${yesterday.toLocaleDateString()}</p>
          </div>
          <div style="padding: 20px; background: #f9f9f9;">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px; margin: 20px 0;">
              <div style="background: #667eea; color: white; padding: 15px; border-radius: 8px; text-align: center;">
                <div style="font-size: 0.9em;">Sales</div>
                <div style="font-size: 1.5em; font-weight: bold;">${totalRevenue.toLocaleString()} ETB</div>
              </div>
              <div style="background: #e74c3c; color: white; padding: 15px; border-radius: 8px; text-align: center;">
                <div style="font-size: 0.9em;">Expenses</div>
                <div style="font-size: 1.5em; font-weight: bold;">${totalExpenses.toLocaleString()} ETB</div>
              </div>
              <div style="background: #27ae60; color: white; padding: 15px; border-radius: 8px; text-align: center; grid-column: span 2;">
                <div style="font-size: 0.9em;">Net Profit</div>
                <div style="font-size: 1.5em; font-weight: bold;">${(totalRevenue - totalExpenses).toLocaleString()} ETB</div>
              </div>
            </div>
          </div>
        </div>
      `
    });
    
    if (error) {
      await logEmail(settings.adminEmail, 'Daily Report', 'daily_report', 'failed', error.message);
    } else {
      await logEmail(settings.adminEmail, 'Daily Report', 'daily_report', 'sent');
      console.log(`📧 Daily report sent to admin: ${data.id}`);
    }
  } catch (err) { console.error('❌ Daily report email error:', err.message); }
}

async function sendWelcomeEmail(customer) {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings || !settings.enabled || !settings.sendWelcomeEmail || !customer.email || !resend) return;
    
    const { data, error } = await resend.emails.send({
      from: `${settings.fromName} <${settings.fromEmail}>`,
      to: [customer.email],
      subject: `🎉 Welcome to Laptop Shop POS!`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: linear-gradient(135deg, #27ae60, #2ecc71); color: white; padding: 20px; border-radius: 10px 10px 0 0; text-align: center;">
            <h1>🎉 Welcome!</h1>
          </div>
          <div style="padding: 20px; background: #f9f9f9;">
            <p>Dear <strong>${customer.name}</strong>,</p>
            <p>Welcome to Laptop Shop POS! We're excited to have you as our customer.</p>
            <div style="background: white; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p>✅ Quality laptops with warranty</p>
              <p>✅ Excellent customer service</p>
              <p>✅ Competitive prices</p>
              <p>✅ After-sales support</p>
            </div>
            <p>Thank you for choosing us!</p>
            <p style="color: #666;">Best regards,<br>Laptop Shop POS Team</p>
          </div>
        </div>
      `
    });
    
    if (error) {
      await logEmail(customer.email, 'Welcome', 'welcome', 'failed', error.message);
    } else {
      await logEmail(customer.email, 'Welcome', 'welcome', 'sent');
      console.log(`📧 Welcome email sent to ${customer.email}: ${data.id}`);
    }
  } catch (err) { console.error('❌ Welcome email error:', err.message); }
}

async function sendTestEmail(to) {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings || !settings.enabled) return { success: false, error: 'Email not enabled' };
    if (!resend) return { success: false, error: 'Resend not configured' };
    
    const { data, error } = await resend.emails.send({
      from: `${settings.fromName} <${settings.fromEmail}>`,
      to: [to],
      subject: '🧪 Test Email - Laptop Shop POS',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background: #17a2b8; color: white; padding: 20px; border-radius: 10px; text-align: center;">
            <h1>🧪 Test Email</h1>
          </div>
          <div style="padding: 20px; background: #f9f9f9;">
            <p>This is a test email from Laptop Shop POS.</p>
            <p>If you received this, your email configuration is working correctly! ✅</p>
            <p style="color: #666;">Sent at: ${new Date().toLocaleString()}</p>
          </div>
        </div>
      `
    });
    
    if (error) {
      await logEmail(to, 'Test Email', 'test', 'failed', error.message);
      return { success: false, error: error.message };
    } else {
      await logEmail(to, 'Test Email', 'test', 'sent');
      return { success: true, id: data.id };
    }
  } catch (err) {
    await logEmail(to, 'Test Email', 'test', 'failed', err.message);
    return { success: false, error: err.message };
  }
}

function scheduleDailyReport() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  const msUntil8AM = tomorrow - now;
  
  setTimeout(() => {
    sendDailyReport();
    setInterval(sendDailyReport, 24 * 60 * 60 * 1000);
  }, msUntil8AM);
}
scheduleDailyReport();

// ==================== AUTH ENDPOINTS ====================

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    
    const user = await User.findOne({ username, active: true });
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    
    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) return res.status(401).json({ error: 'Invalid credentials' });
    
    user.lastLogin = new Date();
    await user.save();
    
    const token = jwt.sign(
      { id: user._id, username: user.username, role: user.role, fullName: user.fullName },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES }
    );
    
    await logActivity(user._id, user.username, 'LOGIN', 'User logged in', req.ip);
    
    res.json({
      token,
      user: { id: user._id, username: user.username, fullName: user.fullName, role: user.role }
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/logout', authenticate, async (req, res) => {
  try {
    await logActivity(req.user.id, req.user.username, 'LOGOUT', 'User logged out', req.ip);
    res.json({ message: 'Logged out successfully' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/auth/me', authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Both passwords required' });
    if (newPassword.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    
    const user = await User.findById(req.user.id);
    const valid = await bcrypt.compare(currentPassword, user.password);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });
    
    user.password = await bcrypt.hash(newPassword, 10);
    await user.save();
    
    await logActivity(user._id, user.username, 'PASSWORD_CHANGE', 'Password changed', req.ip);
    
    res.json({ message: 'Password changed successfully' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== USER MANAGEMENT ====================

app.get('/api/users', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 });
    res.json(users);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/users', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { username, password, fullName, role } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    
    const exists = await User.findOne({ username });
    if (exists) return res.status(400).json({ error: 'Username already exists' });
    
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({ username, password: hashedPassword, fullName, role: role || 'cashier' });
    await user.save();
    
    await logActivity(req.user.id, req.user.username, 'USER_CREATED', `Created user: ${username}`, req.ip);
    
    res.json({ id: user._id, username: user.username, fullName: user.fullName, role: user.role });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { fullName, role, active, password } = req.body;
    const updateData = { fullName, role, active };
    if (password) updateData.password = await bcrypt.hash(password, 10);
    
    const user = await User.findByIdAndUpdate(req.params.id, updateData, { new: true }).select('-password');
    await logActivity(req.user.id, req.user.username, 'USER_UPDATED', `Updated user: ${user.username}`, req.ip);
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (user.role === 'admin') return res.status(400).json({ error: 'Cannot delete admin user' });
    await User.findByIdAndDelete(req.params.id);
    await logActivity(req.user.id, req.user.username, 'USER_DELETED', `Deleted user: ${user.username}`, req.ip);
    res.json({ message: 'User deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== ACTIVITY LOGS ====================

app.get('/api/activity-logs', authenticate, async (req, res) => {
  try {
    const logs = await ActivityLog.find().sort({ createdAt: -1 }).limit(100);
    res.json(logs);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== 📧 EMAIL SETTINGS ENDPOINTS (Resend) ====================

app.get('/api/email-settings', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const settings = await EmailSettings.findOne();
    if (!settings) {
      const newSettings = new EmailSettings({});
      await newSettings.save();
      return res.json(newSettings);
    }
    const safeSettings = settings.toObject();
    if (safeSettings.resendApiKey && safeSettings.resendApiKey.length > 10) {
      safeSettings.resendApiKey = safeSettings.resendApiKey.substring(0, 6) + '...' + safeSettings.resendApiKey.substring(safeSettings.resendApiKey.length - 4);
    }
    res.json(safeSettings);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/email-settings', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { resendApiKey, fromEmail, fromName, enabled, sendInvoice, sendWarrantyAlert, sendDailyReport, sendWelcomeEmail, adminEmail } = req.body;
    
    const settings = await EmailSettings.findOne();
    if (settings) {
      if (resendApiKey && resendApiKey.startsWith('re_') && resendApiKey.length > 20) {
        settings.resendApiKey = resendApiKey;
        initResend(resendApiKey);
      }
      settings.fromEmail = fromEmail || settings.fromEmail;
      settings.fromName = fromName || settings.fromName;
      settings.enabled = enabled !== undefined ? enabled : settings.enabled;
      settings.sendInvoice = sendInvoice !== undefined ? sendInvoice : settings.sendInvoice;
      settings.sendWarrantyAlert = sendWarrantyAlert !== undefined ? sendWarrantyAlert : settings.sendWarrantyAlert;
      settings.sendDailyReport = sendDailyReport !== undefined ? sendDailyReport : settings.sendDailyReport;
      settings.sendWelcomeEmail = sendWelcomeEmail !== undefined ? sendWelcomeEmail : settings.sendWelcomeEmail;
      settings.adminEmail = adminEmail || settings.adminEmail;
      settings.updatedAt = new Date();
      await settings.save();
    }
    
    await logActivity(req.user.id, req.user.username, 'EMAIL_SETTINGS_UPDATED', 'Email settings updated', req.ip);
    res.json(settings);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/email/test', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const { to } = req.body;
    if (!to) return res.status(400).json({ error: 'Email address required' });
    
    const result = await sendTestEmail(to);
    if (result.success) {
      res.json({ message: 'Test email sent successfully!', id: result.id });
    } else {
      res.status(500).json({ error: result.error });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/email-logs', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const logs = await EmailLog.find().sort({ sentAt: -1 }).limit(50);
    res.json(logs);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== LAPTOPS ====================

app.get('/api/laptops', async (req, res) => {
  try { res.json(await Laptop.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/laptops', authenticate, requireRole('admin', 'manager'), upload.single('image'), async (req, res) => {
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
      brand: req.body.brand, model: req.body.model,
      price: Number(req.body.price), costPrice: Number(req.body.costPrice) || 0,
      quantity: Number(req.body.quantity), image: imageUrl, warranty: req.body.warranty
    });
    await laptop.save();
    await checkLowStock(laptop);
    await logActivity(req.user.id, req.user.username, 'LAPTOP_CREATED', `${laptop.brand} ${laptop.model}`, req.ip);
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/laptops/:id', authenticate, requireRole('admin', 'manager'), upload.single('image'), async (req, res) => {
  try {
    const updateData = {
      brand: req.body.brand, model: req.body.model,
      price: Number(req.body.price), costPrice: Number(req.body.costPrice) || 0,
      quantity: Number(req.body.quantity), warranty: req.body.warranty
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
    await checkLowStock(laptop);
    await logActivity(req.user.id, req.user.username, 'LAPTOP_UPDATED', `${laptop.brand} ${laptop.model}`, req.ip);
    res.json(laptop);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/laptops/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    const laptop = await Laptop.findById(req.params.id);
    await Laptop.findByIdAndDelete(req.params.id);
    await logActivity(req.user.id, req.user.username, 'LAPTOP_DELETED', `${laptop?.brand} ${laptop?.model}`, req.ip);
    res.json({ message: 'Deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== CUSTOMERS ====================

app.get('/api/customers', authenticate, async (req, res) => {
  try { res.json(await Customer.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/customers', async (req, res) => {
  try {
    const customer = new Customer(req.body);
    await customer.save();
    await sendWelcomeEmail(customer);
    res.json(customer);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== SALES ====================

app.get('/api/sales', authenticate, async (req, res) => {
  try { res.json(await Sale.find().sort({ date: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/sales', authenticate, async (req, res) => {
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
    
    await createNotification('sale', '🧾 New Sale Completed',
      `${customer.name} bought ${quantity}x ${laptop.brand} ${laptop.model} for ${sale.total.toLocaleString()} ETB (Invoice: ${invoiceNo})`, '🧾', sale._id);
    
    await checkLowStock(laptop);
    await logActivity(req.user.id, req.user.username, 'SALE_COMPLETED', `Invoice: ${invoiceNo}, Total: ${sale.total} ETB`, req.ip);
    
    await sendInvoiceEmail(sale, customer);
    
    res.json({ sale, invoice: invoiceNo, warranty: warranty.serial });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== WARRANTIES ====================

app.get('/api/warranties', authenticate, async (req, res) => {
  try { res.json(await Warranty.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== PAYMENTS ====================

app.post('/api/payments/initiate', authenticate, async (req, res) => {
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
    
    await logActivity(req.user.id, req.user.username, 'PAYMENT_INITIATED', `${method}: ${amount} ETB`, req.ip);
    res.json({ payment, reference, message: method === 'cash' ? 'Payment completed' : 'Payment processing...' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/payments/:reference', authenticate, async (req, res) => {
  try {
    const payment = await Payment.findOne({ reference: req.params.reference });
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    res.json(payment);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/payments', authenticate, async (req, res) => {
  try { res.json(await Payment.find().sort({ createdAt: -1 })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== NOTIFICATIONS ====================

app.get('/api/notifications', authenticate, async (req, res) => {
  try { res.json(await Notification.find().sort({ createdAt: -1 }).limit(50)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/notifications/unread-count', authenticate, async (req, res) => {
  try { res.json({ count: await Notification.countDocuments({ read: false }) }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/notifications/:id/read', authenticate, async (req, res) => {
  try { res.json(await Notification.findByIdAndUpdate(req.params.id, { read: true }, { new: true })); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/notifications/mark-all-read', authenticate, async (req, res) => {
  try { await Notification.updateMany({ read: false }, { read: true }); res.json({ message: 'All marked as read' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/notifications/read', authenticate, async (req, res) => {
  try { await Notification.deleteMany({ read: true }); res.json({ message: 'Deleted' }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== 💰 EXPENSE TRACKING ENDPOINTS ====================

// 💰 Get all expenses (with optional filters)
app.get('/api/expenses', authenticate, async (req, res) => {
  try {
    const { category, startDate, endDate, month } = req.query;
    const filter = {};
    
    if (category) filter.category = category;
    if (startDate && endDate) {
      filter.date = { $gte: new Date(startDate), $lte: new Date(endDate) };
    } else if (month) {
      const [year, m] = month.split('-');
      const start = new Date(year, m - 1, 1);
      const end = new Date(year, m, 0, 23, 59, 59);
      filter.date = { $gte: start, $lte: end };
    }
    
    const expenses = await Expense.find(filter).sort({ date: -1 });
    res.json(expenses);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 💰 Add expense
app.post('/api/expenses', authenticate, requireRole('admin', 'manager'), upload.single('receipt'), async (req, res) => {
  try {
    const { category, amount, description, date } = req.body;
    
    if (!category || !amount) return res.status(400).json({ error: 'Category and amount required' });
    
    let receiptUrl = '';
    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'laptop-shop/receipts' },
          (error, result) => error ? reject(error) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      receiptUrl = result.secure_url;
    }
    
    const expense = new Expense({
      date: date ? new Date(date) : new Date(),
      category,
      amount: Number(amount),
      description,
      receipt: receiptUrl,
      createdBy: req.user.id
    });
    await expense.save();
    
    await logActivity(req.user.id, req.user.username, 'EXPENSE_ADDED', `${category}: ${amount} ETB - ${description}`, req.ip);
    
    // 🔔 Auto alert for high expenses (> 50,000 ETB)
    if (Number(amount) > 50000) {
      await createNotification('expense', '💰 High Expense Alert',
        `Large expense recorded: ${category} - ${Number(amount).toLocaleString()} ETB`, '💰', expense._id);
    }
    
    res.json(expense);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 💰 Edit expense
app.put('/api/expenses/:id', authenticate, requireRole('admin', 'manager'), upload.single('receipt'), async (req, res) => {
  try {
    const { category, amount, description, date } = req.body;
    const updateData = { category, amount: Number(amount), description };
    if (date) updateData.date = new Date(date);
    
    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          { folder: 'laptop-shop/receipts' },
          (error, result) => error ? reject(error) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      updateData.receipt = result.secure_url;
    }
    
    const expense = await Expense.findByIdAndUpdate(req.params.id, updateData, { new: true });
    await logActivity(req.user.id, req.user.username, 'EXPENSE_UPDATED', `${category}: ${amount} ETB`, req.ip);
    res.json(expense);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 💰 Delete expense
app.delete('/api/expenses/:id', authenticate, requireRole('admin'), async (req, res) => {
  try {
    await Expense.findByIdAndDelete(req.params.id);
    await logActivity(req.user.id, req.user.username, 'EXPENSE_DELETED', 'Expense removed', req.ip);
    res.json({ message: 'Expense deleted' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 💰 Expense Summary (Monthly)
app.get('/api/expenses/summary', authenticate, async (req, res) => {
  try {
    const { month } = req.query;
    const now = new Date();
    let start, end;
    
    if (month) {
      const [year, m] = month.split('-');
      start = new Date(year, m - 1, 1);
      end = new Date(year, m, 0, 23, 59, 59);
    } else {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    }
    
    // Get expenses for the period
    const expenses = await Expense.find({ date: { $gte: start, $lte: end } });
    const totalExpenses = expenses.reduce((s, x) => s + x.amount, 0);
    
    // Get sales for the period
    const sales = await Sale.find({ date: { $gte: start, $lte: end } });
    const totalRevenue = sales.reduce((s, x) => s + x.total, 0);
    const totalCost = sales.reduce((s, x) => {
      const lp = laptops?.find(l => l._id?.toString() === x.laptopId?.toString());
      return s + (lp?.costPrice || 0) * x.quantity;
    }, 0);
    
    // Group expenses by category
    const byCategory = {};
    expenses.forEach(e => {
      byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
    });
    
    const netProfit = totalRevenue - totalCost - totalExpenses;
    const profitMargin = totalRevenue > 0 ? ((netProfit / totalRevenue) * 100).toFixed(1) : 0;
    
    res.json({
      period: { start, end },
      totalRevenue,
      totalCost,
      totalExpenses,
      netProfit,
      profitMargin: Number(profitMargin),
      byCategory,
      expenseCount: expenses.length,
      saleCount: sales.length
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 💰 Full Expense Report
app.get('/api/expenses/report', authenticate, async (req, res) => {
  try {
    const { period } = req.query; // daily, weekly, monthly, yearly, all
    const now = new Date();
    let start;
    
    switch (period) {
      case 'daily': start = new Date(now.setDate(now.getDate() - 1)); break;
      case 'weekly': start = new Date(now.setDate(now.getDate() - 7)); break;
      case 'monthly': start = new Date(now.setDate(now.getDate() - 30)); break;
      case 'yearly': start = new Date(now.setFullYear(now.getFullYear() - 1)); break;
      default: start = new Date(0); // all time
    }
    
    const expenses = await Expense.find({ date: { $gte: start } }).sort({ date: -1 });
    const totalExpenses = expenses.reduce((s, x) => s + x.amount, 0);
    
    // Group by category
    const byCategory = {};
    expenses.forEach(e => {
      if (!byCategory[e.category]) byCategory[e.category] = { count: 0, total: 0 };
      byCategory[e.category].count++;
      byCategory[e.category].total += e.amount;
    });
    
    // Group by month for chart
    const byMonth = {};
    expenses.forEach(e => {
      const monthKey = new Date(e.date).toLocaleString('default', { month: 'short', year: 'numeric' });
      byMonth[monthKey] = (byMonth[monthKey] || 0) + e.amount;
    });
    
    res.json({
      period,
      totalExpenses,
      expenseCount: expenses.length,
      byCategory,
      byMonth,
      expenses
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ==================== HOME ROUTE ====================

app.get('/', (req, res) => { res.redirect('/login.html'); });

// ==================== START SERVER ====================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => { console.log(`🚀 Server running on port ${PORT}`); });
