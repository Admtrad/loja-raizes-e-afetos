-- Quantidades físicas em milésimos da unidade cadastrada. Valores em centavos.
CREATE TABLE components (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('Planta','Recipiente','Insumo','Embalagem','Acabamento')),
  unit TEXT NOT NULL CHECK(unit IN ('un','m','L','kg')),
  unit_cost INTEGER NOT NULL CHECK(unit_cost>=0),
  stock_milli INTEGER NOT NULL DEFAULT 0 CHECK(stock_milli>=0),
  minimum_milli INTEGER NOT NULL DEFAULT 0 CHECK(minimum_milli>=0),
  linked_product_id INTEGER UNIQUE REFERENCES products(id)
);
CREATE TABLE arrangement_config (
  product_id INTEGER PRIMARY KEY REFERENCES products(id),
  mode TEXT NOT NULL CHECK(mode IN ('ready','order')),
  labour_minutes INTEGER NOT NULL DEFAULT 0 CHECK(labour_minutes>=0),
  hourly_cost INTEGER NOT NULL DEFAULT 0 CHECK(hourly_cost>=0),
  extra_cost INTEGER NOT NULL DEFAULT 0 CHECK(extra_cost>=0)
);
CREATE TABLE arrangement_parts (
  product_id INTEGER NOT NULL REFERENCES arrangement_config(product_id),
  component_id INTEGER NOT NULL REFERENCES components(id),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),
  PRIMARY KEY(product_id,component_id)
);
CREATE TABLE order_arrangements (
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  ready_quantity INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('reserved','ready','built','cancelled')),
  PRIMARY KEY(order_id,product_id)
);
CREATE TABLE component_reservations (
  order_id TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  component_id INTEGER NOT NULL REFERENCES components(id),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),
  status TEXT NOT NULL CHECK(status IN ('reserved','consumed','released')),
  PRIMARY KEY(order_id,product_id,component_id),
  FOREIGN KEY(order_id,product_id) REFERENCES order_arrangements(order_id,product_id)
);
CREATE TABLE component_moves (
  id TEXT PRIMARY KEY,
  component_id INTEGER NOT NULL REFERENCES components(id),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli!=0),
  reason TEXT NOT NULL,
  new_unit_cost INTEGER CHECK(new_unit_cost>=0),
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE production_runs (
  id TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES arrangement_config(product_id),
  quantity INTEGER NOT NULL CHECK(quantity>0),
  order_id TEXT REFERENCES orders(id),
  labour_cost INTEGER NOT NULL DEFAULT 0,
  extra_cost INTEGER NOT NULL DEFAULT 0,
  total_cost INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(order_id,product_id)
);
CREATE TABLE production_parts (
  run_id TEXT NOT NULL REFERENCES production_runs(id),
  component_id INTEGER NOT NULL REFERENCES components(id),
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  quantity_milli INTEGER NOT NULL,
  unit_cost INTEGER NOT NULL,
  line_cost INTEGER NOT NULL,
  PRIMARY KEY(run_id,component_id)
);
CREATE INDEX component_reservations_stock ON component_reservations(component_id,status);
CREATE VIEW component_balances AS
SELECT c.*,
 CASE WHEN c.linked_product_id IS NULL THEN c.stock_milli ELSE p.stock*1000 END AS physical_milli,
 COALESCE((SELECT SUM(r.quantity_milli) FROM component_reservations r WHERE r.component_id=c.id AND r.status='reserved'),0) AS reserved_milli,
 (CASE WHEN c.linked_product_id IS NULL THEN c.stock_milli ELSE p.stock*1000 END)-
 COALESCE((SELECT SUM(r.quantity_milli) FROM component_reservations r WHERE r.component_id=c.id AND r.status='reserved'),0) AS available_milli
FROM components c LEFT JOIN products p ON p.id=c.linked_product_id;
CREATE VIEW arrangement_totals AS
SELECT a.*,
 COALESCE((SELECT SUM(CAST(ROUND(b.quantity_milli*c.unit_cost/1000.0) AS INTEGER)) FROM arrangement_parts b JOIN components c ON c.id=b.component_id WHERE b.product_id=a.product_id),0) AS material_cost,
 CAST(ROUND(a.labour_minutes*a.hourly_cost/60.0) AS INTEGER) AS labour_cost,
 COALESCE((SELECT SUM(CAST(ROUND(b.quantity_milli*c.unit_cost/1000.0) AS INTEGER)) FROM arrangement_parts b JOIN components c ON c.id=b.component_id WHERE b.product_id=a.product_id),0)+CAST(ROUND(a.labour_minutes*a.hourly_cost/60.0) AS INTEGER)+a.extra_cost AS total_cost,
 COALESCE((SELECT MIN(CAST(c.available_milli/b.quantity_milli AS INTEGER)) FROM arrangement_parts b JOIN component_balances c ON c.id=b.component_id WHERE b.product_id=a.product_id),0) AS buildable,
 (SELECT COUNT(*) FROM arrangement_parts b WHERE b.product_id=a.product_id) AS part_count
FROM arrangement_config a;

CREATE TRIGGER component_link_guard BEFORE INSERT ON components WHEN NEW.linked_product_id IS NOT NULL BEGIN
 SELECT CASE WHEN NEW.unit!='un' OR NOT EXISTS(SELECT 1 FROM products WHERE id=NEW.linked_product_id AND individual=0) OR EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=NEW.linked_product_id) THEN RAISE(ABORT,'Estoque: vincule apenas produtos comuns, em unidades, sem ficha de arranjo.') END;
END;
CREATE TRIGGER component_identity_guard BEFORE UPDATE OF unit,linked_product_id ON components
WHEN NEW.unit!=OLD.unit OR NEW.linked_product_id IS NOT OLD.linked_product_id BEGIN
 SELECT RAISE(ABORT,'Estoque: unidade e produto vinculado ficam fixos após o cadastro.');
END;
CREATE TRIGGER component_stock_guard BEFORE UPDATE OF stock_milli ON components
WHEN NEW.linked_product_id IS NULL AND NEW.stock_milli<(SELECT reserved_milli FROM component_balances WHERE id=NEW.id) BEGIN
 SELECT RAISE(ABORT,'Estoque: saldo insuficiente ou material reservado para outro pedido.');
END;
CREATE TRIGGER linked_stock_guard BEFORE UPDATE OF stock ON products
WHEN EXISTS(SELECT 1 FROM component_balances WHERE linked_product_id=NEW.id AND reserved_milli>NEW.stock*1000) BEGIN
 SELECT RAISE(ABORT,'Estoque: produto reservado como componente de outro pedido.');
END;
CREATE TRIGGER arrangement_category_guard BEFORE UPDATE OF category ON products
WHEN EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=NEW.id)
 AND NOT EXISTS(SELECT 1 FROM categories WHERE name=NEW.category AND main_category='Arranjos') BEGIN
 SELECT RAISE(ABORT,'Estoque: produtos com composição devem permanecer em Arranjos.');
END;
CREATE TRIGGER component_cost_insert AFTER INSERT ON components WHEN NEW.linked_product_id IS NOT NULL BEGIN
 UPDATE products SET cost=NEW.unit_cost WHERE id=NEW.linked_product_id;
END;
CREATE TRIGGER component_cost_update AFTER UPDATE OF unit_cost ON components BEGIN
 UPDATE products SET cost=NEW.unit_cost WHERE id=NEW.linked_product_id;
 UPDATE products SET cost=(SELECT total_cost FROM arrangement_totals WHERE product_id=products.id)
 WHERE id IN (SELECT product_id FROM arrangement_parts WHERE component_id=NEW.id);
END;
CREATE TRIGGER move_guard BEFORE INSERT ON component_moves BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM components WHERE id=NEW.component_id) THEN RAISE(ABORT,'Estoque: componente não encontrado.') END;
 SELECT CASE WHEN (SELECT unit FROM components WHERE id=NEW.component_id)='un' AND NEW.quantity_milli%1000!=0 THEN RAISE(ABORT,'Estoque: componentes em unidades exigem quantidades inteiras.') END;
END;
CREATE TRIGGER move_apply AFTER INSERT ON component_moves BEGIN
 UPDATE components SET stock_milli=stock_milli+NEW.quantity_milli WHERE id=NEW.component_id AND linked_product_id IS NULL;
 UPDATE products SET stock=stock+NEW.quantity_milli/1000 WHERE id=(SELECT linked_product_id FROM components WHERE id=NEW.component_id);
 UPDATE components SET unit_cost=NEW.new_unit_cost WHERE id=NEW.component_id AND NEW.new_unit_cost IS NOT NULL;
END;

CREATE TRIGGER config_insert_guard BEFORE INSERT ON arrangement_config BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM products p JOIN categories c ON c.name=p.category WHERE p.id=NEW.product_id AND p.individual=0 AND c.main_category='Arranjos') OR EXISTS(SELECT 1 FROM components WHERE linked_product_id=NEW.product_id) THEN RAISE(ABORT,'Estoque: selecione um arranjo por quantidade, sem vínculo como componente.') END;
END;
CREATE TRIGGER config_update_guard BEFORE UPDATE ON arrangement_config
WHEN EXISTS(SELECT 1 FROM order_arrangements WHERE product_id=OLD.product_id AND status='reserved') BEGIN
 SELECT RAISE(ABORT,'Estoque: conclua ou cancele os pedidos reservados antes de alterar a composição.');
END;
CREATE TRIGGER part_insert_guard BEFORE INSERT ON arrangement_parts BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM order_arrangements WHERE product_id=NEW.product_id AND status='reserved') THEN RAISE(ABORT,'Estoque: composição possui pedidos reservados.') END;
 SELECT CASE WHEN (SELECT unit FROM components WHERE id=NEW.component_id)='un' AND NEW.quantity_milli%1000!=0 THEN RAISE(ABORT,'Estoque: componentes em unidades exigem quantidades inteiras.') END;
END;
CREATE TRIGGER part_delete_guard BEFORE DELETE ON arrangement_parts
WHEN EXISTS(SELECT 1 FROM order_arrangements WHERE product_id=OLD.product_id AND status='reserved') BEGIN
 SELECT RAISE(ABORT,'Estoque: composição possui pedidos reservados.');
END;
CREATE TRIGGER part_cost_insert AFTER INSERT ON arrangement_parts BEGIN
 UPDATE products SET cost=(SELECT total_cost FROM arrangement_totals WHERE product_id=NEW.product_id) WHERE id=NEW.product_id;
END;
CREATE TRIGGER part_cost_delete AFTER DELETE ON arrangement_parts BEGIN
 UPDATE products SET cost=(SELECT total_cost FROM arrangement_totals WHERE product_id=OLD.product_id) WHERE id=OLD.product_id;
END;
CREATE TRIGGER config_cost_insert AFTER INSERT ON arrangement_config BEGIN
 UPDATE products SET cost=(SELECT total_cost FROM arrangement_totals WHERE product_id=NEW.product_id) WHERE id=NEW.product_id;
END;
CREATE TRIGGER config_cost_update AFTER UPDATE ON arrangement_config BEGIN
 UPDATE products SET cost=(SELECT total_cost FROM arrangement_totals WHERE product_id=NEW.product_id) WHERE id=NEW.product_id;
END;
CREATE TRIGGER reservation_guard BEFORE INSERT ON component_reservations BEGIN
 SELECT CASE WHEN (SELECT available_milli FROM component_balances WHERE id=NEW.component_id)<NEW.quantity_milli THEN RAISE(ABORT,'Estoque: componentes insuficientes para montar o arranjo.') END;
END;

DROP TRIGGER IF EXISTS validate_item;
DROP TRIGGER IF EXISTS reserve_item;
DROP TRIGGER IF EXISTS cancel_order;
CREATE TRIGGER validate_item BEFORE INSERT ON items BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM products WHERE id=NEW.product_id AND active=1) THEN RAISE(ABORT,'Produto indisponível.') END;
 SELECT CASE WHEN NEW.price!=(SELECT price FROM products WHERE id=NEW.product_id) THEN RAISE(ABORT,'O preço mudou. Atualize a loja.') END;
 SELECT CASE WHEN (SELECT individual FROM products WHERE id=NEW.product_id)=0 AND (NEW.specimen_id IS NOT NULL OR ((SELECT stock FROM products WHERE id=NEW.product_id)<NEW.quantity AND NOT EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=NEW.product_id AND mode='order'))) THEN RAISE(ABORT,'Estoque insuficiente.') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=NEW.product_id AND mode='order') AND NOT EXISTS(SELECT 1 FROM arrangement_parts WHERE product_id=NEW.product_id) THEN RAISE(ABORT,'Estoque: arranjo sem composição cadastrada.') END;
 SELECT CASE WHEN (SELECT individual FROM products WHERE id=NEW.product_id)=1 AND (NEW.quantity!=1 OR NOT EXISTS(SELECT 1 FROM specimens WHERE id=NEW.specimen_id AND product_id=NEW.product_id AND available=1)) THEN RAISE(ABORT,'Exemplar indisponível.') END;
END;
CREATE TRIGGER reserve_item AFTER INSERT ON items BEGIN
 INSERT INTO order_arrangements(order_id,product_id,quantity,ready_quantity,status)
 SELECT NEW.order_id,NEW.product_id,NEW.quantity,MIN(p.stock,NEW.quantity),
 CASE WHEN a.mode='order' AND p.stock<NEW.quantity THEN 'reserved' ELSE 'ready' END
 FROM arrangement_config a JOIN products p ON p.id=a.product_id WHERE a.product_id=NEW.product_id;
 INSERT INTO component_reservations(order_id,product_id,component_id,quantity_milli,status)
 SELECT NEW.order_id,NEW.product_id,b.component_id,b.quantity_milli*(oa.quantity-oa.ready_quantity),'reserved'
 FROM arrangement_parts b JOIN order_arrangements oa ON oa.product_id=b.product_id
 WHERE oa.order_id=NEW.order_id AND oa.product_id=NEW.product_id AND oa.status='reserved';
 UPDATE products SET stock=stock-CASE WHEN EXISTS(SELECT 1 FROM order_arrangements WHERE order_id=NEW.order_id AND product_id=NEW.product_id) THEN (SELECT ready_quantity FROM order_arrangements WHERE order_id=NEW.order_id AND product_id=NEW.product_id) ELSE NEW.quantity END WHERE id=NEW.product_id AND individual=0;
 UPDATE specimens SET available=0 WHERE id=NEW.specimen_id;
 UPDATE orders SET total=total+NEW.price*NEW.quantity WHERE id=NEW.order_id;
 INSERT INTO movements(product_id,quantity,reason) VALUES (NEW.product_id,-CASE WHEN EXISTS(SELECT 1 FROM order_arrangements WHERE order_id=NEW.order_id AND product_id=NEW.product_id) THEN (SELECT ready_quantity FROM order_arrangements WHERE order_id=NEW.order_id AND product_id=NEW.product_id) ELSE NEW.quantity END,'Pedido #'||NEW.order_id);
END;
CREATE TRIGGER unbuilt_order_guard BEFORE UPDATE OF status ON orders
WHEN NEW.status IN ('Enviado','Entregue') AND EXISTS(SELECT 1 FROM order_arrangements WHERE order_id=NEW.id AND status='reserved') BEGIN
 SELECT RAISE(ABORT,'Estoque: registre a montagem antes de enviar ou entregar o pedido.');
END;
CREATE TRIGGER cancel_order AFTER UPDATE OF status ON orders WHEN NEW.status='Cancelado' AND OLD.status!='Cancelado' BEGIN
 UPDATE component_reservations SET status='released' WHERE order_id=NEW.id AND status='reserved';
 UPDATE products SET stock=stock+COALESCE((SELECT SUM(CASE WHEN oa.product_id IS NULL THEN i.quantity WHEN oa.status IN ('ready','built') THEN oa.quantity ELSE oa.ready_quantity END) FROM items i LEFT JOIN order_arrangements oa ON oa.order_id=i.order_id AND oa.product_id=i.product_id WHERE i.order_id=NEW.id AND i.product_id=products.id AND i.specimen_id IS NULL),0)
 WHERE individual=0 AND id IN (SELECT product_id FROM items WHERE order_id=NEW.id);
 UPDATE specimens SET available=1 WHERE id IN (SELECT specimen_id FROM items WHERE order_id=NEW.id);
 INSERT INTO movements(product_id,quantity,reason) SELECT i.product_id,CASE WHEN oa.product_id IS NULL THEN i.quantity WHEN oa.status IN ('ready','built') THEN oa.quantity ELSE oa.ready_quantity END,'Cancelamento #'||NEW.id FROM items i LEFT JOIN order_arrangements oa ON oa.order_id=i.order_id AND oa.product_id=i.product_id WHERE i.order_id=NEW.id;
 UPDATE order_arrangements SET status='cancelled' WHERE order_id=NEW.id;
END;

CREATE TRIGGER production_guard BEFORE INSERT ON production_runs BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM arrangement_parts WHERE product_id=NEW.product_id) THEN RAISE(ABORT,'Estoque: arranjo sem composição.') END;
 SELECT CASE WHEN NEW.order_id IS NULL AND NOT EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=NEW.product_id AND mode='ready') THEN RAISE(ABORT,'Estoque: montagem para estoque exige modo pronto.') END;
 SELECT CASE WHEN NEW.order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM order_arrangements oa JOIN orders o ON o.id=oa.order_id WHERE oa.order_id=NEW.order_id AND oa.product_id=NEW.product_id AND oa.status='reserved' AND o.status!='Cancelado' AND NEW.quantity=oa.quantity-oa.ready_quantity) THEN RAISE(ABORT,'Estoque: pedido indisponível para montagem.') END;
END;
CREATE TRIGGER production_apply AFTER INSERT ON production_runs BEGIN
 UPDATE production_runs SET labour_cost=NEW.quantity*(SELECT labour_cost FROM arrangement_totals WHERE product_id=NEW.product_id),extra_cost=NEW.quantity*(SELECT extra_cost FROM arrangement_config WHERE product_id=NEW.product_id),total_cost=NEW.quantity*(SELECT labour_cost+extra_cost FROM arrangement_totals WHERE product_id=NEW.product_id) WHERE id=NEW.id;
 UPDATE component_reservations SET status='consumed' WHERE order_id=NEW.order_id AND product_id=NEW.product_id AND status='reserved';
 INSERT INTO production_parts(run_id,component_id,name,unit,quantity_milli,unit_cost,line_cost)
 SELECT NEW.id,c.id,c.name,c.unit,
 CASE WHEN NEW.order_id IS NULL THEN b.quantity_milli*NEW.quantity ELSE r.quantity_milli END,c.unit_cost,
 CAST(ROUND((CASE WHEN NEW.order_id IS NULL THEN b.quantity_milli*NEW.quantity ELSE r.quantity_milli END)*c.unit_cost/1000.0) AS INTEGER)
 FROM arrangement_parts b JOIN components c ON c.id=b.component_id
 LEFT JOIN component_reservations r ON r.order_id=NEW.order_id AND r.product_id=NEW.product_id AND r.component_id=c.id
 WHERE b.product_id=NEW.product_id;
 UPDATE products SET stock=stock+NEW.quantity WHERE id=NEW.product_id AND NEW.order_id IS NULL;
 INSERT INTO movements(product_id,quantity,reason) VALUES (NEW.product_id,CASE WHEN NEW.order_id IS NULL THEN NEW.quantity ELSE 0 END,'Montagem '||NEW.id);
 UPDATE order_arrangements SET status='built' WHERE order_id=NEW.order_id AND product_id=NEW.product_id;
END;
CREATE TRIGGER production_part_guard BEFORE INSERT ON production_parts BEGIN
 SELECT CASE WHEN (SELECT available_milli FROM component_balances WHERE id=NEW.component_id)<NEW.quantity_milli THEN RAISE(ABORT,'Estoque: componentes insuficientes para montagem.') END;
END;
CREATE TRIGGER production_part_apply AFTER INSERT ON production_parts BEGIN
 UPDATE components SET stock_milli=stock_milli-NEW.quantity_milli WHERE id=NEW.component_id AND linked_product_id IS NULL;
 UPDATE products SET stock=stock-NEW.quantity_milli/1000 WHERE id=(SELECT linked_product_id FROM components WHERE id=NEW.component_id);
 UPDATE production_runs SET total_cost=total_cost+NEW.line_cost WHERE id=NEW.run_id;
END;
