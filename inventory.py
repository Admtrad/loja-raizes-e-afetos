"""Operações locais de composição. Invariantes e movimentações vivem nos triggers SQL."""
def rows(db, sql, args=()):
    return [dict(row) for row in db.execute(sql, args)]


def number(value, minimum=0, maximum=1000000000):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError('Informe um número inteiro dentro do limite.')
    return value


def label(value, maximum=150):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError('Confira os campos obrigatórios.')
    return value.strip()


def overview(db):
    components = rows(db, 'SELECT * FROM component_balances ORDER BY name,id')
    arrangements = rows(db, 'SELECT a.*,p.name,p.price,p.stock FROM arrangement_totals a JOIN products p ON p.id=a.product_id ORDER BY p.name')
    parts = rows(db, 'SELECT b.*,c.name,c.unit,c.unit_cost,c.available_milli FROM arrangement_parts b JOIN component_balances c ON c.id=b.component_id')
    runs = rows(db, 'SELECT r.*,p.name FROM production_runs r JOIN products p ON p.id=r.product_id ORDER BY r.created DESC,r.rowid DESC LIMIT 100')
    snapshots = rows(db, 'SELECT * FROM production_parts WHERE run_id IN (SELECT id FROM production_runs ORDER BY created DESC,rowid DESC LIMIT 100)')
    for run in runs:
        run['parts'] = [part for part in snapshots if part['run_id'] == run['id']]
    for arrangement in arrangements:
        arrangement['parts'] = [part for part in parts if part['product_id'] == arrangement['product_id']]
    pending = rows(db, "SELECT oa.*,p.name,o.created FROM order_arrangements oa JOIN products p ON p.id=oa.product_id JOIN orders o ON o.id=oa.order_id WHERE oa.status='reserved' ORDER BY o.created")
    moves = rows(db, 'SELECT m.*,c.name,c.unit FROM component_moves m JOIN components c ON c.id=m.component_id ORDER BY m.created DESC,m.rowid DESC LIMIT 100')
    return dict(components=components, arrangements=arrangements, runs=runs, pending=pending, moves=moves)


def post(db, route, p):
    if route == 'components':
        name, kind, unit = label(p.get('name')), label(p.get('kind')), label(p.get('unit'))
        if kind not in ['Planta', 'Recipiente', 'Insumo', 'Embalagem', 'Acabamento'] or unit not in ['un', 'm', 'L', 'kg']:
            raise ValueError('Tipo ou unidade inválidos.')
        cost, minimum = number(p.get('unit_cost')), number(p.get('minimum_milli'))
        if p.get('id'):
            result = db.execute('UPDATE components SET name=?,kind=?,unit_cost=?,minimum_milli=? WHERE id=?', (name, kind, cost, minimum, number(p['id'], 1)))
            if not result.rowcount:
                raise ValueError('Componente não encontrado.')
        else:
            linked = number(p['linked_product_id'], 1) if p.get('linked_product_id') else None
            db.execute('INSERT INTO components(name,kind,unit,unit_cost,minimum_milli,linked_product_id) VALUES (?,?,?,?,?,?)', (name, kind, unit, cost, minimum, linked))
    elif route == 'component-moves':
        operation, component = label(p.get('operation_id'), 80), number(p.get('component_id'), 1)
        quantity, reason = number(p.get('quantity_milli'), -1000000000), label(p.get('reason'), 300)
        cost = number(p['new_unit_cost']) if p.get('new_unit_cost') is not None else None
        if not quantity:
            raise ValueError('Informe uma quantidade diferente de zero.')
        old = db.execute('SELECT * FROM component_moves WHERE id=?', (operation,)).fetchone()
        if old:
            if (old['component_id'], old['quantity_milli'], old['reason'], old['new_unit_cost']) != (component, quantity, reason, cost):
                raise ValueError('Operação já utilizada.')
            return
        db.execute('INSERT INTO component_moves(id,component_id,quantity_milli,reason,new_unit_cost) VALUES (?,?,?,?,?)', (operation, component, quantity, reason, cost))
    elif route == 'arrangements':
        product = number(p.get('product_id'), 1)
        parts = p.get('parts')
        if p.get('mode') not in ['ready', 'order'] or not isinstance(parts, list) or not 1 <= len(parts) <= 50:
            raise ValueError('Selecione o modo e de 1 a 50 componentes.')
        values = (product, p['mode'], number(p.get('labour_minutes'), 0, 10000), number(p.get('hourly_cost')), number(p.get('extra_cost')))
        db.execute('INSERT INTO arrangement_config(product_id,mode,labour_minutes,hourly_cost,extra_cost) VALUES (?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET mode=excluded.mode,labour_minutes=excluded.labour_minutes,hourly_cost=excluded.hourly_cost,extra_cost=excluded.extra_cost', values)
        db.execute('DELETE FROM arrangement_parts WHERE product_id=?', (product,))
        seen = set()
        for part in parts:
            component, quantity = number(part.get('component_id'), 1), number(part.get('quantity_milli'), 1, 1000000)
            if component in seen:
                raise ValueError('Use uma linha por componente.')
            seen.add(component)
            db.execute('INSERT INTO arrangement_parts(product_id,component_id,quantity_milli) VALUES (?,?,?)', (product, component, quantity))
    elif route == 'production':
        operation = label(p.get('operation_id'), 80)
        product, quantity = number(p.get('product_id'), 1), number(p.get('quantity'), 1, 999)
        order = str(p['order_id'])[:80] if p.get('order_id') else None
        old = db.execute('SELECT * FROM production_runs WHERE id=?', (operation,)).fetchone()
        if old:
            if (old['product_id'], old['quantity'], old['order_id']) != (product, quantity, order):
                raise ValueError('Operação já utilizada.')
            return
        db.execute('INSERT INTO production_runs(id,product_id,quantity,order_id) VALUES (?,?,?,?)', (operation, product, quantity, order))
    elif route == 'arrangement-price':
        result = db.execute('UPDATE products SET price=? WHERE id=? AND EXISTS(SELECT 1 FROM arrangement_config WHERE product_id=products.id)', (number(p.get('price')), number(p.get('product_id'), 1)))
        if not result.rowcount:
            raise ValueError('Ficha de arranjo não encontrada.')
    else:
        raise ValueError('Operação desconhecida.')
