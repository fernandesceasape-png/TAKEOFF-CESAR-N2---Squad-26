const data = require('../data/data.json');
const { validateOperationalData, canUse } = require('../validation/operational');

function buildCargoCatalog(source = data) {
  const audit = validateOperationalData(source);
  if (!audit.validSource) throw new Error('Fonte operacional inválida; consulte a auditoria de dados.');
  const orderById = new Map(audit.entries.vbak_header.filter(e => canUse(e, 'simulation')).map(e => [e.id, e.record]));
  const containerByDelivery = new Map();
  for (const { record } of audit.entries.vekp_units.filter(e => canUse(e, 'simulation'))) {
    const id = record.vbeln_delivery;
    // Não escolhe o primeiro/último contêiner quando o vínculo é ambíguo.
    containerByDelivery.set(id, containerByDelivery.has(id) ? null : record);
  }
  return audit.entries.lips_items.filter(e => canUse(e, 'simulation')).map(({ record: item }) => ({
    gateId: orderById.get(item.vgbel_order).vstel, unitId: item.werks, orderId: item.vgbel_order,
    deliveryId: item.vbeln_delivery, containerId: containerByDelivery.get(item.vbeln_delivery)?.exidv ?? null,
    material: item.matnr, weight: item.lfimg, weightUnit: item.meins,
  }));
}
module.exports = { buildCargoCatalog };
