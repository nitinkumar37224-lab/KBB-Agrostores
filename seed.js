require('dotenv').config();
const db = require('./db');
const { nanoid } = require('nanoid');

// seed settings (id = 1)
const s = db.prepare('SELECT count(*) as c FROM settings').get().c;
if (s === 0) {
  db.prepare('INSERT INTO settings (id, store_name, phone, email, address, upi) VALUES (1,?,?,?,?,?)')
    .run(process.env.STORE_NAME||'KBB-Agrostores', process.env.STORE_PHONE||'+91-98XXXXXX00', process.env.STORE_EMAIL||'orders@example.com', process.env.STORE_ADDRESS||'Your Address Here', process.env.PAYMENT_UPI_ID||'store@upi');
  console.log('Default settings inserted.');
} else {
  console.log('Settings already set; skipping.');
}

// seed products
const count = db.prepare('SELECT count(*) as c FROM products').get().c;
if (count === 0) {
  const products = [
    {name: 'Hybrid Maize Seed 2kg', category: 'Seed', description: 'High-yield hybrid maize seed.', price: 950, stock: 50, image: '/images/maize.jpg'},
    {name: 'Paddy Seed 5kg', category: 'Seed', description: 'Certified paddy seed for Kharif.', price: 1200, stock: 30, image: '/images/paddy.jpg'},
    {name: 'Wheat Seed 10kg', category: 'Seed', description: 'High-germination wheat seed.', price: 1500, stock: 40, image: '/images/wheat.jpg'},
    {name: 'Insecticide 1L', category: 'Agro Chemical', description: 'Broad-spectrum insecticide.', price: 780, stock: 25, image: '/images/insecticide.jpg'},
    {name: 'Fungicide 500ml', category: 'Agro Chemical', description: 'Effective against common crop fungi.', price: 560, stock: 25, image: '/images/fungicide.jpg'}
  ];
  const insert = db.prepare('INSERT INTO products (name, category, description, price, stock, image) VALUES (@name,@category,@description,@price,@stock,@image)');
  const tx = db.transaction((rows)=>{ for (const r of rows) insert.run(r); });
  tx(products);
  console.log('Seeded default products.');
} else {
  console.log('Products already exist; skipping seeding. Current count:', count);
}
