# 🧪 Testes e verificações — LogiTwin 2026.2

Comandos de teste e verificação automatizada. Nenhum exige o backend ou o frontend em execução; instalação e execução estão no [README.md](./README.md).

## Quando rodar

| Alteração | Verificações recomendadas |
|---|---|
| Backend | `npm test` |
| Dados, parâmetros ou regras de capacidade | `npm test` e `npm run audit:data` |
| Frontend | `npm run type-check`, testes de lógica e `npm run build` |
| Somente documentação | Revisar links e o diff do PR; não é necessário rodar as suítes |

---

## Backend

### Suíte automatizada

```bash
cd simulation-engine/backend_logitwin_2
npm test
```

O script executa `node --test tests/*.test.js` e cobre contratos, qualidade de dados, HTTP/SSE, reprodutibilidade, boot com fonte inválida e telemetria.

**Resultado esperado:** todos os testes passando, com `fail 0`.

> Não rode a suíte de backend com o servidor do backend em execução. `telemetry.test.js` usa `data/telemetry_events.json` e restaura o conteúdo original ao final; um servidor ativo poderia concorrer com esse arquivo.

### Auditoria dos dados

```bash
cd simulation-engine/backend_logitwin_2
npm run audit:data
```

Esse comando **não é um teste de unidade** e não deve ser executado com `&&` esperando sucesso. Na base em que este guia foi escrito, ele termina com **código de saída 1 de propósito**, porque os dados de exemplo contêm inconsistências conhecidas:

como `status issues_found` nas duas fontes e 5 contêineres acima da capacidade por fonte (`OVER_CAPACITY`), em quarentena.

O objetivo é confirmar que a auditoria identifica e expõe essas inconsistências, sem alterar as amostras.

---

## Frontend

### Verificação de tipos

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run type-check
```

Executa `tsc --noEmit` e valida os tipos TypeScript sem gerar arquivos.

**Resultado esperado:** nenhuma saída e código de saída `0`. Se houver erro de tipo, o comando falha e lista os arquivos e linhas afetados.

### Testes de lógica

```bash
cd frontend-dashboard/frontend_logitwin_2
node --test src/lib/*.test.mjs
```

O comando usa o test runner nativo do Node e executa todos os arquivos `*.test.mjs` de `src/lib`. A suíte atual cobre a lógica do painel: eventos, risco, explicação do risco e latência dos alertas.

- picos de fila e atualização do estado da doca;
- indisponibilidade e restauração de doca;
- descarte de replay antigo e aceite de nova sequência após reset;
- explicação do risco dominante com base no SLA configurado;
- cálculo de risco de fila, espera e doca parada;
- resumo da latência dos alertas e comparação com a meta de 2 s.

**Resultado esperado:** todos os testes passando, com `fail 0`. Na base em que este guia foi escrito, a suíte termina com `tests 6`, `pass 6` e `fail 0`; o comando também executará automaticamente novas suítes `*.test.mjs` que forem adicionadas.

> O aviso `MODULE_TYPELESS_PACKAGE_JSON` pode aparecer porque o teste importa `simulation.ts` diretamente. Ele é conhecido e não representa falha nos testes.

### Build de produção

```bash
cd frontend-dashboard/frontend_logitwin_2
npm run build
```

Executa `next build` e valida a compilação, os tipos e a geração das rotas do dashboard.

**Resultado esperado:** `Compiled successfully`, geração das páginas concluída e código de saída `0`.

> O aviso `Browserslist: caniuse-lite is outdated` pode aparecer; ele não impede o build.

---

## Verificação completa antes de um PR

Para uma mudança que afeta backend e frontend, rode as duas sequências:

```bash
# Backend (a partir da raiz do repositório)
cd simulation-engine/backend_logitwin_2
npm test
npm run audit:data
cd ../..

# Frontend (de volta à raiz)
cd frontend-dashboard/frontend_logitwin_2
npm run type-check
node --test src/lib/*.test.mjs
npm run build
```