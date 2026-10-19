// Dados exclusivamente de teste; cada cenário inválido altera uma cópia independente.
function validSource() {
  return { sap_data_dump: {
    vbak_header: [{ vbeln: '0001', erdat: '2026-10-16', kunnr: 'CLIENTE_TESTE', vstel: 'GATE_01', waerk: 'BRL' }],
    lips_items: [
      { vbeln_delivery: '0002', vgbel_order: '0001', matnr: 'CARGA_TESTE', lfimg: 20, meins: 'TO', werks: 'SUAPE_P1', lgort: 'ARMAZEM_A1' },
      { vbeln_delivery: '0003', vgbel_order: '0001', matnr: 'CARGA_ALOCADA', lfimg: 5, meins: 'TO', werks: 'SUAPE_P1', lgort: 'ARMAZEM_A2' },
    ],
    vekp_units: [{ exidv: 'CONT_TESTE', vbeln_delivery: '0003', vhilm: 'CONT_40_HC', brgew: 5, gewei: 'TO' }],
  } };
}
module.exports = { validSource };
