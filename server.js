require('dotenv').config();
const express = require('express');
const session = require('express-session');
const methodOverride = require('method-override');
const path = require('path');
const helmet = require('helmet');
const expressLayouts = require('express-ejs-layouts');
const db = require('./db');
const { nanoid } = require('nanoid');

const app = express();

app.use(helmet());
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(methodOverride('_method'));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'change-me',
  resave: false,
  saveUninitialized: false
}));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layout');

function formatINR(n){ return new Intl.NumberFormat('en-IN').format(n); }
app.locals.formatINR = formatINR;

// helper to get settings (from DB row id=1)
function getSettings(){
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  if (!s) return { store_name: process.env.STORE_NAME || 'KBB-Agrostores', phone: process.env.STORE_PHONE || '', email: process.env.STORE_EMAIL || '', address: process.env.STORE_ADDRESS || '', upi: process.env.PAYMENT_UPI_ID || '' };
  return s;
}
app.use((req,res,next)=>{ res.locals.settings = getSettings(); next(); });

function getCart(req){
  if (!req.session.cart){ req.session.cart = []; }
  return req.session.cart;
}
function cartTotals(cart){
  let total = 0, items = 0;
  for (const it of cart){ total += it.qty * it.price; items += it.qty; }
  return { total, items };
}

// Public routes (home, product, cart...)
app.get('/', (req, res)=>{
  const q = req.query.q || '';
  const cat = req.query.cat || '';
  let products;
  if (q) {
    products = db.prepare(`SELECT * FROM products WHERE name LIKE ? OR category LIKE ?`).all('%'+q+'%', '%'+q+'%');
  } else if (cat) {
    products = db.prepare(`SELECT * FROM products WHERE category = ?`).all(cat);
  } else {
    products = db.prepare(`SELECT * FROM products`).all();
  }
  res.render('index', { products, q, cat, cart: getCart(req), totals: cartTotals(getCart(req)) });
}); 

app.get('/product/:id', (req, res)=>{
  const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(req.params.id);
  if (!p) return res.status(404).send('Product not found');
  res.render('product', { p, cart: getCart(req), totals: cartTotals(getCart(req)) });
});

app.post('/cart/add', (req, res)=>{
  const { id, qty } = req.body;
  const p = db.prepare(`SELECT * FROM products WHERE id = ?`).get(id);
  if (!p) return res.status(404).send('Product not found');
  const qn = Math.max(1, parseInt(qty||'1'));
  const cart = getCart(req);
  const existing = cart.find(i=>i.id==p.id);
  if (existing){ existing.qty += qn; } else {
    cart.push({ id: p.id, name: p.name, price: p.price, qty: qn });
  }
  res.redirect('/cart');
});

app.get('/cart', (req, res)=>{
  res.render('cart', { cart: getCart(req), totals: cartTotals(getCart(req)) });
});

app.post('/cart/update', (req, res)=>{
  const { id, qty } = req.body;
  const cart = getCart(req);
  const it = cart.find(i=>i.id==parseInt(id));
  if (it){
    it.qty = Math.max(1, parseInt(qty||'1'));
  }
  res.redirect('/cart');
});

app.post('/cart/remove', (req, res)=>{
  const { id } = req.body;
  const cart = getCart(req);
  req.session.cart = cart.filter(i=>i.id!=parseInt(id));
  res.redirect('/cart');
});

app.get('/checkout', (req, res)=>{
  const cart = getCart(req);
  if (cart.length===0) return res.redirect('/cart');
  res.render('checkout', { cart, totals: cartTotals(cart) });
});

app.post('/checkout', (req, res)=>{
  const cart = getCart(req);
  if (cart.length===0) return res.redirect('/');
  const { name, phone, address, payment_method } = req.body;
  const insertOrder = db.prepare(`INSERT INTO orders (token, name, phone, address, payment_method) VALUES (?, ?, ?, ?, ?)`);
  const insertItem = db.prepare(`INSERT INTO order_items (order_id, product_id, qty, price_each) VALUES (?, ?, ?, ?)`);
  const getLast = db.prepare('SELECT last_insert_rowid() as id').get;
  const tx = db.transaction(()=>{
    const token = nanoid(12);
    const info = insertOrder.run(token, name, phone, address, payment_method);
    const orderId = db.prepare('SELECT last_insert_rowid() as id').get().id;
    let total = 0;
    for (const it of cart){
      insertItem.run(orderId, it.id, it.qty, it.price);
      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(it.qty, it.id);
      total += it.qty * it.price;
    }
    db.prepare(`UPDATE orders SET updated_at = datetime('now','localtime') WHERE id = ?`).run(orderId);

    return { orderId, token };
  });
  const out = tx();
  const { orderId, token } = out;
  req.session.cart = [];
  res.render('thankyou', { orderId, token });
});

// Order view for customer + cancel route
app.get('/order/:token', (req, res)=>{
  const o = db.prepare('SELECT * FROM orders WHERE token = ?').get(req.params.token);
  if (!o) return res.status(404).send('Order not found');
  const items = db.prepare('SELECT oi.*, p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE order_id = ?').all(o.id);
  res.render('order_view', { order: o, items });
});

app.post('/order/:token/cancel', (req, res)=>{
  const o = db.prepare('SELECT * FROM orders WHERE token = ?').get(req.params.token);
  if (!o) return res.status(404).send('Order not found');
  if (o.status === 'Pending') {
    db.prepare(`UPDATE orders SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?`).run('Cancelled', o.id);

  }
  res.redirect('/order/'+req.params.token);
});

// Admin
function requireAdmin(req, res, next){
  if (req.session.admin) return next();
  res.redirect('/admin/login');
}

app.get('/admin/login', (req, res)=>{
  res.render('admin_login', { error: null });
});
app.post('/admin/login', (req, res)=>{
  const username = req.body.username;
  const password = req.body.password;
  if (username === (process.env.ADMIN_USERNAME||'admin') && password === (process.env.ADMIN_PASSWORD||'admin123')){
    req.session.admin = true;
    res.redirect('/admin');
  } else {
    res.render('admin_login', { error: 'Invalid credentials' });
  }
});
app.get('/admin/logout', (req, res)=>{
  req.session.admin = false;
  res.redirect('/');
});

app.get('/admin', requireAdmin, (req, res)=>{
  const totalOrders = db.prepare('SELECT count(*) as c FROM orders').get().c;
  const pending = db.prepare("SELECT count(*) as c FROM orders WHERE status='Pending'").get().c;
  const products = db.prepare('SELECT count(*) as c FROM products').get().c;
  res.render('admin_dashboard', { totalOrders, pending, products });
});

app.get('/admin/orders', requireAdmin, (req, res)=>{
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
  const itemsByOrder = {};
  for (const o of orders){
    itemsByOrder[o.id] = db.prepare('SELECT oi.*, p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE order_id=?').all(o.id);
  }
  res.render('admin_orders', { orders, itemsByOrder });
});

app.post('/admin/orders/:id/status', requireAdmin, (req, res)=>{
  const { status } = req.body;
  db.prepare('UPDATE orders SET status = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(status, req.params.id);
  res.redirect('/admin/orders');
});

app.get('/admin/products', requireAdmin, (req, res)=>{
  const products = db.prepare('SELECT * FROM products').all();
  res.render('admin_products', { products });
});

app.post('/admin/products', requireAdmin, (req, res)=>{
  const { name, category, description, price, stock, image } = req.body;
  db.prepare('INSERT INTO products (name, category, description, price, stock, image) VALUES (?,?,?,?,?,?)').run(name, category, description, parseInt(price), parseInt(stock), image);
  res.redirect('/admin/products');
});

app.post('/admin/products/:id', requireAdmin, (req, res)=>{
  const { name, category, description, price, stock, image } = req.body;
  db.prepare('UPDATE products SET name=?, category=?, description=?, price=?, stock=?, image=? WHERE id=?')
    .run(name, category, description, parseInt(price), parseInt(stock), image, req.params.id);
  res.redirect('/admin/products');
});

app.post('/admin/products/:id/delete', requireAdmin, (req, res)=>{
  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  res.redirect('/admin/products');
});

// Admin settings GET/POST
app.get('/admin/settings', requireAdmin, (req, res)=>{
  const s = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  res.render('admin_settings', { settings: s || {} });
});
app.post('/admin/settings', requireAdmin, (req, res)=>{
  const { store_name, phone, email, address, upi } = req.body;
  const count = db.prepare('SELECT count(*) as c FROM settings').get().c;
  if (count === 0) {
    db.prepare('INSERT INTO settings (id, store_name, phone, email, address, upi) VALUES (1,?,?,?,?,?)').run(store_name, phone, email, address, upi);
  } else {
    db.prepare('UPDATE settings SET store_name=?, phone=?, email=?, address=?, upi=? WHERE id = 1').run(store_name, phone, email, address, upi);
  }
  res.redirect('/admin/settings');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=>{
  console.log(`Store running on http://localhost:${PORT}`);
});
