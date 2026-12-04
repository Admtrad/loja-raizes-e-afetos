// Mesmas regras transacionais são aplicadas no D1 e no SQLite pelos triggers.
const query = (db, sql, ...values) => db.prepare(sql).bind(...values);
const rows = async (db, sql, ...values) => (await query(db, sql, ...values).all()).results;
function number(value, minimum = 0, maximum = 1000000000) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error('Estoque: informe um número inteiro dentro do limite.');
  }
  return value;
}
function label(value, maximum = 150) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error('Estoque: confira os campos obrigatórios.');
  }
  return value.trim();
}

export async function inventoryOverview(db) {
  const components = await rows(db, 'SELECT * FROM component_balances ORDER BY name,id');
  const arrangements = await rows(db, 'SELECT a.*,p.name,p.price,p.stock FROM arrangement_totals a JOIN products p ON p.id=a.product_id ORDER BY p.name');
  const parts = await rows(db, 'SELECT b.*,c.name,c.unit,c.unit_cost,c.available_milli FROM arrangement_parts b JOIN component_balances c ON c.id=b.component_id');
  const runs = await rows(db, 'SELECT r.*,p.name FROM production_runs r JOIN products p ON p.id=r.product_id ORDER BY r.created DESC,r.rowid DESC LIMIT 100');
  const snapshots = await rows(db, 'SELECT pp.* FROM production_parts pp WHERE run_id IN (SELECT id FROM production_runs ORDER BY created DESC,rowid DESC LIMIT 100)');
  for (const run of runs) run.parts = snapshots.filter(part => part.run_id === run.id);
  for (const arrangement of arrangements) arrangement.parts = parts.filter(part => part.product_id === arrangement.product_id);
  const pending = await rows(db, "SELECT oa.*,p.name,o.created FROM order_arrangements oa JOIN products p ON p.id=oa.product_id JOIN orders o ON o.id=oa.order_id WHERE oa.status='reserved' ORDER BY o.created");
  const moves = await rows(db, 'SELECT m.*,c.name,c.unit FROM component_moves m JOIN components c ON c.id=m.component_id ORDER BY m.created DESC,m.rowid DESC LIMIT 100');
  return {components, arrangements, runs, pending, moves};
}

export async function inventoryPost(db, route, p) {
  if (route === 'components') {
    const name = label(p.name), kind = label(p.kind), unit = label(p.unit);
    if (!['Planta','Recipiente','Insumo','Embalagem','Acabamento'].includes(kind) || !['un','m','L','kg'].includes(unit)) {
      throw new Error('Estoque: tipo ou unidade inválidos.');
    }
    const cost = number(p.unit_cost), minimum = number(p.minimum_milli);
    if (p.id) {
      const result = await query(db, 'UPDATE components SET name=?,kind=?,unit_cost=?,minimum_milli=? WHERE id=?', name, kind, cost, minimum, number(p.id,1)).run();
      if (!result.meta.changes) throw new Error('Estoque: componente não encontrado.');
    } else {
      await query(db, 'INSERT INTO components(name,kind,unit,unit_cost,minimum_milli,linked_product_id) VALUES (?,?,?,?,?,?)', name, kind, unit, cost, minimum, p.linked_product_id ? number(p.linked_product_id,1) : null).run();
    }
  } else if (route === 'component-moves') {
    const id = label(p.operation_id,80), component = number(p.component_id,1);
    const quantity = number(p.quantity_milli,-1000000000);
    if (!quantity) throw new Error('Estoque: informe uma quantidade diferente de zero.');
    const reason = label(p.reason,300), cost = p.new_unit_cost == null ? null : number(p.new_unit_cost);
    const existing = await query(db,'SELECT * FROM component_moves WHERE id=?',id).first();
    if (existing) {
      if (existing.component_id !== component || existing.quantity_milli !== quantity || existing.reason !== reason || existing.new_unit_cost !== cost) throw new Error('Estoque: operação já utilizada.');
      return {ok:true};
    }
    await query(db, 'INSERT INTO component_moves(id,component_id,quantity_milli,reason,new_unit_cost) VALUES (?,?,?,?,?)', id, component, quantity, reason, cost).run();
  } else if (route === 'arrangements') {
    const product = number(p.product_id,1);
    if (!['ready','order'].includes(p.mode) || !Array.isArray(p.parts) || !p.parts.length || p.parts.length>50) throw new Error('Estoque: selecione o modo e de 1 a 50 componentes.');
    const labour = number(p.labour_minutes,0,10000), rate = number(p.hourly_cost), extra = number(p.extra_cost);
    const seen = new Set();
    const statements = [query(db, 'INSERT INTO arrangement_config(product_id,mode,labour_minutes,hourly_cost,extra_cost) VALUES (?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET mode=excluded.mode,labour_minutes=excluded.labour_minutes,hourly_cost=excluded.hourly_cost,extra_cost=excluded.extra_cost', product,p.mode,labour,rate,extra), query(db,'DELETE FROM arrangement_parts WHERE product_id=?',product)];
    for (const part of p.parts) {
      const component = number(part.component_id,1), quantity = number(part.quantity_milli,1,1000000);
      if (seen.has(component)) throw new Error('Estoque: use uma linha por componente.');
      seen.add(component);
      statements.push(query(db, 'INSERT INTO arrangement_parts(product_id,component_id,quantity_milli) VALUES (?,?,?)',product,component,quantity));
    }
    await db.batch(statements);
  } else if (route === 'production') {
    const id = label(p.operation_id,80), product = number(p.product_id,1), quantity = number(p.quantity,1,999);
    const order = p.order_id ? String(p.order_id).slice(0,80) : null;
    const existing = await query(db,'SELECT * FROM production_runs WHERE id=?',id).first();
    if (existing) {
      if (existing.product_id !== product || existing.quantity !== quantity || existing.order_id !== order) throw new Error('Estoque: operação já utilizada.');
      return {ok:true};
    }
    await query(db,'INSERT INTO production_runs(id,product_id,quantity,order_id) VALUES (?,?,?,?)',id,product,quantity,order).run();
  } else if (route === 'arrangement-price') {
    const product = number(p.product_id,1), price = number(p.price);
    const result = await query(db,'UPDATE products SET price=? WHERE id=? AND EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=products.id)',price,product).run();
    if (!result.meta.changes) throw new Error('Estoque: ficha de arranjo não encontrada.');
  } else {
    throw new Error('Estoque: operação desconhecida.');
  }
  return {ok:true};
}
