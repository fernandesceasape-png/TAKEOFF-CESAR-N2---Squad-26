const data = require("../data/data.json");
const { validateOperationalData, canUse } = require('../validation/operational');

function getOrders(source = data) {
  const audit = validateOperationalData(source);
  if (!audit.validSource) {
    const error = new Error('Fonte operacional inválida; consulte GET /data-quality.');
    error.status = 503;
    throw error;
  }
  const usable = table => audit.entries[table].filter(e => canUse(e, 'orders')).map(e => e.record);
  const vbak_header = usable('vbak_header');
  const lips_items = usable('lips_items');
  const vekp_units = usable('vekp_units');

  return vbak_header.map(order => {
    const deliveries = lips_items.filter(
      item => item.vgbel_order === order.vbeln
    );

    const enrichedDeliveries = deliveries.map(delivery => {
      const container = vekp_units.find(
        unit => unit.vbeln_delivery === delivery.vbeln_delivery
      );

      return {
        deliveryId: delivery.vbeln_delivery,
        material: delivery.matnr,
        peso: delivery.lfimg,
        unidade: delivery.meins,
        local: typeof delivery.lgort === 'string' ? delivery.lgort : null,
        container: container?.exidv || null,
        tipoContainer: container?.vhilm,
        pesoBruto: container?.brgew
      };
    });

    return {
      pedido: order.vbeln,
      cliente: order.kunnr,
      data: order.erdat,
      gate: order.vstel,
      entregas: enrichedDeliveries
    };
  });
}

module.exports = { getOrders };
