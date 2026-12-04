let inventoryData;
let inventoryProducts = [];
let inventoryView = 'components';
let inventoryProductId = '';

const inventoryQuantity = value => (value / 1000).toLocaleString('pt-BR', {maximumFractionDigits:3});
const inventoryCents = value => Math.round(Number(value) * 100);
const inventoryMilli = value => Math.round(Number(value) * 1000);
const inventoryFeedback = '<p data-save-status role="status" aria-live="polite"></p>';

async function renderInventory() {
  [inventoryData, inventoryProducts] = await Promise.all([api('admin/inventory'), api('admin/products')]);
  const views = [['components','Componentes'],['recipes','Composição e preço'],['production','Montagens'],['moves','Entradas e ajustes']];
  $('#content').innerHTML = `<section data-inventory>
    <nav class="admin-tabs" aria-label="Gestão de componentes">${views.map(([key,name]) => `<button type="button" data-inventory-view="${key}" class="${inventoryView===key?'':'outline'}">${name}</button>`).join('')}</nav>
    <div id="inventoryBody"></div></section>`;
  renderInventoryView();
}

function inventoryOptions(components, selected = '') {
  return '<option value="">Selecione</option>' + components.map(c => `<option value="${c.id}" ${String(c.id)===String(selected)?'selected':''}>${esc(c.name)} (${esc(c.unit)})</option>`).join('');
}

function componentForm(component = {}) {
  const linked = new Set(inventoryData.components.filter(c=>c.id!==component.id).map(c=>c.linked_product_id));
  const configured = new Set(inventoryData.arrangements.map(a=>a.product_id));
  const products = inventoryProducts.filter(p=>!p.individual && !linked.has(p.id) && !configured.has(p.id));
  return `<form class="panel" data-inventory-form="component">
    <h2>${component.id?'Editar componente':'Novo componente'}</h2>
    <input type="hidden" name="component_id" value="${component.id||''}">
    <div class="form-grid">
      <label>Nome<input name="name" required maxlength="150" value="${esc(component.name||'')}"></label>
      <label>Tipo<select name="kind">${['Planta','Recipiente','Insumo','Embalagem','Acabamento'].map(kind=>`<option ${kind===component.kind?'selected':''}>${kind}</option>`).join('')}</select></label>
      <label>Unidade<select name="unit" ${component.id?'disabled':''}>${['un','m','L','kg'].map(unit=>`<option ${unit===component.unit?'selected':''}>${unit}</option>`).join('')}</select></label>
      <label>Custo por unidade (R$)<input name="unit_cost" type="number" min="0" step="0.01" required value="${((component.unit_cost||0)/100).toFixed(2)}"></label>
      <label>Estoque mínimo<input name="minimum" type="number" min="0" step="0.001" required value="${(component.minimum_milli||0)/1000}"></label>
      <label>Compartilhar estoque com produto<select name="linked_product_id" ${component.id?'disabled':''}><option value="">Estoque próprio do componente</option>${products.map(p=>`<option value="${p.id}" ${p.id===component.linked_product_id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label>
    </div><p class="muted">Produtos vinculados usam unidade “un” e compartilham saldo e custo. Unidade e vínculo ficam fixos após o cadastro. Registre o saldo inicial em Entradas e ajustes.</p>
    <button type="submit">Salvar componente</button> <button type="button" class="outline" data-component-new>Novo componente</button>${inventoryFeedback}
  </form>`;
}

function renderInventoryView() {
  document.querySelectorAll('[data-inventory-view]').forEach(button => {
    button.classList.toggle('outline',button.dataset.inventoryView!==inventoryView);
  });
  const body = $('#inventoryBody');
  if (inventoryView === 'components') {
    body.innerHTML = '<div id="componentEditor">' + componentForm() + '</div>' + table(
      ['Componente','Custo/un.','Físico','Reservado','Disponível','Mínimo',''],
      inventoryData.components.map(c=>`<tr><td>${esc(c.name)}<br><small>${esc(c.kind)} · ${esc(c.unit)}${c.linked_product_id?' · estoque compartilhado':''}</small></td><td>${money(c.unit_cost)}</td><td>${inventoryQuantity(c.physical_milli)}</td><td>${inventoryQuantity(c.reserved_milli)}</td><td>${inventoryQuantity(c.available_milli)}${c.available_milli<c.minimum_milli?' ⚠':''}</td><td>${inventoryQuantity(c.minimum_milli)}</td><td><button type="button" class="outline" data-component-edit="${c.id}">Editar</button></td></tr>`).join(''));
  } else if (inventoryView === 'recipes') {
    const choices = inventoryProducts.filter(p=>p.main_category==='Arranjos' && !p.individual && !inventoryData.components.some(c=>c.linked_product_id===p.id));
    body.innerHTML = `<label>Escolha o arranjo<select id="recipeProduct"><option value="">Selecione</option>${choices.map(p=>`<option value="${p.id}" ${String(p.id)===inventoryProductId?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label><div id="recipeEditor"></div>`;
    renderRecipe();
  } else if (inventoryView === 'moves') {
    body.innerHTML = `<form class="panel" data-inventory-form="move" data-operation="${crypto.randomUUID()}">
      <h2>Entrada, perda ou correção</h2><div class="form-grid">
      <label>Componente<select name="component_id" required>${inventoryOptions(inventoryData.components)}</select></label>
      <label>Quantidade a acrescentar ou retirar<input name="quantity" type="number" step="0.001" required placeholder="Ex.: 5 ou -1"></label>
      <label>Motivo<input name="reason" required maxlength="300" placeholder="Compra, perda, inventário…"></label>
      <label>Novo custo unitário (R$, opcional)<input name="new_unit_cost" type="number" min="0" step="0.01"></label>
      </div><p class="muted">Quantidade negativa retira material. O saldo reservado para pedidos fica protegido. O custo informado passa a valer para as próximas montagens.</p>
      <button type="submit">Registrar movimentação</button>${inventoryFeedback}</form>` + table(
        ['Data (UTC)','Componente','Quantidade','Motivo'], inventoryData.moves.map(m=>`<tr><td>${esc(m.created)}</td><td>${esc(m.name)}</td><td>${inventoryQuantity(m.quantity_milli)} ${esc(m.unit)}</td><td>${esc(m.reason)}</td></tr>`).join(''));
  } else {
    renderProduction(body);
  }
}

function partRow(part = {}) {
  return `<div class="recipe-part"><label>Componente<select name="part_component" required>${inventoryOptions(inventoryData.components,part.component_id)}</select></label><label>Quantidade por arranjo<input name="part_quantity" type="number" min="0.001" max="1000" step="0.001" required value="${(part.quantity_milli||1000)/1000}"></label><button type="button" class="outline" data-part-remove>Retirar</button></div>`;
}

function renderRecipe() {
  const product = inventoryProducts.find(p=>String(p.id)===inventoryProductId);
  if (!product) { $('#recipeEditor').innerHTML=''; return; }
  const config = inventoryData.arrangements.find(a=>a.product_id===product.id);
  $('#recipeEditor').innerHTML = `<form class="panel" data-inventory-form="recipe">
    <h2>Composição de ${esc(product.name)}</h2><input type="hidden" name="product_id" value="${product.id}">
    <label>Modo de operação<select name="mode"><option value="ready" ${config?.mode==='ready'?'selected':''}>Arranjo pronto — registrar montagem para acrescentar estoque</option><option value="order" ${config?.mode==='order'?'selected':''}>Sob encomenda — reservar materiais ao receber pedido</option></select></label>
    <div id="recipeParts">${(config?.parts||[{}]).map(partRow).join('')}</div>
    <button type="button" class="outline" data-part-add>Adicionar componente</button>
    <div class="form-grid">
      <label>Tempo de montagem por arranjo (minutos)<input name="labour_minutes" type="number" min="0" max="10000" step="1" required value="${config?.labour_minutes||0}"></label>
      <label>Custo de mão de obra por hora (R$)<input name="hourly_cost" type="number" min="0" step="0.01" required value="${((config?.hourly_cost||0)/100).toFixed(2)}"></label>
      <label>Outros custos por arranjo (R$)<input name="extra_cost" type="number" min="0" step="0.01" required value="${((config?.extra_cost||0)/100).toFixed(2)}"></label>
    </div><div id="recipeTotals" class="inventory-summary" aria-live="polite"></div>
    <p class="muted">A composição é por uma unidade do produto. Pedidos com materiais reservados precisam ser montados ou cancelados antes de alterar a ficha.</p>
    <button type="submit">Salvar composição</button>${inventoryFeedback}</form>
    <section class="panel"><h2>Simular preço</h2><div class="form-grid">
      <label>Margem desejada sobre a venda (%)<input id="targetMargin" type="number" min="0" max="99" step="0.1" value="40"></label>
      <label>Taxas e despesas sobre a venda (%)<input id="sellingFees" type="number" min="0" max="99" step="0.1" value="0"></label>
    </div><div id="priceSimulation" aria-live="polite"></div>
    <form data-inventory-form="price"><input type="hidden" name="product_id" value="${product.id}">
      <label>Preço de venda a aplicar (R$)<input name="price" type="number" min="0" step="0.01" required value="${(product.price/100).toFixed(2)}"></label>
      <button type="button" class="outline" data-price-suggestion>Usar preço sugerido</button> <button type="submit">Confirmar preço de venda</button>${inventoryFeedback}
    </form></section>`;
  updateRecipeTotals();
}

function readRecipeParts() {
  return [...$('#recipeParts').querySelectorAll('.recipe-part')].map(row=>({
    component_id:Number(row.querySelector('select').value),
    quantity_milli:inventoryMilli(row.querySelector('input').value),
  }));
}

function updateRecipeTotals() {
  const form = $('#content [data-inventory-form="recipe"]');
  if (!form) return;
  let materials = 0, buildable = Infinity;
  const shortages = [];
  const requirements = new Map();
  for (const part of readRecipeParts()) requirements.set(part.component_id,(requirements.get(part.component_id)||0)+part.quantity_milli);
  for (const [id,quantity] of requirements) {
    const component = inventoryData.components.find(c=>c.id===id);
    if (!component || !quantity) {buildable=0;continue;}
    materials += Math.round(quantity*component.unit_cost/1000);
    buildable = Math.min(buildable,Math.floor(component.available_milli/quantity));
    if (component.available_milli<quantity) shortages.push(component.name);
  }
  const labour = Math.round(Number(form.elements.labour_minutes.value)*inventoryCents(form.elements.hourly_cost.value)/60);
  const extra = inventoryCents(form.elements.extra_cost.value);
  const total = materials+labour+extra;
  const capacity = Number.isFinite(buildable)?buildable:0;
  $('#recipeTotals').innerHTML = `<p>Materiais <strong>${money(materials)}</strong> · Mão de obra <strong>${money(labour)}</strong> · Adicionais <strong>${money(extra)}</strong></p><p>Custo por arranjo <strong>${money(total)}</strong> · É possível montar <strong>${capacity}</strong></p>${shortages.length?`<p>Em falta para montar uma unidade — ${shortages.map(esc).join(', ')}</p>`:''}`;
  const margin=Number($('#targetMargin').value), fees=Number($('#sellingFees').value);
  const current=inventoryProducts.find(p=>String(p.id)===inventoryProductId)?.price||0;
  const denominator=1-(margin+fees)/100;
  const suggested=denominator>0?Math.ceil(total/denominator):null;
  $('#priceSimulation').dataset.suggested=suggested??'';
  const contribution=Math.round(current*(1-fees/100))-total;
  $('#priceSimulation').innerHTML=`<p>Preço atual <strong>${money(current)}</strong> · Resultado após custos e taxas <strong>${money(contribution)}</strong>${current?` · Margem ${(contribution/current*100).toFixed(1)}%`:''}</p><p>${suggested===null?'A soma de margem e taxas deve ser menor que 100%.':`Preço sugerido <strong>${money(suggested)}</strong>`}</p><p class="muted">Custo ÷ (1 − margem − taxas). Alterações de custo recalculam a ficha; o preço de venda exige confirmação.</p>`;
}

function renderProduction(body) {
  const ready=inventoryData.arrangements.filter(a=>a.mode==='ready');
  body.innerHTML=`<form class="panel" data-inventory-form="production" data-operation="${crypto.randomUUID()}"><h2>Montar para estoque</h2>
    <label>Arranjo<select name="product_id" required><option value="">Selecione</option>${ready.map(a=>`<option value="${a.product_id}">${esc(a.name)} — pode montar ${a.buildable}</option>`).join('')}</select></label>
    <label>Quantidade<input name="quantity" type="number" min="1" max="999" step="1" value="1" required></label>
    <button type="submit">Registrar montagem e baixar materiais</button>${inventoryFeedback}</form>
    <section class="panel"><h2>Pedidos aguardando montagem</h2><p class="muted">Os componentes estão reservados. Um cancelamento antes da montagem libera os materiais. Depois da montagem, o cancelamento devolve o arranjo pronto ao estoque.</p>
    ${inventoryData.pending.map(p=>`<form data-inventory-form="production" data-operation="${crypto.randomUUID()}" class="pending-production">
      <input type="hidden" name="order_id" value="${esc(p.order_id)}"><input type="hidden" name="product_id" value="${p.product_id}"><input type="hidden" name="quantity" value="${p.quantity-p.ready_quantity}">
      <p>Pedido #${esc(p.order_id)} · <strong>${esc(p.name)}</strong> · Montar ${p.quantity-p.ready_quantity} unidade(s)</p>
      <button type="submit">Registrar montagem deste pedido</button>${inventoryFeedback}</form>`).join('')||'<p>Nenhum pedido aguardando montagem.</p>'}</section>
    <section class="panel"><h2>Histórico de montagens</h2><p class="muted">Últimas 100 montagens, com custos registrados na data da produção.</p>
    ${inventoryData.runs.map(run=>`<details><summary>${esc(run.created)} · ${esc(run.name)} · ${run.quantity} unidade(s) · ${money(run.total_cost)}</summary><p>Pedido ${esc(run.order_id||'montagem para estoque')}</p>${table(['Elemento','Quantidade','Custo/un.','Subtotal'],run.parts.map(p=>`<tr><td>${esc(p.name)}</td><td>${inventoryQuantity(p.quantity_milli)} ${esc(p.unit)}</td><td>${money(p.unit_cost)}</td><td>${money(p.line_cost)}</td></tr>`).join(''))}<p>Mão de obra ${money(run.labour_cost)} · Adicionais ${money(run.extra_cost)} · Total ${money(run.total_cost)}</p></details>`).join('')||'<p>Nenhuma montagem registrada.</p>'}</section>`;
}

$('#content').addEventListener('click', async event => {
  const button=event.target.closest('button');
  if (!button || !button.closest('[data-inventory]')) return;
  if (button.dataset.inventoryView) {inventoryView=button.dataset.inventoryView;renderInventoryView();}
  if (button.hasAttribute('data-component-new')) $('#componentEditor').innerHTML=componentForm();
  if (button.dataset.componentEdit) {
    $('#componentEditor').innerHTML=componentForm(inventoryData.components.find(c=>c.id===Number(button.dataset.componentEdit)));
    $('#componentEditor').scrollIntoView({behavior:'smooth',block:'start'});
  }
  if (button.hasAttribute('data-part-add')) {$('#recipeParts').insertAdjacentHTML('beforeend',partRow());updateRecipeTotals();}
  if (button.hasAttribute('data-part-remove')) {button.closest('.recipe-part').remove();updateRecipeTotals();}
  if (button.hasAttribute('data-price-suggestion') && $('#priceSimulation').dataset.suggested) {
    button.form.elements.price.value=(Number($('#priceSimulation').dataset.suggested)/100).toFixed(2);
  }
});
$('#content').addEventListener('change', event=>{
  if (event.target.id==='recipeProduct') {inventoryProductId=event.target.value;renderRecipe();}
  else if (event.target.closest('[data-inventory]')) updateRecipeTotals();
});
$('#content').addEventListener('input', event=>{
  if (event.target.closest('[data-inventory]')) updateRecipeTotals();
});
$('#content').addEventListener('submit', async event=>{
  const form=event.target;
  if (!form.dataset.inventoryForm) return;
  event.preventDefault();
  const button=form.querySelector('button[type="submit"]'), feedback=form.querySelector('[data-save-status]');
  if (button.disabled) return;
  button.disabled=true; feedback.textContent='Registrando…';
  try {
    const fields=Object.fromEntries(new FormData(form));
    const type=form.dataset.inventoryForm;
    let route, payload;
    if (type==='component') {
      const existing=inventoryData.components.find(c=>c.id===Number(fields.component_id));
      route='components';payload={id:existing?.id,name:fields.name,kind:fields.kind,unit:existing?.unit||fields.unit,unit_cost:inventoryCents(fields.unit_cost),minimum_milli:inventoryMilli(fields.minimum),linked_product_id:Number(fields.linked_product_id)||null};
    } else if (type==='move') {
      route='component-moves';payload={operation_id:form.dataset.operation,component_id:Number(fields.component_id),quantity_milli:inventoryMilli(fields.quantity),reason:fields.reason,new_unit_cost:fields.new_unit_cost===''?null:inventoryCents(fields.new_unit_cost)};
    } else if (type==='recipe') {
      route='arrangements';payload={product_id:Number(fields.product_id),mode:fields.mode,labour_minutes:Number(fields.labour_minutes),hourly_cost:inventoryCents(fields.hourly_cost),extra_cost:inventoryCents(fields.extra_cost),parts:readRecipeParts()};
    } else if (type==='price') {
      route='arrangement-price';payload={product_id:Number(fields.product_id),price:inventoryCents(fields.price)};
    } else {
      route='production';payload={operation_id:form.dataset.operation,product_id:Number(fields.product_id),quantity:Number(fields.quantity),order_id:fields.order_id||null};
    }
    await api('admin/'+route,payload);
    await renderInventory();
    $('#message').textContent='Operação registrada com sucesso.';
  } catch (error) {
    feedback.textContent=error.message;
    $('#message').textContent=error.message;
  } finally {button.disabled=false;}
});
