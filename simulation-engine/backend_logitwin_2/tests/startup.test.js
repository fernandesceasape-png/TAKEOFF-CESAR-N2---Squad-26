const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

test('fonte com estrutura inválida impede o boot antes de abrir a porta HTTP', () => {
  for (const source of [null, {}, { sap_data_dump: { lips_items: [] } },
    { sap_data_dump: { vbak_header: {}, lips_items: [], vekp_units: [] } }]) {
    // Injeta apenas no processo de teste; não edita a amostra real em disco.
    const script = `
      const sourcePath = require.resolve('../data/data.json');
      require(sourcePath);
      require.cache[sourcePath].exports = ${JSON.stringify(source)};
      require('node:http').Server.prototype.listen = () => {
        console.error('HTTP_LISTEN_UNEXPECTED'); process.exit(99);
      };
      process.argv[1] = require.resolve('../server');
      require('node:module').runMain();
    `;
    const result = spawnSync(process.execPath, ['-e', script], { cwd: __dirname, encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Fonte operacional inválida/);
    assert.doesNotMatch(result.stderr, /HTTP_LISTEN_UNEXPECTED/);
  }
});
