require('dotenv').config();
const fs = require('fs'), path = require('path'), { Client } = require('pg');
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query(fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8'));
  await c.end();
  console.log('Schema applied.');
})().catch(e => { console.error(e.message); process.exit(1); });
