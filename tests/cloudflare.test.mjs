import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../cloudflare/worker.js';

function setup() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec(readFileSync(new URL('../cloudflare/migrations/0001_store.sql', import.meta.url), 'utf8'));
  const prepare = query => ({bind(...args) {
    const stmt = sql.prepare(query);
    return {
      async first() { return stmt.get(...args) || null; },
      async all() { return {results: stmt.all(...args)}; },
      async run() {
        try { const r = stmt.run(...args); return {meta: {changes: Number(r.changes)}}; }
        catch (error) { throw Error('D1_ERROR: ' + error.message); }
      },
    };
  }});
  sql.exec(readFileSync(new URL('../cloudflare/migrations/0002_product_photos.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare/migrations/0003_main_categories.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare/migrations/0004_arranjos.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare/migrations/0005_arrangement_inventory.sql', import.meta.url), 'utf8'));
  const images = new Map();
  const env = {
    ADMIN_PASSWORD: 'senha-local-somente-para-testes',
    DB: {prepare, async batch(queries) {
      sql.exec('BEGIN');
      try { const results = []; for (const q of queries) results.push(await q.run()); sql.exec('COMMIT'); return results; }
      catch (error) { sql.exec('ROLLBACK'); throw Error('D1_ERROR: ' + error.message); }
    }},
    ASSETS: {async fetch() { return new Response('<html>loja</html>'); }},
    PHOTOS: {async put(key, value) { images.set(key, value); }, async get(key) { return images.has(key) ? {body: images.get(key)} : null; }},
  };
  let cookie = '';
  async function request(path, data, options = {}) {
    const headers = {'Origin': 'https://loja.example', 'CF-Connecting-IP': options.ip || '192.0.2.1', ...options.headers};
    if (cookie && options.auth !== false) headers.Cookie = cookie;
    const r = await worker.fetch(new Request('https://loja.example' + path, {method: data === undefined ? 'GET' : 'POST', headers, body: data === undefined ? undefined : JSON.stringify(data)}), env);
    return r;
  }
  async function login() {
    const r = await request('/api/login', {password: env.ADMIN_PASSWORD});
    assert.equal(r.status, 200); cookie = r.headers.get('Set-Cookie').split(';')[0];
    assert.match(r.headers.get('Set-Cookie'), /Secure/); assert.match(r.headers.get('Set-Cookie'), /HttpOnly/);
  }
  async function product(individual = false) {
    const r = await request('/api/admin/products', {name: 'Planta teste', category: 'Interior', scientific: '', price: 2500, cost: 1000, stock: 3, active: true, individual});
    assert.equal(r.status, 200, await r.text());
    if (individual) {
      const unit = await request('/api/admin/specimens', {product_id: 1, code: 'MON-001', image: 'https://example.com/plant.jpg', available: true});
      assert.equal(unit.status, 200);
    }
  }
  const payload = sid => ({name: 'Teste', phone: 'Contato teste', delivery: 'Retirada na loja', address: '', items: [{id: 1, quantity: 1, price: 1, ...(sid ? {specimen_id: sid} : {})}]});
  return {sql, env, request, login, product, payload};
}

test('painel privado, sessão Secure e preços internos ocultos', async () => {
  const s = setup();
  assert.equal((await s.request('/api/admin/customers')).status, 401);
  await s.login(); await s.product();
  const p = (await (await s.request('/api/products')).json())[0];
  assert.equal(p.price, 2500); assert.equal(p.cost, undefined);
  assert.equal(p.main_category, 'Plantas');
  assert.equal((await s.request('/api/admin/categories', {name:'Arranjos de mesa',main_category:'Arranjos'})).status,200);
  const categories = await (await s.request('/api/categories')).json();
  assert.equal(categories.find(category => category.name === 'Vasos e acessórios').main_category, 'Acessórios');
  assert.equal(categories.find(category => category.name === 'Plantas').main_category, 'Plantas');
  await s.request('/api/logout', {});
  assert.equal((await s.request('/api/admin/customers')).status, 401);
  s.sql.close();
});
test('pedido calcula preço no servidor e rejeita estoque insuficiente sem registros parciais', async () => {
  const s = setup(); await s.login(); await s.product();
  const order = await (await s.request('/api/orders', s.payload())).json(); assert.equal(order.total, 2500);
  const p = s.payload(); p.items[0].quantity = 4;
  assert.equal((await s.request('/api/orders', p)).status, 409);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
  assert.equal(s.sql.prepare('SELECT stock FROM products').get().stock, 2);
  s.sql.close();
});
test('exemplar não pode ser vendido duas vezes e cancelamento devolve uma vez', async () => {
  const s = setup(); await s.login(); await s.product(true);
  const order = await (await s.request('/api/orders', s.payload(1))).json(); assert.equal(order.total, 2500);
  assert.equal((await s.request('/api/orders', s.payload(1))).status, 409);
  for (let i = 0; i < 2; i++) assert.equal((await s.request('/api/admin/orders', {id: order.id, status: 'Cancelado', payment: 'Pendente'})).status, 200);
  assert.equal(s.sql.prepare('SELECT available FROM specimens').get().available, 1);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM movements WHERE reason LIKE ?').get('Cancelamento%').n, 1);
  assert.equal((await s.request('/api/admin/orders', {id: order.id, status: 'Recebido', payment: 'Pendente'})).status, 409);
  s.sql.close();
});
test('duas linhas do mesmo exemplar abortam o pedido inteiro', async () => {
  const s = setup(); await s.login(); await s.product(true);
  const p = s.payload(1); p.items.push({...p.items[0]});
  assert.equal((await s.request('/api/orders', p)).status, 400);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  s.sql.close();
});
test('foto autenticada vai para R2 e é entregue com MIME seguro', async () => {
  const s = setup();
  assert.equal((await s.request('/api/admin/upload', {data: ''})).status, 401);
  await s.login();
  assert.equal((await s.request('/api/admin/upload', {data: btoa('<svg>bad</svg>')})).status, 400);
  const uploaded = await s.request('/api/admin/upload', {data: btoa('\xff\xd8\xff\x00\xff\xd9')});
  assert.equal(uploaded.status, 201);
  const {url} = await uploaded.json();
  const image = await s.request(url); assert.equal(image.status, 200); assert.equal(image.headers.get('Content-Type'), 'image/jpeg');
  assert.equal((await s.request('/uploads/../../server.py')).status, 404);
  s.sql.close();
});
test('galeria preserva capa antiga e respeita o limite configurado', async () => {
  const s = setup();
  await s.login();
  await s.product();
  s.sql.exec("UPDATE products SET image='https://example.com/antiga.jpg' WHERE id=1");
  const catalog = async () => (await (await s.request('/api/products')).json())[0];
  assert.deepEqual((await catalog()).images, ['https://example.com/antiga.jpg']);
  const images = Array.from({length: 5}, (_, i) => `https://example.com/${i}.jpg`);
  const product = {id: 1, name: 'Planta', category: 'Interior', price: 2500, cost: 1000, stock: 3, active: true, images};
  assert.equal((await s.request('/api/admin/products', product)).status, 409);
  assert.equal((await s.request('/api/admin/settings', {photo_limit: 5})).status, 200);
  assert.equal((await s.request('/api/admin/products', product)).status, 200);
  assert.deepEqual((await catalog()).images, images);
  assert.equal((await catalog()).image, images[0]);
  assert.equal((await s.request('/api/admin/settings', {photo_limit: 4})).status, 409);
  s.sql.close();
});

test('produto aceita categoria enviada pelo formulário já aberto', async () => {
  const s = setup(); await s.login();
  const result = await s.request('/api/admin/products', {
    name:'Planta', category:'Plantas · Interior', price:2500,
    cost:1000, stock:2, active:true, images:[],
  });
  assert.equal(result.status,200);
  const products = await (await s.request('/api/products')).json();
  assert.equal(products[0].category,'Interior');
  s.sql.close();
});

test('cliente pode ser cadastrado manualmente e editado com acesso administrativo', async () => {
  const s = setup();
  const customer = {name:'Cliente manual', phone:'11988887777', address:'Endereço inicial'};
  assert.equal((await s.request('/api/admin/customers',customer)).status,401);
  await s.login();
  assert.equal((await s.request('/api/admin/customers',{...customer,name:' '})).status,400);
  assert.equal((await s.request('/api/admin/customers',customer)).status,200);
  let customers = await (await s.request('/api/admin/customers')).json();
  assert.equal(customers.length,1);
  const id = customers[0].id;
  assert.equal((await s.request('/api/admin/customers',{id,...customer,name:'Nome corrigido',address:''})).status,200);
  customers = await (await s.request('/api/admin/customers')).json();
  assert.equal(customers.length,1);
  assert.equal(customers[0].id,id);
  assert.equal(customers[0].name,'Nome corrigido');
  assert.equal(customers[0].address,'');
  assert.equal((await s.request('/api/admin/customers',{id:'inexistente',...customer})).status,400);
  s.sql.close();
});

test('edição de cliente conserva o vínculo dos pedidos existentes', async () => {
  const s = setup(); await s.login(); await s.product();
  const order = await (await s.request('/api/orders',s.payload())).json();
  const customer = (await (await s.request('/api/admin/customers')).json())[0];
  assert.equal((await s.request('/api/admin/customers',{...customer,phone:'11911112222'})).status,200);
  const orders = await (await s.request('/api/admin/orders')).json();
  assert.equal(orders[0].id,order.id);
  assert.equal(orders[0].customer_id,customer.id);
  assert.equal(orders[0].phone,'11911112222');
  assert.equal(orders[0].total,2500);
  assert.equal(orders[0].items.length,1);
  s.sql.close();
});

test('limite de login e validação de origem', async () => {
  const s = setup();
  assert.equal((await s.request('/api/login', {}, {headers: {Origin: 'https://outro.example'}})).status, 403);
  for (let i = 0; i < 10; i++) assert.equal((await s.request('/api/login', {password: 'errada'})).status, 401);
  assert.equal((await s.request('/api/login', {password: s.env.ADMIN_PASSWORD})).status, 429);
  s.sql.close();
});

async function arrangementFixture(mode='order') {
  const s=setup(); await s.login(); await s.product();
  s.sql.exec("UPDATE products SET category='Arranjos',stock=0 WHERE id=1");
  for (const [name,kind,cost] of [['Gatinho','Recipiente',1500],['Poinsétia','Planta',700]]) {
    assert.equal((await s.request('/api/admin/components',{name,kind,unit:'un',unit_cost:cost,minimum_milli:1000})).status,200);
  }
  for (const [id,quantity] of [[1,5000],[2,3000]]) {
    assert.equal((await s.request('/api/admin/component-moves',{operation_id:crypto.randomUUID(),component_id:id,quantity_milli:quantity,reason:'Compra inicial'})).status,200);
  }
  const recipe={product_id:1,mode,labour_minutes:15,hourly_cost:2400,extra_cost:100,parts:[{component_id:1,quantity_milli:1000},{component_id:2,quantity_milli:1000}]};
  assert.equal((await s.request('/api/admin/arrangements',recipe)).status,200);
  s.overview=async()=> (await s.request('/api/admin/inventory')).json();
  s.recipe=recipe;
  return s;
}

test('composição calcula custo, capacidade e preço separado da atualização de custo', async()=>{
  const s=await arrangementFixture();
  const overview=await s.overview();
  assert.equal(overview.arrangements[0].total_cost,2900);
  assert.equal(overview.arrangements[0].buildable,3);
  const product=(await (await s.request('/api/admin/products')).json())[0];
  assert.equal(product.cost,2900);assert.equal(product.price,2500);
  assert.equal((await s.request('/api/admin/components',{id:1,name:'Gatinho',kind:'Recipiente',unit:'un',unit_cost:2000,minimum_milli:0})).status,200);
  assert.equal((await s.overview()).arrangements[0].total_cost,3400);
  assert.equal((await (await s.request('/api/admin/products')).json())[0].price,2500);
  assert.equal((await s.request('/api/admin/arrangement-price',{product_id:1,price:6000})).status,200);
  assert.equal((await (await s.request('/api/products')).json())[0].price,6000);
  s.sql.close();
});

test('pedido reserva componentes e cancelamento antes da montagem libera uma única vez', async()=>{
  const s=await arrangementFixture();
  const p=s.payload();p.items[0].quantity=2;
  const order=await (await s.request('/api/orders',p)).json();
  let overview=await s.overview();
  assert.equal(overview.components.find(c=>c.id===2).physical_milli,3000);
  assert.equal(overview.components.find(c=>c.id===2).reserved_milli,2000);
  assert.equal(overview.arrangements[0].buildable,1);
  assert.equal((await s.request('/api/admin/arrangements',s.recipe)).status,409);
  assert.equal((await s.request('/api/admin/orders',{id:order.id,status:'Enviado',payment:'Pago'})).status,409);
  assert.equal((await s.request('/api/admin/component-moves',{operation_id:crypto.randomUUID(),component_id:2,quantity_milli:-2000,reason:'Perda'})).status,409);
  for (let i=0;i<2;i++) assert.equal((await s.request('/api/admin/orders',{id:order.id,status:'Cancelado',payment:'Pendente'})).status,200);
  overview=await s.overview();
  assert.equal(overview.components.find(c=>c.id===2).reserved_milli,0);
  assert.equal(overview.components.find(c=>c.id===2).physical_milli,3000);
  assert.equal(s.sql.prepare('SELECT stock FROM products WHERE id=1').get().stock,0);
  s.sql.close();
});

test('montagem de pedido baixa insumos, registra custos e cancelamento devolve produto pronto', async()=>{
  const s=await arrangementFixture();
  const p=s.payload();p.items[0].quantity=2;
  const order=await (await s.request('/api/orders',p)).json();
  const operation={operation_id:crypto.randomUUID(),product_id:1,quantity:2,order_id:order.id};
  for (let i=0;i<2;i++) assert.equal((await s.request('/api/admin/production',operation)).status,200);
  let overview=await s.overview();
  assert.equal(overview.components.find(c=>c.id===2).physical_milli,1000);
  assert.equal(overview.runs[0].total_cost,5800);
  assert.equal(overview.runs[0].parts.length,2);
  assert.equal(overview.pending.length,0);
  assert.equal((await s.request('/api/admin/components',{id:1,name:'Gatinho novo nome',kind:'Recipiente',unit:'un',unit_cost:2000,minimum_milli:0})).status,200);
  overview=await s.overview();
  assert.equal(overview.runs[0].total_cost,5800);
  assert.equal(overview.runs[0].parts.find(part=>part.component_id===1).name,'Gatinho');
  assert.equal((await s.request('/api/admin/orders',{id:order.id,status:'Cancelado',payment:'Pendente'})).status,200);
  assert.equal(s.sql.prepare('SELECT stock FROM products WHERE id=1').get().stock,2);
  assert.equal((await (await s.request('/api/products')).json())[0].stock,3);
  const next=await s.request('/api/orders',s.payload()); assert.equal(next.status,201);
  assert.equal((await s.overview()).pending.length,0);
  s.sql.close();
});

test('montagem para estoque é atômica, idempotente e rejeita falta de componentes', async()=>{
  const s=await arrangementFixture('ready');
  const operation={operation_id:crypto.randomUUID(),product_id:1,quantity:2};
  for (let i=0;i<2;i++) assert.equal((await s.request('/api/admin/production',operation)).status,200);
  assert.equal(s.sql.prepare('SELECT stock FROM products WHERE id=1').get().stock,2);
  assert.equal((await s.overview()).runs.length,1);
  assert.equal((await s.request('/api/admin/production',{...operation,operation_id:crypto.randomUUID()})).status,409);
  assert.equal((await s.overview()).runs.length,1);
  assert.equal((await s.overview()).components.find(c=>c.id===2).physical_milli,1000);
  s.sql.close();
});

test('dois arranjos que usam o mesmo material não podem reservar o saldo duas vezes', async()=>{
  const s=await arrangementFixture();
  s.sql.exec("INSERT INTO products(id,name,category,price,stock) VALUES(2,'Outro arranjo','Arranjos',4000,0)");
  assert.equal((await s.request('/api/admin/arrangements',{...s.recipe,product_id:2})).status,200);
  const p=s.payload();p.items=[{id:1,quantity:2},{id:2,quantity:2}];
  assert.equal((await s.request('/api/orders',p)).status,409);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM orders').get().n,0);
  assert.equal(s.sql.prepare('SELECT COUNT(*) AS n FROM component_reservations').get().n,0);
  s.sql.close();
});

test('produto vendido separadamente compartilha saldo e reservas com seu componente', async()=>{
  const s=setup();await s.login();await s.product();
  s.sql.exec("INSERT INTO products(id,name,category,price,stock) VALUES(2,'Arranjo','Arranjos',4000,0)");
  assert.equal((await s.request('/api/admin/components',{name:'Planta vinculada',kind:'Planta',unit:'un',unit_cost:1000,minimum_milli:0,linked_product_id:1})).status,200);
  assert.equal((await s.request('/api/admin/arrangements',{product_id:2,mode:'order',labour_minutes:0,hourly_cost:0,extra_cost:0,parts:[{component_id:1,quantity_milli:1000}]})).status,200);
  const p=s.payload();p.items=[{id:2,quantity:2}];
  const order=await (await s.request('/api/orders',p)).json();
  assert.ok(order.id);
  let catalog=await (await s.request('/api/products')).json();
  assert.equal(catalog.find(p=>p.id===1).stock,1);
  const direct=s.payload();direct.items[0].quantity=2;
  assert.equal((await s.request('/api/orders',direct)).status,409);
  assert.equal((await s.request('/api/admin/production',{operation_id:crypto.randomUUID(),product_id:2,quantity:2,order_id:order.id})).status,200);
  assert.equal(s.sql.prepare('SELECT stock FROM products WHERE id=1').get().stock,1);
  s.sql.close();
});
